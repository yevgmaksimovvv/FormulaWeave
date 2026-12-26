using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Xml.Linq;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    internal static partial class Tests
    {
        private const string Latex = "\\(\\frac{\\sqrt{j+1}}{y-2}\\)";

        private sealed class MemoryClipboard : IDocsClipboard
        {
            private uint sequence;
            internal bool ChangeOnRead;
            internal Action BeforeWrite;
            public uint Sequence
            {
                get { return ChangeOnRead ? sequence++ : sequence; }
                set { sequence = value; }
            }
            internal string Payload = Input, Value;
            internal int Reads, Writes;
            internal bool Blocked;
            internal MemoryClipboard() { Sequence = 15; }
            public bool Read(out string payload, out uint sequence)
            {
                Reads++;
                payload = Payload;
                sequence = Sequence;
                return !Blocked && Payload != null;
            }
            public bool Write(uint sequence, string formula, Func<bool> current)
            {
                if (BeforeWrite != null) BeforeWrite();
                if (Blocked || !current() || sequence != Sequence) return false;
                Writes++;
                Value = formula;
                Sequence++;
                return true;
            }
        }

        private static FakeWord Selected()
        {
            var app = new FakeWord();
            var doc = app.ActiveDocument;
            doc.Range(5, 5).InsertXML(EquationXml.Package(Fraction("j")));
            doc.Range(doc.EquationStart, doc.EquationEnd).Select();
            doc.Writes = 0;
            return app;
        }

        private sealed class ExchangeCase
        {
            internal readonly FakeWord App;
            internal readonly MemoryClipboard Clipboard = new MemoryClipboard();
            internal readonly DocsExchange Exchange;
            internal Dictionary<string, object> Request;
            internal bool FailSend;

            internal ExchangeCase(bool selected)
            {
                App = selected ? Selected() : new FakeWord();
                Exchange = new DocsExchange(new WordSession(App), Clipboard, delegate(string message)
                {
                    if (FailSend) throw new InvalidOperationException();
                    Request = (Dictionary<string, object>)Json.DeserializeObject(message);
                });
                Check(!Exchange.Begin(false) && !Exchange.Begin(true) && Clipboard.Reads == 0, "inactive before hello");
                Exchange.Hello();
                Exchange.Receive(Json.Serialize(new { id = "unrelated", kind = "ready" }));
                Check(!Exchange.Ready && !Exchange.Begin(true), "foreign handshake");
                Exchange.Receive(Json.Serialize(new { id = Request["id"], kind = "ready" }));
                Check(Exchange.Ready && !Exchange.Waiting, "client ready");
            }

            internal string Response(string value, string kind = null)
            {
                return Json.Serialize(new { id = Request["id"], token = Request["token"],
                    kind = kind ?? (string)Request["kind"], value });
            }
        }

        private static void Frozen(bool paste, Action<ExchangeCase> change)
        {
            var flow = new ExchangeCase(!paste);
            Check(flow.Exchange.Begin(paste), "valid request");
            var document = flow.App.ActiveDocument;
            string reply = flow.Response(paste ? Fraction("q") : Latex);
            change(flow);
            flow.Exchange.Receive(reply);
            Check(document.Writes == 0 && flow.App.ActiveDocument.Writes == 0 && flow.Clipboard.Writes == 0 &&
                flow.App.UndoRecord.Starts == 0, "stale command had effects");
        }

        private static void DocsActions()
        {
            DocsWriteSafety();
            var addin = new AddIn();
            var ribbon = XElement.Parse(addin.GetCustomUI("Microsoft.Word.Document"));
            XNamespace ui = ribbon.Name.Namespace;
            Check(ribbon.Element(ui + "commands").Elements().Select(item => (string)item.Attribute("idMso"))
                .SequenceEqual(new[] { "Copy", "Paste" }), "only Copy/Paste");
            foreach (var callback in ribbon.DescendantsAndSelf().Attributes().Where(a =>
                new[] { "onAction", "onLoad", "getPressed", "getLabel" }.Contains(a.Name.LocalName)))
                Check(typeof(IRibbonCommands).GetMethod(callback.Value) != null, "ribbon method");
            bool cancel = true;
            addin.DocsCopy(null, ref cancel);
            Check(!cancel && !addin.DocsEnabled(null), "default Copy");
            cancel = true;
            addin.DocsPaste(null, ref cancel);
            Check(!cancel, "default Paste");
            addin.ToggleDocs(null, true);
            Check(!addin.DocsEnabled(null), "no Word attached");
            string type;
            Check(!DocsWebView.Available && DocsWebView.Open("GET", DocsWebView.Script, out type) == null, "no module in native build");
            using (var stream = DocsWebView.Open("GET", DocsWebView.Entry, out type))
                Check(stream != null && !stream.CanWrite && type.StartsWith("text/html"), "built-in shell");
            Check(DocsWebView.Open("POST", DocsWebView.Entry, out type) == null &&
                DocsWebView.Open("GET", OfflineSite.Entry, out type) == null &&
                DocsWebView.Open("GET", DocsWebView.Entry + "#x", out type) == null, "isolated site");

            foreach (bool paste in new[] { false, true })
            {
                Frozen(paste, f => f.App.ActiveDocument.Range(1, 1).Select());
                Frozen(paste, f => f.App.ActiveDocument = new FakeDocument());
                Frozen(paste, f => f.App.ActiveWindow = new FakeWindow(f.App.ActiveDocument));
                Frozen(paste, f => f.App.ActiveDocument.Text = "S" + f.App.ActiveDocument.Text.Substring(1));
                Frozen(paste, f => f.App.ActiveDocument.TrackRevisions = true);
                Frozen(paste, f => f.Clipboard.Sequence++);
                Frozen(paste, f => f.Exchange.Stop());
                Frozen(paste, f => { f.App.ActiveDocument.Range(0, 3).Select(); f.Exchange.Begin(false); });
            }
            Frozen(false, f => f.Clipboard.Blocked = true);
            Frozen(false, f => f.Clipboard.BeforeWrite = f.Exchange.Stop);
            Frozen(true, f => f.App.UndoRecord.IsRecordingCustomRecord = true);
            var c = new ExchangeCase(true);
            var doc = c.App.ActiveDocument;
            c.Clipboard.ChangeOnRead = true;
            Check(!c.Exchange.Begin(false) && !c.Exchange.Waiting, "clipboard changed while capturing selection");
            c.Clipboard.ChangeOnRead = false;
            Check(c.Exchange.Begin(false) && c.Clipboard.Reads == 0 && c.Clipboard.Writes == 0, "copy pending only");
            Check(c.Request.Count == 4 && ((string)c.Request["omml"]).StartsWith("<m:oMath"), "only selected OMML");
            var response = c.Response(Latex);
            c.Exchange.Receive(response.Replace((string)c.Request["id"], "unknown"));
            c.Exchange.Receive(response.Replace((string)c.Request["token"], "wrong"));
            c.Exchange.Receive(response.Replace("{", "{\"other\":\"x\","));
            c.Exchange.Receive("{");
            Check(c.Exchange.Waiting && c.Clipboard.Writes == 0, "invalid response ignored");
            c.Exchange.Receive(response);
            c.Exchange.Receive(response);
            Check(c.Clipboard.Value == Latex && c.Clipboard.Writes == 1 && doc.Writes == 0, "copy once");
            Check(c.Exchange.Begin(false), "new copy");
            c.Exchange.Receive(c.Response("style", "decline"));
            Check(c.Clipboard.Writes == 1 && c.Exchange.Status == DocsExchange.NotCopied &&
                c.Exchange.Advice.Contains("жирное"), "style warning, original clipboard retained");
            Check(c.Exchange.Begin(false), "matrix copy");
            c.Exchange.Receive(c.Response("matrix", "decline"));
            Check(c.Clipboard.Writes == 1 && c.Exchange.Status == DocsExchange.NotCopied &&
                c.Exchange.Advice.Contains("Матрица"), "matrix warning, original clipboard retained");
            Check(c.Exchange.Begin(false), "binomial copy");
            c.Exchange.Receive(c.Response("binomial", "decline"));
            Check(c.Clipboard.Writes == 1 && c.Exchange.Status == DocsExchange.NotCopied &&
                c.Exchange.Advice.Contains("биномиальный"), "lossy binomial refused");
            var timeout = new ExchangeCase(true);
            Check(timeout.Exchange.Begin(false), "request before timeout");
            string late = timeout.Response(Latex);
            timeout.Exchange.Disconnect("Нет ответа.");
            timeout.Exchange.Receive(late);
            Check(!timeout.Exchange.Ready && timeout.Clipboard.Writes == 0 &&
                timeout.Exchange.Status == DocsExchange.NotCopied && timeout.Exchange.Advice.Contains("Нет ответа"),
                "timeout, original clipboard retained");
            foreach (string value in new[] { "raw", "\\(\\)", "\\( \\)", "\\(x\\)\\(y\\)", "\\(\\input{a}\\)",
                "\\(\\frac{a}{b\\)", "\\(x\ny\\)", "\\(a\0b\\)" })
            {
                Check(c.Exchange.Begin(false), "copy to validate");
                c.Exchange.Receive(c.Response(value));
                Check(c.Clipboard.Writes == 1, "bad output rejected");
            }
            c.FailSend = true;
            Check(!c.Exchange.Begin(false) && !c.Exchange.Waiting, "dispatch failure leaves default");
            c.FailSend = false;
            foreach (var span in new[] { doc.Range(0, 2), doc.Range(doc.EquationStart + 1, doc.EquationEnd),
                doc.Range(doc.EquationStart + 1, doc.EquationStart + 1), doc.Range(0, doc.EquationEnd) })
            {
                span.Select();
                Check(!c.Exchange.Begin(false) && !c.Exchange.Begin(true), "partial and ordinary selections pass");
            }

            var p = new ExchangeCase(false);
            Check(!p.Exchange.Begin(false) && p.Clipboard.Reads == 0, "caret copy untouched");
            foreach (string value in new[] { null, WordText, Input.Replace(@"\\u001a", @"extra\\u001a"),
                Input.Replace(@"\\u001e", @"\\u001e extra"), Input.Replace(@"\\u001e", @"\\u001e\\u001aq\\u001e"),
                "{", "" })
            {
                p.Clipboard.Payload = value;
                Check(!p.Exchange.Begin(true) && !p.Exchange.Waiting && p.Exchange.Advice == null, "ordinary or mixed paste untouched");
            }
            foreach (string value in new[] { Input.Replace("frac", "unknown"), Input.Replace("null,", ""),
                Input.Replace("equation_function", "unknown") })
            {
                p.Clipboard.Payload = value;
                Check(p.Exchange.Begin(true) && !p.Exchange.Waiting && p.Exchange.Status == DocsExchange.NotPasted &&
                    p.Exchange.Advice.Contains("DOCX") && p.App.ActiveDocument.Writes == 0, "avoid flat paste of single formula");
            }
            p.Clipboard.Payload = Input.Replace(@"{""data""", @"{""unrelated"":""private"",""data""");
            Check(p.Exchange.Begin(true) && p.App.ActiveDocument.Writes == 0, "paste pending");
            Check(p.Request.Count == 5 && p.Request.ContainsKey("spacers") && p.Request.ContainsKey("commands") &&
                !Json.Serialize(p.Request).Contains("private"), "only formula slots sent");
            p.Exchange.Receive(p.Response("<not-math/>"));
            Check(p.App.ActiveDocument.Writes == 0, "bad OMML not written");
            Check(p.Exchange.Begin(true), "paste retry");
            response = p.Response(Fraction("u"));
            p.Exchange.Receive(response);
            p.Exchange.Receive(response);
            Check(p.App.ActiveDocument.Writes == 1 && p.App.UndoRecord.Starts == 1 && p.App.UndoRecord.Ends == 1 &&
                p.Clipboard.Writes == 0, "validated paste, single undo step");
        }

        private static void DocsWriteSafety()
        {
            // Та же формула и те же знаки. Отличается только цвет. Вставка
            // по Ctrl+V должна проверять его так же, как кнопка редактора.
            const string color = "<w:rPr><w:color w:val=\"245BBC\"/></w:rPr>";
            string colored = Fraction("j").Replace("<m:r>", "<m:r>" + color);
            foreach (string failure in new[] { "wrong-color", "after", "select", "capture", "silent-noop", "before" })
            {
                var flow = new ExchangeCase(true);
                var doc = flow.App.ActiveDocument;
                string original = doc.Package;
                Check(flow.Exchange.Begin(true), "style change pending");
                doc.Failure = failure;
                flow.Exchange.Receive(flow.Response(colored));
                Check(flow.Exchange.Advice != null && doc.Package == original && doc.HistoryDepth == 1,
                    "Docs paste preserves original style and history");
                Check(doc.Undos == (failure == "silent-noop" || failure == "before" ? 0 : 1),
                    "Docs paste rolls back only its own change");
                Check(doc.Undo(1) && doc.Package == null, "older undo still works after Docs paste failure");
            }

            var app = Selected();
            var word = new WordSession(app);
            var capture = word.CaptureDocs(true, null);
            int calls = 0;
            Reject(delegate
            {
                word.InsertDocs(capture, EquationXml.Package(colored), delegate
                {
                    if (++calls == 1) return true;
                    // Другая правка между открытием записи отмены и InsertXML.
                    app.ActiveDocument.Record();
                    app.ActiveDocument.Text = "Test" + app.ActiveDocument.Text.Substring(4);
                    return false;
                });
            }, "stale after StartCustomRecord");
            Check(calls == 2 && app.ActiveDocument.Writes == 0 && app.ActiveDocument.Undos == 0 &&
                app.ActiveDocument.HistoryDepth == 2 && app.ActiveDocument.Text.StartsWith("Test") &&
                app.UndoRecord.Starts == 1 && app.UndoRecord.Ends == 1, "no rollback before our own write");
            app.ActiveDocument.Range(0, 2).Select();
            app.ActiveDocument.FailNextCapture = true;
            Check(word.CaptureDocs(false, null).Kind == "unsupported" && app.ActiveDocument.FailNextCapture,
                "ordinary selection skipped before XML capture");
        }

        // Канал только для тестов. Обе стороны работают с синтетическими
        // значениями в памяти без доступа к Word и системному буферу.
        private static void WireExchange()
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            var app = Selected();
            var clipboard = new MemoryClipboard();
            var exchange = new DocsExchange(new WordSession(app), clipboard, Console.WriteLine);
            exchange.Hello();
            exchange.Receive(Console.ReadLine());
            Check(exchange.Ready && exchange.Begin(false), "copy accepted");
            exchange.Receive(Console.ReadLine());
            Check(clipboard.Writes == 1 && clipboard.Value == Latex, "portable LaTeX");
            Check(exchange.Begin(true), "paste accepted");
            exchange.Receive(Console.ReadLine());
            Check(app.ActiveDocument.Writes == 1 && app.ActiveDocument.Text == "Head [b4]| Tail\r", "native fraction");
            var xml = XElement.Parse(EquationXml.Extract(app.ActiveDocument.Package));
            Check(xml.Element(EquationXml.M + "f") != null && app.UndoRecord.Ends == 1, "formula shape and undo");
        }

        private const string Input = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001a\\u0019b\\u001d4\\u001b\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,{\""eqfs_c\"":\""\\\\frac\""}]}]}}""}";
        private const string Plain = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001ae+7\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[]}]}}""}";
        private const string WordText = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""word\""}}""}";

        private static void DocsRead()
        {
            Vocabulary();
            bool structured;
            var f = DocsSlice.Read(Input, out structured);
            Check(structured, "single structured object");
            Check(f.Spacers == "\u001a\u0019b\u001d4\u001b\u001e" && f.Commands.Count == 1, "whole fraction");
            Check((int)f.Commands[0][0] == 1 && (string)f.Commands[0][1] == "\\frac", "known command");
            Check(DocsSlice.Read(Plain, out structured).Commands.Count == 0 && !structured, "simple expression");
            Check(DocsSlice.Read(WordText, out structured) == null && !structured, "normal selection");
            int sample = 0;
            foreach (var invalid in new[] {
                Input.Replace("frac", "unknown"), Input.Replace("frac", "sqrt"), Input.Replace("frac", "log"),
                Input.Replace("null,", ""), Input.Replace("null,", "null,null,"), Input.Replace("eqfs_c", "other"),
                Input.Replace("equation_function", "other"), Input.Replace(@"\\u001a", @"extra\\u001a"),
                Input.Replace(@"\\u001e", @"\\u001eextra"), Input.Replace(@"\\u001d4", @"\\u001d"),
                Plain.Replace("e+7", @"e\\u001e\\u001ah"), Plain.Replace("e+7", "(e"),
                Plain.Replace("e+7", "a;"), Plain.Replace("e+7", @"a\\u001f"),
                Plain.Replace(@"{""data""", @"{""d\u0061ta"":""x"",""data"""),
                Plain.Replace("e+7", new string('x', 4095)), new string('a', 524289)
            })
            {
                bool failed = false;
                try { DocsSlice.Read(invalid, out structured); }
                catch (InvalidDataException) { failed = true; }
                Check(failed, "malformed Docs object " + (++sample));
            }
        }

        private static DocsSlice SingleCommand(string command, string slots)
        {
            return DocsSlice.Validate("\u001a" + slots + "\u001e", new Dictionary<int, string> { { 1, command } });
        }

        private static void InvalidSlots(string command, string slots)
        {
            try { SingleCommand(command, slots); }
            catch (InvalidDataException) { checks++; return; }
            throw new InvalidOperationException("Accepted invalid expression");
        }

        private static void Vocabulary()
        {
            foreach (string command in new[] { "Pi", "xi", "Xi", "varphi", "varepsilon", "hbar", "Rightarrow",
                "cos", "arctan", "sinh", "exp", "ln", "notin", "rightarrow", "partial", "nabla", "ldots", "vee" })
            {
                Check(SingleCommand("\\" + command, "\u001f").Commands.Count == 1, "leaf");
                InvalidSlots("\\" + command, "\u0019t\u001b");
            }
            foreach (string command in new[] { "sqrt", "hat", "tilde", "vec", "dot", "ddot", "overline", "underline",
                "rbracelr", "sbracelr", "bracelr", "abs", "text", "boldsymbol" })
            {
                Check(SingleCommand("\\" + command, "\u0019k\u001b").Commands.Count == 1, "unary");
                InvalidSlots("\\" + command, "\u001f");
                InvalidSlots("\\" + command, "\u0019\u001b");
            }
            foreach (string command in new[] { "sumab", "prodab", "intab", "ointab" })
            {
                foreach (string args in new[] { "\u001d", "m\u001d", "\u001d7", "r=2\u001d9" })
                    Check(SingleCommand("\\" + command, "\u0019" + args + "\u001bk").Commands.Count == 1, "optional bounds");
                InvalidSlots("\\" + command, "\u0019\u001b");
            }
            foreach (string command in new[] { "frac", "limab", "binomab", "rootof", "superscript", "subscript" })
            {
                Check(SingleCommand("\\" + command, "\u0019q\u001d9\u001b").Commands.Count == 1, "required bounds");
                InvalidSlots("\\" + command, "\u0019q\u001d\u001b");
                InvalidSlots("\\" + command, "\u0019\u001d9\u001b");
            }
            Check(SingleCommand("\\mina", "\u0019\u001bj").Commands.Count == 1, "minimum");
            Check(SingleCommand("\\maxa", "\u0019\u001bk").Commands.Count == 1, "maximum");
            Check(SingleCommand("\\binomab", "\u0019r\u001ds\u001b").Reconstruction.Contains("скобки"), "binomial reconstructed");
            Check(SingleCommand("\\boldsymbol", "\u0019u\u001b").Reconstruction.Contains("жирное"), "bold reconstructed");
            Check(SingleCommand("\\cos", "\u001f(q)+7<j,8>m+g'(k)").Commands.Count == 1, "literal punctuation");
            InvalidSlots("\\text", "\u0019{q}\u001b");
            InvalidSlots("\\text", "\u0019\\input\u001b");
            InvalidSlots("\\limab", "\u0019a\u001db\u001dc\u001b");
            InvalidSlots("\\PI", "\u001f");
            InvalidSlots("\\left", "\u001f");
            InvalidSlots("\\cos", "\u001f<");
            InvalidSlots("\\cos", "\u001f|q");
            foreach (string text in new[] {
                @"\Gamma\Rightarrow\Pi", @"\frac{\partial h}{\partial w}", @"\lim_{k\to8}h", @"\cos\left(w\right)",
                @"\prod_{q=9}^{m}\left[v+q\right]", @"\int_{3}^{6}v\,dv", @"\oint_{P}y\,ds", @"\left\{t\right\}",
                @"\left|q+1\right|", @"\text{час}", @"\hat{b}", @"v'(n)", @"0<v", @"\ddot{q}", @"\overline{j}",
            }) Check(DocsVocabulary.SafeLatex("\\(" + text + "\\)"), "known expression");
            foreach (string text in new[] {
                @"\PI", @"\Input{a}", @"\GammaZ", @"\lim_{z}", @"\lim_{\to4}", @"\lim_{z\to}",
                @"\left(\right)", @"\frac{}{z}", @"\frac{v}{}", @"\vec{}", @"\sqrt{ }", @"z^{}", @"{}^{w}",
                @"\left[q\right)", @"\left.f\right|", @"\left\Vert q\right\Vert", @"\left(x", @"\right)",
                @"\{x\}", @"\binom{p}{q}", @"\mathrm{z}", @"\boldsymbol{q}", @"\text{\%}", @"\text{a\x}",
                @"\iint_{V}z", @"\color{blue}{b}", @"\overbrace{b}", @"\newcommand{\pi}{q}", @"\text{ }",
            }) Check(!DocsVocabulary.SafeLatex("\\(" + text + "\\)"), "unsupported expression");
        }
    }
}
