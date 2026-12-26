using System;
using System.Linq;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        private static void TestHistory()
        {
            var renamed = new SimApp();
            var original = renamed.ActiveDocument;
            original.Marked = true;
            var editor = new Client(renamed);
            object plan = Prepare(editor);
            string bookmark = "FWEqu" + BatchRules.Ticket();
            original.Record.OnStart = delegate { original.Mark = bookmark; };
            editor.Post("apply", new { plan = plan }, false);
            Assert(original.Mark == bookmark && original.Value == "T" && original.Writes == 0 &&
                original.Undos == 0 && original.Record.Ends == 1, "Закладка заменена перед первой записью.");

            foreach (int failure in new[] { 0, 2, 3 })
            foreach (string edit in new[] { "align", "bookmark", "field", "format" })
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                var client = new Client(app);
                doc.Marked = edit == "bookmark";
                if (edit == "field") doc.External = new SecondaryField(doc, doc.Content.End - 1, " PAGE ", "2", 33);
                string before = doc.Xml;
                object key = Prepare(client);
                doc.Failure = failure;
                string ours = null;
                doc.Record.OnEnd = delegate {
                    ours = doc.Xml;
                    doc.UserEdit(delegate {
                        if (edit == "align") doc.Alignment = 2;
                        if (edit == "bookmark") doc.Mark = "FWEqu" + BatchRules.Ticket();
                        if (edit == "field") doc.External.Instruction = " DATE ";
                        if (edit == "format")
                        {
                            doc.Style = "<w:rPr><w:color w:val=\"694009\"/></w:rPr>";
                            doc.Color = 0x094069;
                        }
                    });
                };
                var answer = client.Post("apply", new { plan = key }, false);
                string after = doc.Xml;
                Assert(doc.Record.Ends == 1 && !doc.ReadDuringRecord && doc.Writes == 1 &&
                    doc.Value == (failure == 2 ? "u" : "τ") && doc.Undos == 0 && doc.Depth == 2 &&
                    before != ours && ours != after, "Чужая правка должна остаться верхней в истории.");
                Assert((string)answer["error"] == WordRecord.Unknown &&
                    ((string)answer["error"]).Contains("верхняя команда") &&
                    ((string)answer["error"]).Contains("FormulaWeave"), "Не показана инструкция ручной проверки.");
                Assert(doc.Undo(1) && doc.Xml == ours && doc.Undo(1) && doc.Xml == before,
                    "Ручная отмена пользовательской правки и замены.");
                Assert(doc.Redo(1) && doc.Xml == ours && doc.Redo(1) && doc.Xml == after,
                    "Ручной повтор в исходном порядке.");
            }
        }

        private static void TestPrintedNumbers()
        {
            const string digits = "49162035";
            foreach (string flag in new[] { "vanish", "webHidden", "specVanish" })
            {
                string run = "<w:r><w:rPr><w:" + flag + "/></w:rPr><w:t>" + digits + "</w:t></w:r>";
                string printed = Text(" (") + run + Text(")");
                foreach (string body in new[] {
                    Paragraph(Ratio("u") + printed), Display("u") + Paragraph(printed),
                    Display("u") + Paragraph(printed + Text("  ")) })
                {
                    var item = BatchSource.Parse(Flat(body)).Items.Single();
                    Assert(item.Omml != null && item.HiddenNumber && !item.CanNumber && item.Number == null &&
                        !Json.Serialize(item.Public()).Contains(digits), "Скрытый печатный номер выдан или допущен дубль.");
                }
                var app = new SimApp();
                app.ActiveDocument.Tail = printed;
                app.Position.Start = 2;
                app.Position.End = 5;
                var client = new Client(app);
                var scan = client.Scan();
                Assert(!Json.Serialize(scan).Contains(digits) && Rows(scan["items"])[0]["number"] == null &&
                    (string)Dict(scan["numbering"])["addError"] == NumberBook.Duplicate, "Проверка скрытого номера в ответе.");
                client.Post("number", new { token = scan["token"] }, false);
                Assert(app.ActiveDocument.Writes == 0 && app.UndoRecord.Starts == 0, "Дублирование скрытого номера.");
            }
            var plain = BatchSource.Parse(Flat(Display("d") + Paragraph(Text(" (2.7)")))).Items.Single();
            Assert(plain.Number == "2.7" && !plain.CanNumber, "Обычный печатный номер отдельным абзацем.");
        }
    }
}
