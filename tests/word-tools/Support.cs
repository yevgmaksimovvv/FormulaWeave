using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 12 * 1024 * 1024 };
        private static int assertions;

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                if (args.SequenceEqual(new[] { "--inventory" }))
                {
                    Console.InputEncoding = new UTF8Encoding(false);
                    Console.OutputEncoding = new UTF8Encoding(false);
                    var source = BatchSource.Parse(Console.In.ReadToEnd());
                    Assert(source.FieldRisk == "" && source.NumberRisk == "", "Сканирование недоступно.");
                    Assert(source.Marks.Count == 0 && source.Sequences.Count == 0, "Чужие поля стали целями ссылок.");
                    Assert(source.Items.Count == 14 && source.Items[13].Omml == null &&
                        source.Items[13].Reason == BatchRules.Restricted, "Пропуск в основной части.");
                    Console.WriteLine(Json.Serialize(new {
                        items = source.Items.Select(i => i.Public()).ToArray(), fields = source.FieldCount,
                        pictures = source.Pictures, embedded = source.Embedded
                    }));
                    return 0;
                }
                if (args.SequenceEqual(new[] { "--bridge" }))
                {
                    // Only the in-memory fixture is available to this test channel.
                    Console.InputEncoding = new UTF8Encoding(false);
                    Console.OutputEncoding = new UTF8Encoding(false);
                    var app = new SimApp();
                    var sender = new object();
                    using (var bridge = new EditorBridge(app, sender, app.ActiveDocument, app.ActiveWindow, () => true))
                    {
                        string message;
                        while ((message = Console.ReadLine()) != null)
                            Console.WriteLine(bridge.Dispatch(sender, Client.Page, Client.Page, message));
                    }
                    return 0;
                }
                if (args.Length == 0) Isolated();
                else if (args.SequenceEqual(new[] { "--live" })) Live();
                else return 2;
                Console.WriteLine("Проверки пройдены: " + assertions);
                return 0;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine(e);
                return 1;
            }
        }

        private static void Assert(bool value, string reason)
        {
            assertions++;
            if (!value) throw new InvalidOperationException(reason);
        }

        private static Dictionary<string, object> Dict(object value)
        {
            return (Dictionary<string, object>)value;
        }

        private static Dictionary<string, object>[] Rows(object value)
        {
            return ((object[])value).Select(Dict).ToArray();
        }

        private sealed class Client
        {
            internal Action OnActive { get; set; }
            internal readonly object Sender = new object();
            internal readonly WordTools Tools;
            internal const string Page = "https://formulaweave.invalid/index.html";
            private int index;
            internal bool Active = true;
            internal int Invalidated;
            internal Client(object app)
            {
                Tools = new WordTools(app, Sender, (object)((dynamic)app).ActiveDocument,
                    (object)((dynamic)app).ActiveWindow, delegate {
                        if (OnActive != null) OnActive();
                        return Active;
                    }, () => Invalidated++);
            }

            internal Dictionary<string, object> Post(string action, object data = null, bool ok = true)
            {
                var fields = data == null ? new Dictionary<string, object>() : Dict(Json.DeserializeObject(Json.Serialize(data)));
                fields.Add("action", "tools." + action);
                string id = (++index).ToString();
                fields.Add("id", id);
                string reply = Tools.Dispatch(Sender, Page, Page, Json.Serialize(fields));
                var result = Dict(Json.DeserializeObject(reply));
                Assert((string)result["id"] == id, "Неверный идентификатор ответа.");
                Assert((bool)result["ok"] == ok, action + " — " + (result.ContainsKey("error") ? result["error"] : "неожиданный успех"));
                return result;
            }

            internal Dictionary<string, object> Scan() { return Post("scan"); }
        }

        private const string Names = " xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"" +
            " xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\"";
        private const string Relations = "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
            "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" " +
            "Target=\"word/document.xml\"/></Relationships>";
        private const string Types = "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
            "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>" +
            "<Override PartName=\"/word/document.xml\" " +
            "ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>";
        private const string Heading = "<w:p><w:pPr><w:outlineLvl w:val=\"0\"/></w:pPr>" +
            "<w:r><w:t>Расчёт</w:t></w:r></w:p>";

        private static string Document(string body)
        {
            return "<w:document" + Names + "><w:body>" + body + "<w:sectPr/></w:body></w:document>";
        }

        private static string Flat(string body)
        {
            return "<pkg:package xmlns:pkg=\"http://schemas.microsoft.com/office/2006/xmlPackage\">" +
                "<pkg:part pkg:name=\"/_rels/.rels\" pkg:contentType=\"application/vnd.openxmlformats-package.relationships+xml\">" +
                "<pkg:xmlData>" + Relations + "</pkg:xmlData></pkg:part>" +
                "<pkg:part pkg:name=\"/word/document.xml\" " +
                "pkg:contentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\">" +
                "<pkg:xmlData>" + Document(body) + "</pkg:xmlData></pkg:part></pkg:package>";
        }

        private static string Local(string name)
        {
            return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, name + ".docx");
        }

        private static string Example(string name, string body)
        {
            string path = Local(name);
            using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write))
            using (var zip = new ZipArchive(file, ZipArchiveMode.Create))
            {
                foreach (var part in new Dictionary<string, string> {
                    { "[Content_Types].xml", Types }, { "_rels/.rels", Relations }, { "word/document.xml", Document(body) }
                })
                using (var writer = new StreamWriter(zip.CreateEntry(part.Key).Open(), new UTF8Encoding(false)))
                    writer.Write(part.Value);
            }
            return path;
        }

        private static string Run(string s) { return "<m:r><m:t>" + s + "</m:t></m:r>"; }
        private static string Text(string s) { return "<w:r><w:t xml:space=\"preserve\">" + s + "</w:t></w:r>"; }
        private static string MathXml(string inner) { return "<m:oMath>" + inner + "</m:oMath>"; }
        private static string Paragraph(string inner) { return "<w:p>" + inner + "</w:p>"; }
        private static string Fraction(string top, string down)
        {
            return "<m:f><m:num>" + top + "</m:num><m:den>" + down + "</m:den></m:f>";
        }

        private static string Ratio(string top) { return MathXml(Fraction(Run(top), Run("T"))); }
        private static string Display(string top)
        {
            return Paragraph("<m:oMathPara><m:oMathParaPr><m:jc m:val=\"centerGroup\"/></m:oMathParaPr>" +
                Ratio(top) + "</m:oMathPara>");
        }

        private static string WithNumber(string top, int n)
        {
            string code = "<w:fldSimple w:instr=\" SEQ Example \">" + Text(n.ToString()) + "</w:fldSimple>";
            if (n == 1) code = "<w:bookmarkStart w:id=\"44\" w:name=\"ExampleRate\"/>" + code + "<w:bookmarkEnd w:id=\"44\"/>";
            return Paragraph(Ratio(top) + Text(" (") + code + Text(")"));
        }

        private static string Demo()
        {
            return Heading + Paragraph(Text("Служебное предложение T")) +
                WithNumber("x", 1) + WithNumber("2π", 2) + WithNumber("s", 3) +
                "<w:tbl><w:tblPr><w:tblW w:w=\"4800\" w:type=\"dxa\"/></w:tblPr>" +
                "<w:tblGrid><w:gridCol w:w=\"4800\"/></w:tblGrid><w:tr><w:tc>" + WithNumber("P", 4) + "</w:tc></w:tr></w:tbl>" +
                Paragraph(Text("См. (") + "<w:fldSimple w:instr=\" REF ExampleRate \">" + Text("1") + "</w:fldSimple>" + Text(")")) +
                Heading + WithNumber("y", 5) +
                Paragraph(MathXml(Run("T=") + Fraction(Run("T"), "<m:sSub><m:e>" + Run("R") +
                    "</m:e><m:sub>" + Run("T") + "</m:sub></m:sSub>")) + Text(" (6)"));
        }
    }
}
