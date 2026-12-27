using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        private static void Live()
        {
            WordTools.Diagnostics = true;
            Assert(Process.GetProcessesByName("WINWORD").Length == 0, "Word уже открыт. Проверка остановлена.");
            dynamic app = Activator.CreateInstance(Type.GetTypeFromProgID("Word.Application", true));
            try
            {
                Assert(!(bool)app.Visible && (int)app.Documents.Count == 0, "Нужен отдельный скрытый Word без документов.");
                Console.WriteLine("Word " + app.Version + " " + app.Build);
                int failures = 0;
                foreach (var run in new Action<object>[] { LiveFractions, LiveBatch, LiveNumbers, LiveNested, LiveProtection })
                {
                    try { run((object)app); }
                    catch (Exception failure)
                    {
                        failures++;
                        Console.Error.WriteLine(failure);
                    }
                }
                Assert(failures == 0, "Ошибок в сценариях Word: " + failures);
            }
            finally
            {
                if (!(bool)app.Visible && (int)app.Documents.Count == 0) app.Quit(0);
                // Avoid dynamic COM binding after the Word server has exited.
                Marshal.FinalReleaseComObject((object)app);
            }
        }

        private static void OpenExample(object application, string path, Action<object, Client> run)
        {
            dynamic app = application;
            Assert(!(bool)app.Visible && (int)app.Documents.Count == 0, "Нужен отдельный скрытый Word без документов.");
            dynamic doc = app.Documents.Open(FileName: path, ReadOnly: false, AddToRecentFiles: false);
            try
            {
                Assert(String.Equals((string)doc.FullName, path, StringComparison.OrdinalIgnoreCase), "Открыт другой документ.");
                doc.Range(0, 0).Select();
                run((object)doc, new Client(application));
            }
            finally { doc.Close(0); }
        }

        private static void Save(object document, string path)
        {
            Assert(!File.Exists(path), "Путь результата уже занят.");
            ((dynamic)document).SaveAs2(FileName: path, FileFormat: 12, AddToRecentFiles: false);
        }

        private static string[] Values(object document)
        {
            dynamic fields = ((dynamic)document).Fields;
            var list = new List<string>();
            for (int i = 1; i <= (int)fields.Count; ++i) list.Add((string)fields[i].Result.Text);
            return list.ToArray();
        }

        private static string[] Picks(Dictionary<string, object> scan, string role, string symbol, bool firstSection)
        {
            var rows = Rows(scan["items"]);
            return rows.Where(item => !firstSection || item["sectionId"].Equals(rows[0]["sectionId"]))
                .SelectMany(item => Rows(item["slots"]))
                .Where(slot => (role == null || role == (string)slot["role"]) && (string)slot["symbol"] == symbol)
                .Select(slot => (string)slot["key"]).ToArray();
        }

        private static void VerifyBatch(object document, Client client)
        {
            dynamic doc = document;
            var scan = client.Scan();
            Assert(Picks(scan, "denominator", "τ", true).Length == 4, "Нужны четыре точные замены.");
            Assert(Picks(scan, "denominator", "T", false).Length == 1, "Изменился второй раздел.");
            Assert(Picks(scan, "subscript", "T", false).Length == 1, "Изменился индекс.");
            Assert(((string)doc.Content.Text).Contains("предложение T"), "Изменён обычный текст.");
            Assert((bool)doc.Bookmarks.Exists("ExampleRate"), "Повреждена чужая закладка.");
        }

        private static void LiveFractions(object app)
        {
            Console.WriteLine("Виды дроби и сохранение записи отмены при чтении структуры");
            string bar = Fraction(Run("a"), Run("b"));
            string without = bar.Replace("<m:f>", "<m:f><m:fPr><m:type m:val=\"noBar\"/></m:fPr>");
            string body = Paragraph(MathXml(bar)) + Paragraph(MathXml(without));
            OpenExample(app, Example("fraction-types", body), delegate(object document, Client client) {
                dynamic doc = document;
                var snapshot = client.Scan();
                Assert((string)snapshot["name"] == "fraction-types.docx", "Имя без пути.");
                dynamic record = ((dynamic)app).UndoRecord;
                const string title = "FormulaWeave — проверка вида дроби";
                int[] types = new int[2];
                string[] before = new string[2];
                for (int i = 0; i < 2; i++)
                {
                    dynamic eq = doc.OMaths[i + 1];
                    types[i] = (int)eq.Functions[1].Frac.Type;
                    before[i] = EquationStructure.Read((object)eq, (int)eq.Range.Start, (int)eq.Range.End);
                }
                Assert(types[0] != types[1] && before[0] != before[1], "Word не различил bar и noBar.");
                record.StartCustomRecord(title);
                try
                {
                    for (int i = 0; i < 2; i++)
                    {
                        dynamic eq = doc.OMaths[i + 1];
                        string after = EquationStructure.Read((object)eq, (int)eq.Range.Start, (int)eq.Range.End);
                        Assert(before[i] == after && (bool)record.IsRecordingCustomRecord &&
                            (int)record.CustomRecordLevel == 1 && (string)record.CustomRecordName == title,
                            "Изменение структуры или завершение записи отмены при чтении.");
                    }
                }
                finally
                {
                    if ((bool)record.IsRecordingCustomRecord && (string)record.CustomRecordName == title)
                        record.EndCustomRecord();
                }
            });
        }

        private static void LiveBatch(object app)
        {
            Console.WriteLine("Поиск по разделу, таблица, проверка выбора, отмена и повтор");
            string saved = Local("batch-after");
            OpenExample(app, Example("batch-before", Demo()), delegate(object document, Client client) {
                dynamic doc = document;
                string[] fields = Values(document);
                Assert(fields.Length == 6, "Число исходных полей.");
                string before = (string)doc.Content.Text;
                var scan = client.Scan();
                var rows = Rows(scan["items"]);
                Assert(rows.Length == 6 && (int)rows[3]["table"] == 1, "Не найдена формула в таблице.");
                Assert(rows[0]["section"].Equals(rows[4]["section"]) && !rows[0]["sectionId"].Equals(rows[4]["sectionId"]),
                    "Разделы с одинаковыми заголовками.");
                var picks = Picks(scan, "denominator", "T", true);
                Assert(picks.Length == 4, "Нужны четыре знаменателя.");
                var some = client.Post("prepare", new { token = scan["token"], picks = picks.Take(2).ToArray(), text = "τ" });
                Assert((int)some["count"] == 2, "Неверная выборка.");
                doc.Range(1, 1).Select();
                client.Post("apply", new { plan = some["plan"] }, false);
                Assert((string)doc.Content.Text == before, "Устаревший выбор изменил документ.");
                scan = client.Scan();
                var plan = client.Post("prepare", new { token = scan["token"], picks = Picks(scan, "denominator", "T", true), text = "τ" });
                Assert(Rows(plan["changes"]).Length == 4 && (string)doc.Content.Text == before, "Предпросмотр изменил документ.");
                client.Post("apply", new { plan = plan["plan"] });
                string after = (string)doc.Content.Text;
                VerifyBatch(document, client);
                Assert(Values(document).SequenceEqual(fields), "Затронуты чужие поля.");
                Assert((bool)doc.Undo(1) && (string)doc.Content.Text == before, "Отмена группы.");
                Assert((bool)doc.Redo(1) && (string)doc.Content.Text == after, "Повтор группы.");
                Save(document, saved);
            });
            OpenExample(app, saved, VerifyBatch);
        }

        private static void Number(object document, Client client, int index, string placement)
        {
            Console.WriteLine("Номер, формула " + index + ", " + placement);
            ((dynamic)document).OMaths[index].Range.Select();
            var scan = client.Scan();
            var state = Dict(scan["numbering"]);
            Assert((string)state["selected"] == "m" + index, "Другая формула.");
            Assert((string)state["placement"] == placement && (string)state["addError"] == "", (string)state["addError"]);
            client.Post("number", new { token = scan["token"] });
        }

        private static string[] OwnedNames(object document)
        {
            dynamic marks = ((dynamic)document).Bookmarks;
            var names = new List<string>();
            for (int i = 1; i <= (int)marks.Count; ++i)
            {
                string name = (string)marks[i].Name;
                if (NumberBook.OwnName(name)) names.Add(name);
            }
            names.Sort(StringComparer.Ordinal);
            return names.ToArray();
        }

        private static void LiveNumbers(object app)
        {
            Console.WriteLine("SEQ, REF, повторное редактирование и проверка отображения");
            string path = Example("numbers-before", Paragraph(Text("A ") + Ratio("x") + Text(" ;")) +
                Paragraph(Text("B ") + Ratio("y") + Text(" ;")) + Paragraph(Text("См.")) +
                Display("P") + Heading + Display("Q"));
            string saved = Local("numbers-after");
            string[] names = null;
            OpenExample(app, path, delegate(object document, Client client) {
                dynamic doc = document;
                var scan = client.Scan();
                client.Post("goto", new { token = scan["token"], target = "m2" });
                Number(document, client, 2, "inline");
                int at = (int)doc.Paragraphs[3].Range.End - 1;
                doc.Range(at, at).Select();
                scan = client.Scan();
                var numbering = Dict(scan["numbering"]);
                Assert((string)numbering["linkError"] == "", (string)numbering["linkError"]);
                Assert(Rows(numbering["targets"]).Single()["target"].Equals("m2"), "Нет исходной цели для REF.");
                client.Post("reference", new { token = scan["token"], target = "m2" });
                string previous = (string)doc.Content.Text;
                Assert(Values(document).SequenceEqual(new[] { "1", "1" }), "Первая ссылка.");
                string[] original = OwnedNames(document);
                Assert(original.Length == 2, "Нет двух закладок.");
                Number(document, client, 1, "inline");
                string moved = (string)doc.Content.Text;
                Assert(Values(document).SequenceEqual(new[] { "1", "2", "2" }), "REF не переместился на 2.");
                bool undone = (bool)doc.Undo(1);
                bool restored = undone && (string)doc.Content.Text == previous && original.SequenceEqual(OwnedNames(document));
                bool redone = (bool)doc.Redo(1);
                Assert(redone && (string)doc.Content.Text == moved, "Повтор нумерации.");
                doc.OMaths[2].Range.InsertXML(Flat(Paragraph(Ratio("Z"))));
                doc.Range(0, 0).Select();
                Assert(original.All(n => OwnedNames(document).Contains(n)), "При правке потеряна закладка.");
                scan = client.Scan();
                client.Post("update", new { token = scan["token"] });
                Assert(Values(document).SequenceEqual(new[] { "1", "2", "2" }), "Повторное редактирование.");
                doc.Fields[1].Locked = true;
                scan = client.Scan();
                Assert((string)Dict(scan["numbering"])["updateError"] != "", "Не замечена блокировка.");
                client.Post("update", new { token = scan["token"] }, false);
                doc.Fields[1].Locked = false;
                Number(document, client, 3, "below");
                Assert((int)doc.OMaths[3].Type == 0 && (int)doc.Paragraphs[5].Alignment == 2 &&
                    (int)doc.Paragraphs[5].OutlineLevel == 10 && (int)doc.Paragraphs[6].OutlineLevel == 1 &&
                    (int)doc.Paragraphs[4].KeepWithNext != 0, "Потерян отдельный абзац или соседний заголовок.");
                Number(document, client, 4, "below");
                names = OwnedNames(document);
                Assert(names.Length == 5, "Число собственных закладок.");
                Assert(restored, "Отмена нумерации.");
                Save(document, saved);
            });
            OpenExample(app, saved, delegate(object document, Client client) {
                dynamic doc = document;
                var scan = client.Scan();
                var state = Dict(scan["numbering"]);
                Assert((string)state["updateError"] == "" && Rows(state["targets"]).Length == 4, "Список целей после открытия.");
                Assert(Values(document).SequenceEqual(new[] { "1", "2", "2", "3", "4" }) &&
                    OwnedNames(document).SequenceEqual(names), "Связь номера после сохранения.");
                Assert((int)doc.OMaths[3].Type == 0 && (int)doc.OMaths[4].Type == 0 &&
                    ((string)doc.OMaths[2].Range.Text).Normalize(NormalizationForm.FormKC).Contains("Z"), "Формат или правка после сохранения.");
            });
        }

        private static void LiveNested(object app)
        {
            Console.WriteLine("Вложенная дробь, нижний и верхний индексы");
            string nested = Fraction(Run("a"), Fraction(Run("b"), Run("T")));
            string scripts = "<m:sSubSup><m:e>" + Run("R") + "</m:e><m:sub>" +
                Run("T") + "</m:sub><m:sup>" + Run("T") + "</m:sup></m:sSubSup>";
            OpenExample(app, Example("nested", Paragraph(MathXml(nested + Run("+") + scripts))),
                delegate(object document, Client client) {
                    var scan = client.Scan();
                    var picks = Picks(scan, null, "T", true);
                    Assert(picks.Length == 3, "Вложенные цели.");
                    var preview = client.Post("prepare", new { token = scan["token"], picks = picks, text = "t" });
                    client.Post("apply", new { plan = preview["plan"] });
                    Assert(Picks(client.Scan(), null, "t", true).Length == 3, "Результат во вложенных аргументах.");
                });
        }
    }
}
