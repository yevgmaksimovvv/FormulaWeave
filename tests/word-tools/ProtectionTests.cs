using System;
using System.IO;
using System.Linq;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        private static readonly string[] ProtectedActions = { "apply", "number", "reference", "update" };

        private static void CheckProtectedRefusal(Client client, string action, object prepared)
        {
            int invalidated = client.Invalidated;
            var denied = client.Post(action, prepared, false);
            Assert((string)denied["error"] == BatchRules.Protected && client.Invalidated == invalidated,
                "Запрет должен сработать до записи при защите документа.");
            var repeated = client.Post(action, prepared, false);
            Assert((string)repeated["error"] == BatchRules.Stale, "Отказ не отозвал прежнюю цель.");
            var scan = client.Post("scan", null, false);
            Assert((string)scan["error"] == BatchRules.Protected &&
                new[] { denied, repeated, scan }.All(reply => reply.Count == 3 && !reply.ContainsKey("items") &&
                    !reply.ContainsKey("token") && !reply.ContainsKey("name")),
                "Из защищённого документа получены лишние данные.");
        }

        private static void ProtectedModel()
        {
            foreach (string action in ProtectedActions)
            {
                var app = new SimApp();
                var doc = app.ActiveDocument;
                var client = new Client(app);
                object command = Command(app, client, action);
                string before = doc.Xml;
                int reads = 0;
                doc.OnRead = delegate { reads++; };
                doc.ProtectionType = 3;
                CheckProtectedRefusal(client, action, command);
                Assert(doc.Record.Starts == 0 && doc.Writes == 0 && doc.Undos == 0 && reads == 0 &&
                    doc.Xml == before && doc.ProtectionType == 3, "Обращение к защищённому содержимому.");
            }
        }

        // --live only. Each test owns a new DOCX and enables read-only editing
        // in memory after obtaining a valid ticket. No protection is removed,
        // no protected version is saved and no password or IRM is needed.
        private static void LiveProtection(object application)
        {
            foreach (string action in ProtectedActions)
            {
                Console.WriteLine("Защита документа после подготовки команды " + action);
                string content = action == "apply" ? Demo() :
                    Paragraph(Text("A ") + Ratio("x") + Text(" ;")) +
                    Paragraph(Text("B ") + Ratio("y") + Text(" ;")) + Paragraph(Text("См."));
                string path = Example("protected-" + action, content);
                byte[] original = File.ReadAllBytes(path);
                OpenExample(application, path, delegate(object document, Client client) {
                    dynamic doc = document;
                    dynamic app = application;
                    Assert((int)doc.ProtectionType == -1 && !(bool)doc.ReadOnly, "Нужен новый редактируемый образец.");
                    if (action == "number") doc.OMaths[2].Range.Select();
                    if (action == "reference" || action == "update")
                    {
                        Number(document, client, 1, "inline");
                        int at = (int)doc.Paragraphs[3].Range.End - 1;
                        doc.Range(at, at).Select();
                        if (action == "update")
                        {
                            var target = client.Scan();
                            client.Post("reference", new { token = target["token"], target = "m1" });
                            Assert(Values(document).SequenceEqual(new[] { "1", "1" }), "Исходная ссылка защищаемого файла.");
                        }
                    }

                    var scan = client.Scan();
                    var numbers = Dict(scan["numbering"]);
                    object command = new { token = scan["token"] };
                    if (action == "apply")
                    {
                        string[] picks = Picks(scan, "denominator", "T", true);
                        Assert(picks.Length == 4, "Перед защитой нужны четыре знаменателя.");
                        var preview = client.Post("prepare", new { token = scan["token"], picks = picks, text = "τ" });
                        Assert((int)preview["count"] == 4, "План до защиты.");
                        command = new { plan = preview["plan"] };
                    }
                    if (action == "number")
                        Assert((string)numbers["addError"] == "" && (string)numbers["selected"] == "m2",
                            "Цель нумерации была недоступна до защиты.");
                    if (action == "reference")
                    {
                        Assert((string)numbers["linkError"] == "" &&
                            (string)Rows(numbers["targets"]).Single()["target"] == "m1", "Цель ссылки до защиты.");
                        command = new { token = scan["token"], target = "m1" };
                    }
                    if (action == "update")
                        Assert((string)numbers["updateError"] == "" && (int)numbers["references"] == 1,
                            "До защиты нужны действующие номер и ссылка.");

                    Assert(Object.ReferenceEquals(document, (object)app.ActiveDocument) &&
                        String.Equals(path, (string)doc.FullName, StringComparison.OrdinalIgnoreCase),
                        "Перед защитой сменилось окно Word.");
                    doc.Protect(3, false, "", false, false); // wdAllowOnlyReading, UseIRM = false
                    Assert((int)doc.ProtectionType == 3 && !(bool)app.UndoRecord.IsRecordingCustomRecord,
                        "Word не включил запрошенную защиту.");
                    string text = (string)doc.Content.Text;
                    string[] values = Values(document), marks = OwnedNames(document);
                    string body = BatchSource.Parse(WordRecord.ReadXml(application, (object)doc.Content)).Stamp;
                    CheckProtectedRefusal(client, action, command);
                    Assert((int)doc.ProtectionType == 3 && !(bool)app.UndoRecord.IsRecordingCustomRecord &&
                        Object.ReferenceEquals(document, (object)app.ActiveDocument), "Изменилась защита или контекст.");
                    Assert(text == (string)doc.Content.Text && values.SequenceEqual(Values(document)) &&
                        marks.SequenceEqual(OwnedNames(document)) &&
                        body == BatchSource.Parse(WordRecord.ReadXml(application, (object)doc.Content)).Stamp,
                        "После отказа изменились текст, формулы, поля или закладки.");
                });
                Assert(original.SequenceEqual(File.ReadAllBytes(path)), "Исходный DOCX изменился на диске.");
            }
        }
    }
}
