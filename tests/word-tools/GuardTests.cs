using System;
using System.Collections.Generic;
using System.Linq;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        private static object Command(SimApp app, Client client, string action)
        {
            if (action == "apply") return new { plan = Prepare(client) };
            app.ActiveDocument.Marked = action != "number";
            app.Position.Start = action == "number" ? 2 : 1;
            app.Position.End = action == "number" ? 5 : 1;
            var scan = client.Scan();
            var state = Dict(scan["numbering"]);
            Assert((string)state["updateError"] == "", "Поле примера должно быть доступно.");
            if (action == "number")
                Assert((string)state["addError"] == "", "Должна быть доступна вставка номера.");
            if (action == "reference")
            {
                Assert((string)state["linkError"] == "", "Должна быть доступна вставка ссылки.");
                return new { token = scan["token"], target = "m1" };
            }
            return new { token = scan["token"] };
        }

        private static void StartChange(string action, Action<SimApp, Client> change, bool competing = false)
        {
            var app = new SimApp();
            var doc = app.ActiveDocument;
            var undo = doc.Record;
            var client = new Client(app);
            var command = Command(app, client, action);
            undo.OnStart = delegate { change(app, client); };
            client.Post(action, command, false);
            Assert(undo.Starts == 1 && undo.Ends == (competing ? 0 : 1), "Чужая или непройденная запись " + action);
            Assert(doc.Writes == 0 && doc.Undos == 0 && !doc.ReadDuringRecord && client.Invalidated == 0 &&
                doc.Number == "9" && app.ActiveDocument.Writes == 0 && app.ActiveDocument.Undos == 0,
                "Запись или чужая отмена при смене цели " + action);
            client.Post(action, command, false);
            Assert(undo.Starts == 1 && doc.Writes == 0 && doc.Undos == 0, "Использована команда после отказа.");
        }

        private static void CheckForeignRecording()
        {
            foreach (string op in new[] { "scan", "prepare", "apply", "number", "goto" })
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                var client = new Client(app);
                object command = null;
                if (op == "apply" || op == "number") command = Command(app, client, op);
                if (op == "goto") command = new { token = client.Scan()["token"], target = "m1" };
                if (op == "prepare")
                {
                    var scan = client.Scan();
                    command = new { token = scan["token"], picks = Picks(scan, "denominator", "T", true), text = "τ" };
                }
                Action interrupt = delegate {
                    doc.OnStoryText = doc.OnStructure = null;
                    doc.Record.StartCustomRecord("Другая операция");
                };
                if (op == "scan") doc.OnStoryText = interrupt;
                else doc.OnStructure = interrupt;
                doc.OnRead = delegate {
                    if (doc.Record.IsRecordingCustomRecord) doc.Record.EndCustomRecord();
                };
                var refusal = client.Post(op, command, false);
                Assert((string)refusal["error"] == WordRecord.Busy && !refusal.ContainsKey("items") &&
                    doc.Record.CustomRecordName == "Другая операция" && doc.Record.IsRecordingCustomRecord &&
                    doc.Record.Starts == 1 && doc.Record.Ends == 0 && !doc.ReadDuringRecord &&
                    doc.Writes == 0 && doc.Undos == 0 && doc.Value == "T", "Чужая группа при чтении " + op);
                doc.Record.EndCustomRecord();
                Assert(Rows(client.Scan()["items"]).Length == 1, "Повторное чтение после закрытия чужой группы.");
            }
        }

        private static void TestGuard()
        {
            CheckForeignRecording();
            foreach (string op in new[] { "apply", "number", "reference", "update" })
            {
                foreach (var change in new Action<SimApp, Client>[] {
                    (app, c) => app.Position.End++,
                    (app, c) => app.ActiveDocument.Prefix = "B",
                    (app, c) => app.ActiveDocument.Prefix = "Longer",
                    (app, c) => app.ActiveDocument.Name = "Другая копия.docx",
                    (app, c) => app.ActiveDocument.Color++,
                    (app, c) => app.ActiveDocument.Alignment = 2,
                    (app, c) => app.ActiveDocument.Style = "<w:rPr><w:strike/></w:rPr>",
                    (app, c) => app.ActiveDocument.Style = "<w:rPr><w:dstrike/></w:rPr>",
                    (app, c) => app.ActiveDocument.Hidden = true,
                    (app, c) => app.ActiveDocument.FractionType = 3,
                    (app, c) => app.ActiveDocument.ScriptType = 17,
                    (app, c) => app.ActiveDocument.TrackRevisions = true,
                    (app, c) => app.ActiveDocument.ReadOnly = true,
                    (app, c) => app.ActiveDocument.ProtectionType = 1,
                    (app, c) => app.ActiveDocument.Saved = true,
                    (app, c) => app.ActiveWindow = new object(),
                    (app, c) => app.ActiveDocument = new SimDocument(),
                    (app, c) => c.Active = false,
                    (app, c) => c.Tools.Reset(),
                    (app, c) => app.ActiveDocument.OnStructure = delegate {
                        app.ActiveDocument.OnStructure = null;
                        app.Position.Start++;
                    }
                }) StartChange(op, change);
                StartChange(op, (app, c) => app.UndoRecord.CustomRecordName = "Другая запись", true);
                StartChange(op, (app, c) => app.UndoRecord.CustomRecordLevel = 2, true);
                StartChange(op, (app, c) => app.UndoRecord.IsRecordingCustomRecord = false, true);
                if (op == "reference" || op == "update")
                {
                    StartChange(op, (app, c) => app.ActiveDocument.Locked = true);
                    StartChange(op, (app, c) => app.ActiveDocument.Code = " SEQ FormulaWeave \\r 2 ");
                }
            }

            var fixture = new SimApp();
            var client = new Client(fixture);
            var document = fixture.ActiveDocument;
            object command = Command(fixture, client, "update");
            client.Post("update", command);
            Assert(document.Number == "1" && document.Writes == 1 && document.Record.Ends == 1 &&
                !document.ReadDuringRecord, "Обновление устаревшего SEQ в одной записи.");
            client.Post("update", command, false);
            Assert(document.Writes == 1, "Повтор команды обновления.");

            fixture = new SimApp();
            client = new Client(fixture);
            document = fixture.ActiveDocument;
            object plan = Prepare(client);
            document.FractionType = 3;
            client.Post("apply", new { plan = plan }, false);
            Assert(document.Writes == 0 && document.Record.Starts == 0, "Подмена нативной структуры с момента предпросмотра.");
            document.FractionType = 0;
            plan = Prepare(client);
            document.Record.OnEnd = delegate { document.Prefix = "Z"; };
            var late = client.Post("apply", new { plan = plan }, false);
            Assert(document.Writes == 1 && document.Prefix == "Z" && document.Undos == 0 &&
                ((string)late["error"]).Contains("Проверьте документ"), "Смена содержимого после EndCustomRecord.");

            fixture = new SimApp();
            client = new Client(fixture);
            document = fixture.ActiveDocument;
            document.OnRead = delegate { client.Tools.Reset(); };
            var interrupted = client.Post("scan", null, false);
            Assert(!interrupted.ContainsKey("items") && !interrupted.ContainsKey("name"), "Устаревший ответ с данными.");
            document.OnRead = null;
            document.Name = @"Z:\private\report.docx";
            var name = client.Scan();
            Assert((string)name["name"] == "Документ Word" && !Json.Serialize(name).Contains("private"), "Имя с путём.");
            document.Name = "Расчёт.docx";
            Assert((string)client.Scan()["name"] == document.Name, "Имя открытого файла.");
            plan = Prepare(client);
            client.Post("reset");
            client.Post("apply", new { plan = plan }, false);
            Assert(document.Writes == 0, "Сброс при смене панели.");
        }

        private sealed class ProbeSession : IWordSession
        {
            internal int Reads, Writes;
            internal Action OnRead;
            public Target Capture()
            {
                Reads++;
                if (OnRead != null) OnRead();
                return new Target(null, null, 0, 0, 0, 0, 1, "caret", null, null, null, false);
            }

            public Target Insert(Target target, string package)
            {
                Writes++;
                return new Target(null, null, 0, 0, 0, 1, 2, "equation", EquationXml.Extract(package), null, null, false);
            }
        }

        private static void TestRejectedEditorCommands()
        {
            const string id = "formulaweave.word.2";
            string xml = MathXml(Run("u")).Replace("<m:oMath>", "<m:oMath" + Names + ">");
            foreach (string invalid in new[] {
                Json.Serialize(new { version = 1, id, action = (string)null }),
                Json.Serialize(new { version = 1, id, action = "" }),
                Json.Serialize(new { version = 1, id }),
                Json.Serialize(new { version = 1, id, action = 1 }),
                Json.Serialize(new { version = 1, id, action = "tools.scan" }),
                Json.Serialize(new { id, action = "tools.scan" }),
                "{", "null"
            })
            {
                var app = new SimApp();
                var sender = new object();
                var probe = new ProbeSession();
                using (var router = new EditorBridge(app, sender, app.ActiveDocument, app.ActiveWindow, () => true, probe))
                {
                    Func<string, Dictionary<string, object>> send = message =>
                        Dict(Json.DeserializeObject(router.Dispatch(sender, Client.Page, Client.Page, message)));
                    var point = send(Json.Serialize(new { version = 1, id = "formulaweave.word.1", action = "selection" }));
                    Assert((bool)point["ok"] && (string)point["kind"] == "caret", "Начальное выделение.");
                    var rejected = send(invalid);
                    var stale = send(Json.Serialize(new {
                        version = 1, id = "formulaweave.word.3", action = "insert", token = point["token"], omml = xml,
                        windowId = point["windowId"], documentId = point["documentId"]
                    }));
                    Assert(!(bool)rejected["ok"] && !rejected.ContainsKey("token") && !rejected.ContainsKey("items"),
                        "Некорректная команда не должна возвращать данные документа.");
                    Assert(!(bool)stale["ok"] && probe.Writes == 0 && probe.Reads == 1,
                        "После отказа осталась привязка редактора: " + invalid);
                    if (invalid.Contains(id))
                        Assert((string)rejected["id"] == id && (int)rejected["version"] == 1,
                            "Отказ должен относиться к текущему запросу редактора.");
                }
            }
        }

        private static void TestEditorBridge()
        {
            TestRejectedEditorCommands();
            const string page = Client.Page;
            const string exchange = "https://formulaweave.invalid/word-exchange.html";
            var app = new SimApp();
            var sender = new object();
            var probe = new ProbeSession();
            bool visible = true;
            var router = new EditorBridge(app, sender, app.ActiveDocument, app.ActiveWindow, () => visible, probe);
            string scan = Json.Serialize(new { id = "tools", action = "tools.scan" });
            int sequence = 0;
            Func<string> editor = () => Json.Serialize(new { version = 1, id = "formulaweave.word." + ++sequence, action = "selection" });
            foreach (string message in new[] { scan, editor() })
            {
                Assert(router.Dispatch(new object(), page, page, message) == null &&
                    router.Dispatch(sender, exchange, page, message) == null &&
                    router.Dispatch(sender, page, exchange, message) == null &&
                    router.Dispatch(sender, page + "#x", page + "#x", message) == null, "Чужой отправитель.");
            }
            Assert(probe.Reads == 0, "Постороннее чтение.");
            Func<string, Dictionary<string, object>> send = message =>
                Dict(Json.DeserializeObject(router.Dispatch(sender, page, page, message)));
            visible = false;
            var lost = send(scan);
            Assert(!(bool)lost["ok"] && !lost.ContainsKey("items"), "Скрытый клиент получил список.");
            visible = true;
            probe.OnRead = delegate { Assert(router.Dispatch(sender, page, page, scan) == null, "Повторный вход через другой мост."); };
            string xml = MathXml(Run("u")).Replace("<m:oMath>", "<m:oMath" + Names + ">");
            Func<Dictionary<string, object>, string> insert = selected => Json.Serialize(new {
                version = 1, id = "formulaweave.word." + ++sequence, action = "insert", token = selected["token"], omml = xml,
                windowId = selected["windowId"], documentId = selected["documentId"]
            });
            Func<Dictionary<string, object>, string> prepare = s => Json.Serialize(new {
                id = "preview", action = "tools.prepare", token = s["token"],
                picks = Picks(s, "denominator", "T", true), text = "τ"
            });
            var first = send(editor());
            var prior = send(scan);
            Assert((bool)send(insert(first))["ok"] && probe.Writes == 1,
                "Чтение списка не должно сбрасывать выбор редактора.");
            Assert(!(bool)send(prepare(prior))["ok"], "Снимок не сброшен после вставки.");
            var next = send(Json.Serialize(new { version = 1, id = "formulaweave.word." + ++sequence,
                action = "selection", windowId = first["windowId"], documentId = first["documentId"] }));
            var plan = send(prepare(send(scan)));
            Assert((bool)send(Json.Serialize(new { id = "write", action = "tools.apply", plan = plan["plan"] }))["ok"],
                "Маршрутизация групповой правки.");
            Assert(!(bool)send(insert(next))["ok"] && probe.Writes == 1, "Осталась старая привязка редактора.");
            router.Dispose();
            Assert(router.Dispatch(sender, page, page, editor()) == null && router.Dispatch(sender, page, page, scan) == null,
                "Команды после закрытия панели.");
        }
    }
}
