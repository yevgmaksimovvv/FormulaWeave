using System;
using System.Collections.Generic;
using System.Linq;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        private static void TestContext()
        {
            foreach (bool duringActive in new[] { false, true })
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                var client = new Client(app);
                var plan = Prepare(client);
                bool reset = false;
                Action cancel = delegate {
                    client.OnActive = null;
                    reset = true;
                    client.Tools.Reset();
                };
                doc.Record.OnNameRead = delegate {
                    // Invalidation immediately precedes the final ownership check.
                    if (client.Invalidated == 0) return;
                    doc.Record.OnNameRead = null;
                    if (duringActive) client.OnActive = cancel;
                    else cancel();
                };
                client.Post("apply", new { plan = plan }, false);
                Assert(reset && doc.Writes == 0 && doc.Undos == 0 && doc.Record.Ends == 1,
                    "Сброс перед пакетной записью при проверке " +
                    (duringActive ? "активности панели." : "имени группы отмены."));
            }

            foreach (int interrupt in new[] { 1, 2 })
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                var client = new Client(app);
                var plan = Prepare(client);
                int nameChecks = 0;
                doc.Record.OnNameRead = delegate {
                    if (client.Invalidated == 0 || ++nameChecks != interrupt) return;
                    doc.Record.OnNameRead = null;
                    doc.Value = "U";
                };
                client.Post("apply", new { plan = plan }, false);
                Assert(doc.Value == "U" && doc.Writes == 0 && doc.Undos == 0 && doc.Record.Ends == 1,
                    "Смена буквы во время проверки имени группы.");
            }

            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                var client = new Client(app);
                var plan = Prepare(client);
                bool replaced = false;
                doc.OnStructure = delegate {
                    if (client.Invalidated == 0) return;
                    replaced = true;
                    doc.Record.CustomRecordName = "FormulaWeave — другая группа";
                };
                client.Post("apply", new { plan = plan }, false);
                Assert(replaced && doc.Writes == 0 && doc.Undos == 0 && doc.Record.Ends == 0,
                    "Потеря группы при обходе структуры перед пакетной записью.");
            }

            foreach (int failure in new[] { 0, 3 })
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                var client = new Client(app);
                var plan = Prepare(client);
                doc.Failure = failure;
                // The next user action is a color change. Word's plain text,
                // selection and range positions all remain exactly the same.
                doc.Record.OnEnd = delegate {
                    doc.Style = "<w:rPr><w:color w:val=\"128D72\"/></w:rPr>";
                    doc.Color = 0x728D12;
                };
                var answer = client.Post("apply", new { plan = plan }, false);
                Assert(doc.Record.Ends == 1 && doc.Value == "τ" && doc.Color == 0x728D12 && doc.Undos == 0 &&
                    ((string)answer["error"]).Contains("историю отмены"), "Чужая правка стиля поверх записи.");
            }

            var first = new SimApp();
            var other = new SimApp();
            var home = first.ActiveWindow;
            var originalDoc = first.ActiveDocument;
            originalDoc.Name = "C:\\private\\\u202ECase\r\n.docx";
            other.ActiveDocument.Name = "D:/private/Case.docx";
            other.ActiveDocument.Prefix = "B";
            bool visible = true;
            object core = new object();
            var session = new EditorBridge(first, core, first.ActiveDocument, first.ActiveWindow, () => visible);
            Func<object, Dictionary<string, object>> send = data =>
                Dict(Json.DeserializeObject(session.Dispatch(core, Client.Page, Client.Page, Json.Serialize(data))));
            int sequence = 0;
            Func<string> next = () => "formulaweave.word." + ++sequence;
            Func<object> read = () => new { version = 1, action = "selection", id = next() };
            Func<object> refresh = () => new { version = 1, action = "selection", id = next(), refresh = true };
            var initial = send(read());
            read = () => new { version = 1, action = "selection", id = next(),
                windowId = initial["windowId"], documentId = initial["documentId"] };
            Assert((string)initial["text"] == "A", "Исходное выделение активного окна.");
            var a = session.Caption;
            Assert(a.EndsWith(" · Case.docx") && !a.Contains("private"), "Без пути и управляющих символов.");
            first.ActiveDocument = other.ActiveDocument;
            first.ActiveWindow = other.ActiveWindow;
            using (var fixedPane = new EditorBridge(first, core, originalDoc, home, () => visible, fixedTarget: true))
            {
                Func<object, Dictionary<string, object>> paneSend = data =>
                    Dict(Json.DeserializeObject(fixedPane.Dispatch(core, Client.Page, Client.Page, Json.Serialize(data))));
                Assert(!(bool)paneSend(refresh())["ok"], "Панель не должна следовать за чужим окном.");
                Assert(!(bool)paneSend(new { id = "fixed", action = "tools.scan", refresh = true })["ok"],
                    "Список формул не должен привязываться к другому окну.");
                first.ActiveDocument = originalDoc;
                first.ActiveWindow = home;
                Assert((string)paneSend(refresh())["text"] == "A", "Исходное окно доступно при возврате.");
                fixedPane.ResetTools();
                first.ActiveDocument = other.ActiveDocument;
                first.ActiveWindow = other.ActiveWindow;
            }
            var secondWindow = send(refresh());
            Assert((bool)secondWindow["ok"] && a != session.Caption && session.Caption.EndsWith(" · Case.docx"),
                "У одинаковых имён разные метки.");
            first.ActiveDocument = originalDoc;
            first.ActiveWindow = home;
            var back = send(refresh());
            Assert((bool)back["ok"] && session.Caption == a &&
                !Equals(back["windowId"], initial["windowId"]) && !Equals(back["documentId"], initial["documentId"]) &&
                !Equals(back["token"], initial["token"]) && !(bool)send(read())["ok"],
                "Обратный переход вернул подпись, старый адрес недействителен.");
            initial = back;
            other.ActiveDocument.Name = "Новый.docx";
            visible = false;
            session.ResetTools();
            first.ActiveDocument = other.ActiveDocument;
            first.ActiveWindow = other.ActiveWindow;
            int reads = 0;
            other.ActiveDocument.OnRead = delegate { reads++; };
            Assert(!(bool)send(read())["ok"] && !(bool)send(refresh())["ok"] && reads == 0,
                "При скрытой панели нельзя получать выделение даже явно.");
            visible = true;
            Assert(!(bool)send(read())["ok"] && !(bool)send(new { id = "scan", action = "tools.scan" })["ok"] &&
                reads == 0, "Автоматическая привязка к другому окну запрещена.");
            Assert(!(bool)send(new { version = 1, id = next(), action = "selection", refresh = "true" })["ok"] &&
                !(bool)send(new { version = 1, id = next(), action = "selection", refresh = true, extra = 1 })["ok"] &&
                reads == 0, "Подмена признака явного запроса.");
            Assert((string)send(refresh())["text"] == "B" && reads > 0, "Получить из Word после смены окна.");
            Assert((string)send(new { id = "scan", action = "tools.scan" })["name"] == "Новый.docx",
                "Новая цель общей сессии.");
            other.ActiveDocument.OnRead = session.ResetTools;
            var expired = send(refresh());
            Assert(!(bool)expired["ok"] && !expired.ContainsKey("text") && !expired.ContainsKey("omml"),
                "Потеря активности во время чтения выделения.");
            session.Dispose();

            var changed = new SimApp();
            session = new EditorBridge(first, core, first.ActiveDocument, first.ActiveWindow, () => visible);
            first.ActiveDocument = changed.ActiveDocument;
            first.ActiveWindow = changed.ActiveWindow;
            first.ActiveDocument.Name = "Смена.docx";
            var explicitScan = new { id = "again", action = "tools.scan", refresh = true };
            Assert(!(bool)send(new { id = "scan", action = "tools.scan" })["ok"], "Чтение без смены привязки.");
            Assert(!(bool)send(new { id = "bad", action = "tools.scan", refresh = true, other = true })["ok"],
                "Дополнительные данные не разрешают сменить файл.");
            visible = false;
            Assert(!(bool)send(explicitScan)["ok"], "Панель неактивна.");
            visible = true;
            Assert((string)send(explicitScan)["name"] == "Смена.docx" &&
                (string)send(new { id = "scan", action = "tools.scan" })["name"] == "Смена.docx",
                "Только явное обновление выбирает другой документ.");
            session.Dispose();

            var probe = new ProbeSession();
            session = new EditorBridge(first, core, first.ActiveDocument, first.ActiveWindow, () => visible, probe);
            string xml = MathXml(Run("a")).Replace("<m:oMath>", "<m:oMath" + Names + ">");
            var original = send(new { version = 1, action = "selection", id = next() });
            Func<Dictionary<string, object>, object> write = selected => new {
                version = 1, id = next(), action = "insert", token = selected["token"], omml = xml,
                windowId = selected["windowId"], documentId = selected["documentId"]
            };
            visible = false;
            session.ResetTools();
            Assert(!(bool)send(write(original))["ok"] && probe.Writes == 0, "Вставка в скрытом окне.");
            visible = true;
            Assert(!(bool)send(write(original))["ok"] && probe.Writes == 0, "Повтор при повторной активации.");
            var restored = send(refresh());
            Assert((bool)send(write(restored))["ok"] &&
                probe.Writes == 1, "Явное выделение после активации.");
            changed.ActiveDocument.Name = "Case.docx";
            originalDoc.Name = "Case.docx";
            var fromA = send(refresh());
            var captionA = session.Caption;
            first.ActiveDocument = originalDoc;
            first.ActiveWindow = home;
            Assert(!(bool)send(write(fromA))["ok"] && probe.Writes == 1, "Не писать при смене одноимённого окна.");
            var rebound = send(refresh());
            Assert((bool)rebound["ok"] && session.Caption != captionA &&
                session.Caption.EndsWith(" · Case.docx"), "Идентификация нового окна с тем же именем.");
            Assert(!(bool)send(write(fromA))["ok"] && probe.Writes == 1, "Повторная привязка не оживляет старую цель.");
            var fromB = send(refresh());
            Assert((bool)send(write(fromB))["ok"] && probe.Writes == 2, "Одна запись по новой цели.");
            session.Dispose();
        }

        private static void TestPrivacy()
        {
            const string privateValue = "КонтрольныйФрагмент";
            foreach (string flag in new[] { "nor", "lit" })
            foreach (string hidden in new[] { "deg", "sub", "sup" })
            {
                string wrapper = hidden == "deg" ? "rad" : "nary";
                string first = "<m:r><m:rPr><m:" + flag + "/></m:rPr><m:t>v</m:t></m:r>";
                string masked = "<m:" + wrapper + "><m:" + wrapper + "Pr><m:" + hidden + "Hide/></m:" +
                    wrapper + "Pr><m:" + hidden + ">" + Run(privateValue) + "</m:" + hidden +
                    "><m:e>" + Run("q") + "</m:e></m:" + wrapper + ">";
                var item = BatchSource.Parse(Flat(Paragraph(MathXml(first + masked)))).Items.Single();
                Assert(item.Omml == null && !Json.Serialize(item.Public()).Contains(privateValue),
                    "Скрытый аргумент после обычного текста.");
            }

            string stylePart = "<pkg:part pkg:name=\"/word/styles.xml\"><pkg:xmlData><w:styles" + Names + ">" +
                "<w:style w:type=\"character\" w:styleId=\"Private\"><w:rPr><w:vanish/></w:rPr></w:style>" +
                "<w:style w:type=\"character\" w:styleId=\"Inherited\"><w:basedOn w:val=\"Private\"/></w:style>" +
                "</w:styles></pkg:xmlData></pkg:part>";
            string title = Heading.Replace("Расчёт", privateValue);
            foreach (string id in new[] { "Private", "Inherited" })
            {
                string styled = title.Replace("<w:r>", "<w:r><w:rPr><w:rStyle w:val=\"" + id + "\"/></w:rPr>");
                var item = BatchSource.Parse(Flat(styled + Paragraph(Ratio("z"))).Replace("</pkg:package>",
                    stylePart + "</pkg:package>")).Items.Single();
                Assert(item.Omml != null && item.Section == "Заголовок в абзаце 1" &&
                    !Json.Serialize(item.Public()).Contains(privateValue), "Скрытый стиль заголовка.");
            }
            string instruction = "<w:r><w:fldChar w:fldCharType=\"begin\"/><w:instrText>TOC</w:instrText>" +
                "<w:fldChar w:fldCharType=\"separate\"/></w:r>";
            string end = "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>";
            var toc = BatchSource.Parse(Flat(Paragraph(instruction) + title + Paragraph(end) + Paragraph(Ratio("z"))));
            Assert(toc.FieldRisk == "" && toc.Items.Single().Section == "Заголовок в абзаце 2" &&
                !Json.Serialize(toc.Items.Single().Public()).Contains(privateValue), "Заголовок из многоабзацного поля.");

            foreach (var tag in new[] { "cellDel", "cellIns", "cellMerge", "tcPrChange", "trPrChange", "ins", "del" })
            {
                string part = tag.StartsWith("cell") || tag == "tcPrChange" ? "tc" : "tr";
                string wrapper = "<w:" + part + ">";
                string data = Demo().Replace(wrapper, wrapper + "<w:" + part + "Pr><w:" + tag + "/></w:" + part + "Pr>");
                var source = BatchSource.Parse(Flat(data));
                Assert(source.FieldRisk == BatchRules.Protected && source.Items[3].Omml == null, "Исправления ячейки или строки.");
            }
        }

        private static void TestLayout()
        {
            foreach (string divider in new[] {
                Paragraph("<w:pPr><w:sectPr/></w:pPr>" + Text("Конец главы")),
                Heading.Replace("<w:r>", "<w:hyperlink w:anchor=\"Topic\"><w:r>").Replace("</w:r>", "</w:r></w:hyperlink>"),
                Heading
            })
            {
                string before = Display("z") + divider + Paragraph(Ratio("x"));
                string after = Display("z") + Paragraph(Text("(1)")) + divider + Paragraph(Ratio("x"));
                var first = BatchSource.Parse(Flat(before));
                var second = BatchSource.Parse(Flat(after));
                Assert(first.SameLayout(second, 1) && !first.SameLayout(second, 0) &&
                    first.Items[1].SectionStart + 1 == second.Items[1].SectionStart,
                    "Относительные позиции после номера под отдельной формулой.");
                Assert(!first.SameLayout(BatchSource.Parse(Flat(after.Replace("Расчёт", "Смена")
                    .Replace("<w:sectPr/>", "<w:sectPr><w:titlePg/></w:sectPr>"))), 1),
                    "Подмена определения раздела.");
                Assert(!first.SameLayout(BatchSource.Parse(Flat(after.Replace(">x<", ">y<"))), 1),
                    "Подмена следующей формулы.");
            }
        }
    }
}
