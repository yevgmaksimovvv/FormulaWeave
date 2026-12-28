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
            internal Action BeforeRead, BeforeWrite, AfterClear;
            public uint Sequence
            {
                get { Versions++; return ChangeOnRead ? sequence++ : sequence; }
                set { sequence = value; }
            }
            internal string Payload = Input, Value;
            internal int Reads, Writes, Versions, Attempts, Probes;
            internal bool Blocked, IgnoredWrite, Unconfirmed;
            internal DocsReadResult Kind = DocsReadResult.Payload;
            internal MemoryClipboard() { Sequence = 15; }
            public bool HasBrowserData() { Probes++; return Payload != null; }
            public DocsReadResult Read(uint expected, Func<bool> current, out string payload)
            {
                payload = null;
                if (BeforeRead != null) BeforeRead();
                if (expected == 0 || Sequence != expected || !current()) return DocsReadResult.Stale;
                if (Blocked || Payload == null) return DocsReadResult.Pass;
                Reads++;
                payload = Payload;
                return Kind;
            }
            public DocsWrite Write(uint sequence, DocsCopy copy, Action verifyTarget, Func<bool> current, out uint cleared)
            {
                cleared = 0;
                Attempts++;
                if (BeforeWrite != null) BeforeWrite();
                verifyTarget();
                if (Blocked || !current() || sequence != Sequence) return DocsWrite.Refused;
                if (Unconfirmed)
                {
                    Payload = Value = null;
                    Sequence++;
                    cleared = Sequence;
                    if (AfterClear != null) AfterClear();
                    return DocsWrite.Unconfirmed;
                }
                if (IgnoredWrite) return DocsWrite.Written;
                Writes++;
                Value = Encoding.Unicode.GetString(copy.UnicodeText, 0, copy.UnicodeText.Length - 2);
                Sequence++;
                return DocsWrite.Written;
            }
        }

        private static FakeWord Selected(string omml = null)
        {
            var app = new FakeWord();
            var doc = app.ActiveDocument;
            doc.Range(5, 5).InsertXML(EquationXml.Package(omml ?? Fraction("j")));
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

            internal ExchangeCase(bool selected, string omml = null)
            {
                App = selected ? Selected(omml) : new FakeWord();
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

        private static void AutomaticExchange()
        {
            Func<string, byte[]> asHtml = fragment => {
                const string pattern = "Version:1.0\r\nStartFragment:{0:D10}\r\nEndFragment:{1:D10}\r\n";
                const string before = "<html><body><!--StartFragment-->";
                int start = Encoding.UTF8.GetByteCount(String.Format(pattern, 0, 0) + before);
                int end = start + Encoding.UTF8.GetByteCount(fragment);
                return Encoding.UTF8.GetBytes(String.Format(pattern, start, end) + before + fragment +
                    "<!--EndFragment--></body></html>\0");
            };
            string markup = "<math display=\"inline\"><mi>α</mi></math>";
            string data;
            Check(DocsClipboard.ParseFormula(asHtml(markup), () => Encoding.Unicode.GetBytes("α\0"), out data)
                == DocsReadResult.Formula && data.Contains("α") && !data.Contains("body"),
                "only the UTF-8 fragment and Unicode text are passed");
            string payload = data;
            foreach (string mixed in new[] { "prefix " + markup, markup + "tail", markup + markup, "<img>", "plain" })
                Check(DocsClipboard.ParseFormula(asHtml(mixed), () => { throw new Exception(); }, out data)
                    == DocsReadResult.Pass, "mixed or ordinary HTML remains native");
            Check(DocsClipboard.ParseFormula(asHtml(markup), () => null, out data) == DocsReadResult.Refused,
                "missing Unicode representation");
            var native = new ExchangeCase(true);
            Check(!native.Exchange.Begin(false, true, () => true) && native.Clipboard.Reads == 0 &&
                native.Clipboard.Writes == 0 && !native.Exchange.Waiting, "Word keeps the native formats");
            Check(native.Exchange.Begin(true, true, () => true) && native.Clipboard.Reads == 0 &&
                native.App.ActiveDocument.Writes == 0, "rapid paste blocks the previous copy");
            native.Clipboard.Sequence++;
            native.Clipboard.Payload = null;
            Check(!native.Exchange.Begin(true, true, () => true), "native Word paste after clipboard update");
            var ordinary = new ExchangeCase(false);
            ordinary.App.ActiveDocument.Range(0, 4).Select();
            Check(!ordinary.Exchange.Begin(false, true, () => true) && !ordinary.Exchange.GuardingCopy &&
                !ordinary.Exchange.Begin(true, true, () => true) && ordinary.Clipboard.Reads == 0,
                "ordinary selection stays native");
            foreach (string mode in new[] { "accept", "focus", "clipboard", "cancel", "refused", "save-as", "save-in-record" })
            {
                var test = new ExchangeCase(false);
                bool foreground = true;
                test.Clipboard.Payload = payload;
                test.Clipboard.Kind = mode == "refused" ? DocsReadResult.Refused : DocsReadResult.Formula;
                Check(test.Exchange.Begin(true, true, () => foreground), "consume exactly one formula");
                if (mode == "refused")
                {
                    Check(!test.Exchange.Waiting && test.App.ActiveDocument.Writes == 0, "refusal never writes");
                    continue;
                }
                Check((string)test.Request["formula"] == payload && test.Request.Count == 4, "paired formats only");
                string response = test.Response(Fraction("r"));
                Check(!Json.Serialize(test.Request).Contains("same.docx"), "converter does not get the file name");
                if (mode == "save-as") test.App.ActiveDocument.FullName = @"C:\B\same.docx";
                if (mode == "save-in-record")
                    test.App.UndoRecord.OnStart = delegate { test.App.ActiveDocument.FullName = @"C:\B\same.docx"; };
                if (mode == "focus") foreground = false;
                if (mode == "clipboard") test.Clipboard.Sequence++;
                if (mode == "cancel") test.Exchange.CancelCommand();
                test.Exchange.Receive(response);
                test.Exchange.Receive(response);
                Check(test.App.ActiveDocument.Writes == (mode == "accept" ? 1 : 0) &&
                    test.App.ActiveDocument.Undos == 0 && test.Clipboard.Writes == 0,
                    "no stale or repeated write " + mode);
            }
            var ctrl = System.Windows.Forms.Keys.ControlKey;
            var v = System.Windows.Forms.Keys.V;
            Check(WordShortcut.Matches(true, k => k == ctrl || k == v) &&
                !WordShortcut.Matches(true, k => k == ctrl || k == v || k == System.Windows.Forms.Keys.ShiftKey) &&
                !WordShortcut.Matches(false, k => k == ctrl || k == v), "only plain Ctrl+C or Ctrl+V");
        }

        private static void DocsActions()
        {
            AutomaticExchange();
            ArgumentChecks();
            CheckReads();
            CheckScriptChanges();
            CheckFractionChanges();
            CheckStructureLimits();
            CheckMathAsterisks();
            CheckCommandFailures();
            CheckCopyBoundary();
            CheckUndoReentry();
            DocsWriteSafety();
            var addin = new AddIn();
            var ribbon = XElement.Parse(addin.GetCustomUI("Microsoft.Word.Document"));
            XNamespace ui = ribbon.Name.Namespace;
            Check(ribbon.Element(ui + "commands").Elements().Select(item => (string)item.Attribute("idMso"))
                .SequenceEqual(new[] { "Copy", "Paste" }), "only Copy/Paste");
            foreach (var callback in ribbon.DescendantsAndSelf().Attributes().Where(a =>
                new[] { "onAction", "onLoad", "getPressed", "getLabel", "getSupertip" }.Contains(a.Name.LocalName)))
                Check(typeof(IRibbonCommands).GetMethod(callback.Value) != null, "ribbon method");
            Check(addin.DocsStatus(null) == "Обмен выключен" && addin.DocsResult(null) == "" &&
                !addin.DocsDiagnostics(null).Contains("Готов к Ctrl"), "disabled status and diagnostics");
            Check((string)ribbon.Descendants(ui + "toggleButton").Single().Attribute("getSupertip") == "DocsDiagnostics" &&
                (string)ribbon.Descendants(ui + "labelControl").Single().Attribute("getLabel") == "DocsResult",
                "startup diagnostics separate from operation results");
            var earlyGuard = (EarlyCopy)typeof(AddIn).GetField("earlyCopy",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic).GetValue(addin);
            earlyGuard.Observe(() => true, () => 10);
            Check(addin.DocsResult(null).Contains("Скопируйте") && addin.DocsDiagnostics(null).Contains("заблокирован"),
                "interrupted copy remains visible after a service failure");
            Check(!earlyGuard.RejectPaste(null, () => 11) && addin.DocsResult(null) == "",
                "new clipboard releases the warning");
            bool cancel = true;
            addin.DocsCopy(null, ref cancel);
            Check(!cancel && !addin.DocsEnabled(null), "default Copy");
            cancel = true;
            addin.DocsPaste(null, ref cancel);
            Check(!cancel, "default Paste");
            addin.ToggleDocs(null, true);
            Check(!addin.DocsEnabled(null), "no Word attached");
            string type;
#if RELEASE_CANDIDATE
            using (var script = DocsWebView.Open("GET", DocsWebView.Script, out type))
                Check(DocsWebView.Available && script != null && !script.CanWrite && script.Length > 0 &&
                    type.StartsWith("text/javascript"), "release script unavailable");
#else
            Check(!DocsWebView.Available && DocsWebView.Open("GET", DocsWebView.Script, out type) == null, "no module in native build");
#endif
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
            Check(c.Exchange.Begin(false) && !c.Exchange.Waiting && c.Exchange.Advice != null &&
                (string)c.Request["kind"] == "hello", "stale capture must suppress native copy too");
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
                c.Exchange.Advice.Contains("Матрица") && c.Exchange.Advice.Contains("LaTeX") &&
                c.Exchange.Advice.Contains("без преобразования"), "matrix warning, original clipboard retained");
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
            Check(c.Exchange.Begin(true) && c.Clipboard.Reads == 0, "native copy must update clipboard before paste");
            c.Clipboard.Sequence++;
            Check(!c.Exchange.Begin(true), "new native clipboard after failed channel");
            c = new ExchangeCase(true);
            doc = c.App.ActiveDocument;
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

        private static void CheckReads()
        {
            foreach (bool paste in new[] { false, true })
            {
                var test = new ExchangeCase(true);
                var doc = test.App.ActiveDocument;
                doc.OnReadXml = delegate { doc.OnReadXml = null; doc.Range(1, 1).Select(); };
                Check(test.Exchange.Begin(paste) && !test.Exchange.Waiting && test.Exchange.Advice != null &&
                    (string)test.Request["kind"] == "hello" && test.Clipboard.Writes == 0 && doc.Writes == 0,
                    "selection changed before the first dispatch");
            }
            foreach (bool paste in new[] { false, true })
            foreach (Action<ExchangeCase> change in new Action<ExchangeCase>[] {
                f => f.App.ActiveDocument.Range(2, 2).Select(),
                f => f.App.ActiveDocument = new FakeDocument(),
                f => f.App.ActiveWindow = new FakeWindow(f.App.ActiveDocument),
                f => f.App.ActiveDocument.TrackRevisions = true,
                f => f.App.ActiveDocument.ProtectionType = 1,
                f => f.App.ActiveDocument.ReadOnly = true,
                f => f.App.ActiveWindow.Selection.Type = 3,
                f => f.App.ActiveWindow.Selection.StoryType = 2,
                f => f.App.Documents.Count = 0,
                f => f.App.ActiveDocument.Special.Count = 1,
                f => f.App.ActiveDocument.Saved = true,
                f => f.App.ActiveDocument.Font.Italic = -1,
                f => f.App.ActiveDocument.Text = "Lead" + f.App.ActiveDocument.Text.Substring(4)
            })
            {
                var test = new ExchangeCase(true);
                var doc = test.App.ActiveDocument;
                Check(test.Exchange.Begin(paste), "valid request before reread");
                int calls = 0;
                doc.OnReadXml = delegate { doc.OnReadXml = null; calls++; change(test); };
                test.Exchange.Receive(test.Response(paste ? Fraction("w") : Latex));
                Check(calls == 1 && test.Clipboard.Writes == 0 && doc.Writes == 0 && doc.Undos == 0 &&
                    test.App.ActiveDocument.Writes == 0 && test.App.UndoRecord.Starts == 0 &&
                    test.Exchange.Advice != null, "selection changed inside WordOpenXML");
            }
        }

        private static void CheckScriptChanges()
        {
            foreach (bool nested in new[] { false, true })
            {
                string power = "<m:sSup><m:e>" + Run("q") + "</m:e><m:sup>" + Run("7") + "</m:sup></m:sSup>";
                string body = nested ? "<m:f><m:num>" + power + "</m:num><m:den>" + Run("p") + "</m:den></m:f>" : power;
                string changed = Wrap(body.Replace("m:sSup", "m:sSub").Replace("m:sup", "m:sub"));
                var test = new ExchangeCase(true, Wrap(body));
                var doc = test.App.ActiveDocument;
                string original = doc.Text;
                string replacement = EquationXml.Package(changed);
                Check(test.Exchange.Begin(true), "valid selected superscript");
                test.App.UndoRecord.OnStart = delegate { doc.Record(); doc.Package = replacement; };
                test.Exchange.Receive(test.Response(Fraction("z")));
                Check(doc.Text == original && doc.Package == replacement && doc.Writes == 0 && doc.Undos == 0 &&
                    doc.HistoryDepth == 2 && test.App.UndoRecord.Ends == 1 && test.Exchange.Advice != null,
                    "same plain text, changed script inside custom undo");
                Check(doc.Undo(1) && doc.Package == EquationXml.Package(Wrap(body)), "foreign script edit remains undoable");
            }
        }

        private static void CheckFractionChanges()
        {
            foreach (bool nested in new[] { false, true })
            foreach (int interrupt in new[] { 0, 3 })
            foreach (string type in new[] { "noBar", "skw", "lin" })
            {
                string ratio = "<m:f><m:fPr><m:type m:val=\"bar\"/></m:fPr><m:num>" + Run("q") +
                    "</m:num><m:den>" + Run("7") + "</m:den></m:f>";
                string body = nested ? "<m:f><m:num>" + ratio + "</m:num><m:den>" + Run("p") + "</m:den></m:f>" : ratio;
                var test = new ExchangeCase(true, Wrap(body));
                var doc = test.App.ActiveDocument;
                string original = doc.Package;
                string changed = EquationXml.Package(Wrap(body.Replace("\"bar\"", "\"" + type + "\"")));
                Check(test.Exchange.Begin(true), "selected fraction");
                int reads = 0;
                Action alter = delegate { doc.Record(); doc.Package = changed; };
                if (interrupt == 0) test.App.UndoRecord.OnStart = alter;
                else test.App.UndoRecord.OnNameRead = delegate {
                    if (++reads == interrupt) alter();
                };
                test.Exchange.Receive(test.Response(Fraction("z")));
                Check(doc.Package == changed && doc.Writes == 0 && doc.Undos == 0 && doc.HistoryDepth == 2 &&
                    test.App.UndoRecord.Ends == 1 && test.Exchange.Advice != null, "fraction type changed before insertion");
                Check(doc.Undo(1) && doc.Package == original, "preserve foreign fraction edit");
            }
        }

        private static void CheckStructureLimits()
        {
            var doc = new FakeDocument { Text = new string('w', 48) };
            var root = new FakeNode { Range = doc.Range(0, 40), Functions = new FakeFunctions() };
            var leaf = new FakeNode { Range = root.Range };
            root.Functions.Items.Add(leaf);
            foreach (int type in new[] { 20, 21, 22 })
            {
                leaf.Type = type;
                Check(EquationStructure.Read(root, 0, 40).Length > 0, "do not request text arguments");
            }
            leaf.Type = 7;
            leaf.Fields.Items.Add(root);
            Reject(() => EquationStructure.Read(root, 0, 40), "recursive native argument");
            var field = new FakeNode { Range = doc.Range(1, 41), Functions = new FakeFunctions() };
            leaf.Fields.Items[0] = field;
            Reject(() => EquationStructure.Read(root, 0, 40), "native argument outside function");
            field.Range = doc.Range(1, 32);
            string first = EquationStructure.Read(root, 0, 40);
            field.Range = doc.Range(2, 33);
            Check(first != EquationStructure.Read(root, 0, 40), "argument position contributes to shape");
            field.Range = doc.Range(1, 40);
            for (int i = 2; i < 32; i++)
            {
                var function = new FakeNode { Type = 7, Range = field.Range };
                field.Functions.Items.Add(function);
                field = new FakeNode { Range = doc.Range(i, 40), Functions = new FakeFunctions() };
                function.Fields.Items.Add(field);
            }
            Reject(() => EquationStructure.Read(root, 0, 40), "native depth budget");
            root.Functions.Items.Clear();
            leaf.Type = 20;
            for (int i = 0; i < 1025; i++) root.Functions.Items.Add(leaf);
            Reject(() => EquationStructure.Read(root, 0, 40), "native item budget");

            var reentry = new ExchangeCase(true);
            var active = reentry.App.ActiveDocument;
            active.NativeFunctions = delegate
            {
                if (active.StructureReads == 2) active.Range(0, 1).Select();
                return FakeFunctions.From(active, XElement.Parse(Fraction("j")), active.EquationStart, active.EquationEnd);
            };
            Check(reentry.Exchange.Begin(true), "valid formula before native reentry");
            reentry.Exchange.Receive(reentry.Response(Fraction("r")));
            Check(active.StructureReads == 2 && active.Writes == 0 && active.Undos == 0,
                "selection changed while reading native functions");

            foreach (int loss in new[] { 1, 2, 3 })
            {
                bool nested = loss == 1;
                var test = new ExchangeCase(true);
                var recordDoc = test.App.ActiveDocument;
                var group = test.App.UndoRecord;
                int reads = 0;
                group.OnNameRead = delegate {
                    if (++reads == 2 && nested) group.CustomRecordLevel = 2;
                };
                recordDoc.NativeFunctions = delegate {
                    if (recordDoc.StructureReads == loss && !nested) group.CustomRecordName = "Other";
                    return FakeFunctions.From(recordDoc, XElement.Parse(Fraction("j")), recordDoc.EquationStart, recordDoc.EquationEnd);
                };
                Check(test.Exchange.Begin(true), "valid formula before record loss");
                test.Exchange.Receive(test.Response(Fraction("r")));
                Check(reads >= 2 && recordDoc.StructureReads == loss &&
                    recordDoc.Writes == 0 && recordDoc.Undos == 0 && group.Ends == 0,
                    "nested or replaced record must not be written or closed");
            }

            var copy = new ExchangeCase(true);
            Check(copy.Exchange.Begin(false), "copy before structure check");
            copy.Exchange.Receive(copy.Response(Latex));
            Check(copy.Clipboard.Writes == 1 && copy.App.ActiveDocument.StructureReads == 0,
                "copy does not enumerate native functions");
            foreach (bool selected in new[] { false, true })
            {
                var test = new ExchangeCase(selected);
                Check(test.Exchange.Begin(true), "valid paste before structure check");
                test.Exchange.Receive(test.Response(Fraction("p")));
                Check(test.App.ActiveDocument.Writes == 1 &&
                    test.App.ActiveDocument.StructureReads == (selected ? 3 : 0),
                    "read structure before the record and on both sides of the ownership check for equation replacement only");
            }
        }

        private static void CheckMathAsterisks()
        {
            string normal = "<m:r><m:rPr><m:nor/></m:rPr><m:t>∗</m:t></m:r>";
            string literal = "<m:r><m:rPr><m:lit/></m:rPr><m:t>∗</m:t></m:r>";
            string combined = Wrap(Run("a∗b") + normal + literal + Run("⋆"));
            string mathOnly = Wrap(Run("a*b") + normal + literal + Run("⋆"));
            Check(EquationXml.ContentKey(combined, true) == EquationXml.ContentKey(mathOnly),
                "normalize the math run only");
            Check(EquationXml.ContentKey(combined, true) != EquationXml.ContentKey(combined.Replace('∗', '*')),
                "literal and normal text cannot be normalized");
            Check(EquationXml.ContentKey(combined, true) != EquationXml.ContentKey(mathOnly.Replace("⋆", "*")),
                "preserve a different operator");
            foreach (string source in new[] { Wrap(Run("q∗r")), Wrap(Run("q") + Run("∗") + Run("r")) })
            {
                var test = new ExchangeCase(false);
                test.App.ActiveDocument.Failure = "normalize-asterisk";
                Check(test.Exchange.Begin(true), "paste before asterisk normalization");
                test.Exchange.Receive(test.Response(source));
                var doc = test.App.ActiveDocument;
                Check(doc.Text.Contains("q*r") && doc.Undos == 0 && test.Exchange.Advice != null &&
                    test.Exchange.Advice.Contains("∗"), "confirmed math asterisk normalization is reported");
                Check(doc.Undo(1) && doc.Text == "Head | Tail\r", "normalized asterisk undo");
            }
            foreach (string source in new[] {
                Wrap("<m:r><m:rPr><m:nor/></m:rPr><m:t>∗</m:t></m:r>"), Wrap(Run("q⋆r")), Wrap(Run("q*r"))
            })
            {
                var test = new ExchangeCase(false);
                test.App.ActiveDocument.Failure = "force-asterisk";
                Check(test.Exchange.Begin(true), "paste before asterisk mismatch");
                test.Exchange.Receive(test.Response(source));
                var doc = test.App.ActiveDocument;
                Check(doc.Undos == 0 && doc.HistoryDepth == 1 && test.Exchange.Advice == WordRecord.Unknown &&
                    EquationXml.ContentKey(EquationXml.Extract(doc.Package)) != EquationXml.ContentKey(source),
                    "literal, reverse or star replacement mismatch remains visible");
                Check(doc.Undo(1) && doc.Text == "Head | Tail\r" && doc.Package == null,
                    "user can undo unconfirmed asterisk change");
            }
        }

        private static void CheckCommandFailures()
        {
            foreach (bool equation in new[] { true, false })
            foreach (bool transport in new[] { true, false })
            {
                var test = new ExchangeCase(equation);
                var doc = test.App.ActiveDocument;
                string original = doc.Package;
                test.FailSend = transport;
                test.Clipboard.ChangeOnRead = !transport;
                Check(test.Exchange.Begin(true), "recognized paste cannot become a native Word paste");
                Check(!test.Exchange.Waiting && test.Exchange.Status == DocsExchange.NotPasted &&
                    !String.IsNullOrEmpty(test.Exchange.Advice), "refusal explains why paste stopped");
                Check(doc.Package == original && doc.Writes == 0 && doc.Undos == 0 && test.App.UndoRecord.Starts == 0,
                    "failed dispatch or clipboard race preserves Word selection");
            }
        }

        private static void CheckCopyBoundary()
        {
            foreach (string previous in new[] { Input, null, WordText })
            {
                var test = new ExchangeCase(true);
                test.Clipboard.Payload = previous;
                Check(test.Exchange.Begin(false), "new copy");
                string reply = test.Response(Latex);
                Check(test.Exchange.Begin(true) && test.Clipboard.Reads == 0 && test.Exchange.Waiting &&
                    test.Exchange.Advice != null, "paste waits without reading or superseding pending copy");
                test.Exchange.Receive(reply);
                Check(test.Clipboard.Writes == 1 && test.Clipboard.Value == Latex &&
                    test.App.ActiveDocument.Writes == 0 && test.Exchange.Advice == null, "copy completes once after early paste");
                test.Clipboard.Payload = null;
                Check(!test.Exchange.Begin(true), "normal paste after successful copy");

                test = new ExchangeCase(true);
                test.Clipboard.Payload = previous;
                Check(test.Exchange.Begin(false), "copy before refusal");
                test.Exchange.Receive(test.Response("matrix", "decline"));
                Check(test.Exchange.Begin(true) && test.Clipboard.Reads == 0 &&
                    !test.Exchange.Waiting && test.Exchange.Advice != null, "old clipboard still guarded after refusal");
                // Один только Ctrl+C не доказывает, что Word смог обновить буфер.
                test.App.ActiveDocument.Range(1, 3).Select();
                Check(!test.Exchange.Begin(false) && test.Exchange.GuardingCopy, "ordinary retry allowed, still guarded");
                Check(test.Exchange.Begin(true) && test.Clipboard.Reads == 0 && !test.Exchange.Waiting &&
                    test.Exchange.Advice != null, "unsuccessful ordinary copy cannot re-enable stale paste");
                test.Clipboard.Sequence++;
                test.Clipboard.Payload = null;
                Check(!test.Exchange.Begin(true) && test.Exchange.Advice == null, "new external text passes");
            }

            var stopped = new ExchangeCase(true);
            Check(stopped.Exchange.Begin(false), "pending before explicit mode off");
            string late = stopped.Response(Latex);
            stopped.Exchange.Stop();
            Check(!stopped.Exchange.GuardingCopy && !stopped.Exchange.Begin(true) && !stopped.Exchange.Begin(false) &&
                stopped.Clipboard.Reads == 0, "immediate default after explicit mode off");
            stopped.Exchange.Receive(late);
            Check(stopped.Clipboard.Writes == 0, "reply after explicit mode off ignored");

            var blocked = new ExchangeCase(true);
            Check(blocked.Exchange.Begin(false), "pending before failed clipboard write");
            blocked.Clipboard.Blocked = true;
            blocked.Exchange.Receive(blocked.Response(Latex));
            Check(blocked.Exchange.Begin(true) && blocked.Clipboard.Reads == 0, "failed write cannot expose prior text");
            blocked.Clipboard.Blocked = false;
            blocked.App.ActiveDocument.Range(1, 3).Select();
            Check(!blocked.Exchange.Begin(false) && blocked.Exchange.GuardingCopy, "ordinary copy remains available");
            blocked.Clipboard.Payload = null;
            uint previousVersion = blocked.Clipboard.Sequence;
            blocked.Clipboard.Sequence = 0;
            Check(blocked.Exchange.Begin(true) && blocked.Exchange.GuardingCopy, "unknown version does not release guard");
            blocked.Clipboard.Sequence = previousVersion;
            Check(blocked.Exchange.Begin(true) && blocked.Clipboard.Reads == 0, "busy clipboard still holds old data");
            blocked.Clipboard.Sequence++;
            Check(!blocked.Exchange.Begin(true), "ordinary paste after ordinary copy");

            var unchanged = new ExchangeCase(true);
            unchanged.Clipboard.IgnoredWrite = true;
            Check(unchanged.Exchange.Begin(false), "pending before unconfirmed write");
            unchanged.Exchange.Receive(unchanged.Response(Latex));
            Check(unchanged.Exchange.GuardingCopy && unchanged.Exchange.Advice != null &&
                unchanged.Exchange.Begin(true) && unchanged.Clipboard.Reads == 0,
                "write result without new version does not prove a new copy");
            unchanged.Exchange.Stop();
            Check(!unchanged.Exchange.GuardingCopy && !unchanged.Exchange.Begin(true),
                "explicit off releases guard even without a new clipboard version");

            var superseded = new ExchangeCase(true);
            Check(superseded.Exchange.Begin(false), "pending copy before an ordinary retry");
            string obsolete = superseded.Response(Latex);
            superseded.App.ActiveDocument.Range(1, 3).Select();
            Check(!superseded.Exchange.Begin(false), "ordinary retry while pending");
            superseded.Exchange.Receive(obsolete);
            Check(superseded.Exchange.Begin(true) && superseded.Clipboard.Reads == 0 &&
                superseded.Clipboard.Writes == 0, "failed retry keeps prior data guarded and previous response cancelled");

            var timeout = new ExchangeCase(true);
            Check(timeout.Exchange.Begin(false), "pending before channel failure");
            timeout.Exchange.Disconnect("Нет связи.");
            Check(!timeout.Exchange.Ready && timeout.Exchange.Begin(true) && timeout.Clipboard.Reads == 0 &&
                timeout.Exchange.Advice != null, "timeout protects original clipboard");
            Check(!timeout.Exchange.Begin(false) && timeout.Exchange.Begin(true) && timeout.Clipboard.Reads == 0,
                "timeout and unsuccessful ordinary copy protect old data");
            timeout.Clipboard.Sequence++;
            Check(!timeout.Exchange.Begin(true) && !timeout.Exchange.GuardingCopy, "new ordinary copy after timeout");

            var external = new ExchangeCase(true);
            Check(external.Exchange.Begin(false), "pending before external copy");
            string oldReply = external.Response(Latex);
            external.Clipboard.Sequence++;
            Check(external.Exchange.Begin(true) && external.Clipboard.Reads == 1 && external.Exchange.Waiting,
                "new external equation must be available");
            external.Exchange.Receive(oldReply);
            Check(external.Clipboard.Writes == 0 && external.Exchange.Waiting, "previous copy does not shadow a new paste");
            external.Exchange.Receive(external.Response(Fraction("r")));
            Check(external.App.ActiveDocument.Writes == 1, "new external equation accepted");

            var retry = new ExchangeCase(true);
            Check(retry.Exchange.Begin(false), "copy before retry");
            retry.Exchange.Receive(retry.Response("style", "decline"));
            Check(retry.Exchange.Begin(false), "second valid copy supersedes failure");
            retry.Exchange.Receive(retry.Response(Latex));
            Check(!retry.Exchange.GuardingCopy && retry.Clipboard.Writes == 1 && retry.Exchange.Advice == null, "retry success");
        }

        private static void CheckUndoReentry()
        {
            foreach (bool selected in new[] { true, false })
            foreach (Action<ExchangeCase> change in new Action<ExchangeCase>[] {
                f => f.App.ActiveDocument.Range(1, 1).Select(),
                f => f.App.ActiveDocument = new FakeDocument(),
                f => f.App.ActiveWindow = new FakeWindow(f.App.ActiveDocument),
                f => f.App.ActiveDocument.Text = "Lead" + f.App.ActiveDocument.Text.Substring(4),
                f => f.App.ActiveDocument.Text += "a",
                f => f.App.ActiveDocument.ReadOnly = true,
                f => f.App.ActiveDocument.ProtectionType = 1,
                f => f.App.ActiveDocument.TrackRevisions = true,
                f => f.App.ActiveDocument.Font.Bold = -1,
                f => f.App.ActiveWindow.Selection.StoryType = 2,
                f => f.App.ActiveWindow.Selection.Type = 3,
                f => f.App.ActiveDocument.Special.Count = 1,
                f => f.App.ActiveDocument.Saved = true,
                f => f.Exchange.Begin(false),
                f => f.Exchange.Stop()
            })
            {
                var test = new ExchangeCase(selected);
                var doc = test.App.ActiveDocument;
                uint version = test.Clipboard.Sequence;
                Check(test.Exchange.Begin(true), "paste before reentry");
                test.App.UndoRecord.OnStart = delegate { change(test); };
                test.Exchange.Receive(test.Response(Fraction("w")));
                Check(test.Clipboard.Sequence == version && test.App.UndoRecord.Starts == 1 &&
                    test.App.UndoRecord.Ends == 1, "reentry while clipboard unchanged");
                Check(doc.Writes == 0 && test.App.ActiveDocument.Writes == 0 && doc.Undos == 0 &&
                    test.App.ActiveDocument.Undos == 0, "no write or undo after reentry");
            }

            var normal = new ExchangeCase(true);
            int xmlReads = 0;
            normal.App.ActiveDocument.OnReadXml = delegate
            {
                if (normal.App.UndoRecord.IsRecordingCustomRecord && normal.App.ActiveDocument.Writes == 0)
                {
                    xmlReads++;
                    normal.App.UndoRecord.IsRecordingCustomRecord = false;
                }
            };
            Check(normal.Exchange.Begin(true), "normal paste");
            normal.Exchange.Receive(normal.Response(Fraction("z")));
            Check(xmlReads == 0 && normal.App.ActiveDocument.Writes == 1 && normal.App.UndoRecord.Ends == 1,
                "avoid WordOpenXML after starting custom undo but before writing");

            var reset = new ExchangeCase(true);
            reset.App.UndoRecord.OnStart = delegate { reset.App.UndoRecord.IsRecordingCustomRecord = false; };
            Check(reset.Exchange.Begin(true), "paste before lost undo record");
            reset.Exchange.Receive(reset.Response(Fraction("z")));
            Check(reset.App.ActiveDocument.Writes == 0 && reset.App.ActiveDocument.Undos == 0 &&
                reset.App.UndoRecord.Ends == 0, "lost undo record cannot commit or undo");

            var other = new ExchangeCase(true);
            other.App.UndoRecord.OnStart = delegate { other.App.UndoRecord.CustomRecordName = "Other"; };
            Check(other.Exchange.Begin(true), "paste before a competing record");
            other.Exchange.Receive(other.Response(Fraction("p")));
            Check(other.App.ActiveDocument.Writes == 0 && other.App.ActiveDocument.Undos == 0 &&
                other.App.UndoRecord.Ends == 0 && other.App.UndoRecord.IsRecordingCustomRecord,
                "leave a different active undo record alone");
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
                bool unchanged = failure == "silent-noop" || failure == "before";
                string final = unchanged ? original : EquationXml.Package(colored);
                if (failure == "wrong-color") final = final.Replace("245BBC", "FF0000");
                Check(flow.Exchange.Advice == (unchanged ? WordRecord.Unchanged : WordRecord.Unknown) &&
                    doc.Package == final && doc.HistoryDepth == (unchanged ? 1 : 2),
                    "Docs paste reports exact effect and preserves history");
                Check(doc.Undos == 0, "Docs paste never issues an automatic undo");
                if (!unchanged)
                    Check(doc.Undo(1) && doc.Package == original && doc.Redo(1) && doc.Package == final &&
                        doc.Undo(1) && doc.Package == original, "manual Docs undo and redo reproduce the exact style");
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
            Check(exchange.Advice == null, "simple fraction copied without a warning");
            Check(exchange.Begin(true), "paste accepted");
            exchange.Receive(Console.ReadLine());
            Check(app.ActiveDocument.Writes == 1 && app.ActiveDocument.Text == "Head [b4]| Tail\r", "native fraction");
            Check(exchange.Advice == null, "simple fraction pasted without a warning");
            var xml = XElement.Parse(EquationXml.Extract(app.ActiveDocument.Package));
            Check(xml.Element(EquationXml.M + "f") != null && app.UndoRecord.Ends == 1, "formula shape and undo");

            clipboard.Payload = Asterisk;
            clipboard.Sequence++;
            app.ActiveDocument.Failure = "normalize-asterisk";
            Check(exchange.Begin(true), "math asterisk paste");
            exchange.Receive(Console.ReadLine());
            Check(app.ActiveDocument.Text.Contains("u*v") && app.ActiveDocument.Undos == 0 &&
                exchange.Advice != null && exchange.Advice.Contains("∗"), "report normalized Docs asterisk");
            WireArguments(app, clipboard, exchange);
        }

        private const string Input = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001a\\u0019b\\u001d4\\u001b\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,{\""eqfs_c\"":\""\\\\frac\""}]}]}}""}";
        private const string Plain = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001ae+7\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[]}]}}""}";
        private const string WordText = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""word\""}}""}";
        private const string Asterisk = @"{""data"":""{\""resolved\"":{\""dsl_spacers\"":\""\\u001au\\u001fv\\u001e\"",\""dsl_styleslices\"":[{\""stsl_type\"":\""equation_function\"",\""stsl_styles\"":[null,null,{\""eqfs_c\"":\""\\\\ast\""}]}]}}""}";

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
            foreach (string ambiguous in new[] {
                Input.Replace(@"{""data""", @"{""data"":""{}"",""data"""),
                Input.Replace(@"{\""resolved\""" , @"{\""resolved\"":{},\""resolved\"""),
                Input.Replace(@"\""dsl_spacers\"":", @"\""dsl_spacers\"":\""ordinary\"",\""dsl_spacers\"":")
            })
            {
                bool refused = false;
                try { DocsSlice.Read(ambiguous, out structured); }
                catch (InvalidDataException) { refused = true; }
                Check(refused && !structured, "ambiguous bounds cannot identify a single formula");
                var test = new ExchangeCase(true);
                test.Clipboard.Payload = ambiguous;
                Check(!test.Exchange.Begin(true) && !test.Exchange.Waiting && test.Exchange.Advice == null,
                    "ambiguous selection is not claimed");
            }
            foreach (string duplicate in new[] {
                Input.Replace(@"\""eqfs_c\"":", @"\""eqfs_c\"":null,\""eqfs_c\"":"),
                Input.Replace(@"\""stsl_type\"":", @"\""stsl_type\"":\""other\"",\""stsl_type\"":"),
                Input.Replace(@"\""stsl_styles\"":", @"\""stsl_styles\"":[],\""stsl_styles\"":"),
                Input.Replace(@"\""dsl_styleslices\"":", @"\""dsl_styleslices\"":[],\""dsl_styleslices\"":"),
                Input.Replace(@"\""eqfs_c\"":", @"\""eqfs_\\u0063\"":null,\""eqfs_c\"":"),
                Input.Replace(@"\""stsl_type\"":", @"\""stsl_type\"":null,\""stsl_\\u0074ype\"":")
            })
            {
                bool refused = false;
                try { DocsSlice.Read(duplicate, out structured); }
                catch (InvalidDataException) { refused = true; }
                Check(refused && structured, "duplicate style must retain single equation boundaries");
                var test = new ExchangeCase(true);
                var original = test.App.ActiveDocument.Package;
                test.Clipboard.Payload = duplicate;
                Check(test.Exchange.Begin(true) && !test.Exchange.Waiting &&
                    test.Exchange.Status == DocsExchange.NotPasted && !String.IsNullOrEmpty(test.Exchange.Advice) &&
                    test.App.ActiveDocument.Writes == 0 && test.App.ActiveDocument.Package == original &&
                    test.App.UndoRecord.Starts == 0, "duplicate style cannot be pasted as flattened text");
                foreach (string other in new[] {
                    duplicate.Replace(@"\\u001a", @"text\\u001a"),
                    duplicate.Replace(@"\\u001e", @"\\u001e\\u001az\\u001e"),
                    duplicate.Replace(@"\\u001a\\u0019b\\u001d4\\u001b\\u001e", "ordinary")
                })
                {
                    test.Clipboard.Payload = other;
                    Check(!test.Exchange.Begin(true) && !test.Exchange.Waiting && test.Exchange.Advice == null,
                        "ordinary or mixed selection with duplicate styles still belongs to Word");
                }
            }
            foreach (string duplicate in new[] {
                Input.Replace(@"{""data""", @"{""meta"":1,""meta"":2,""data"""),
                Input.Replace(@"{""data""", @"{""meta"":1,""m\u0065ta"":2,""data"""),
                Input.Replace(@"{""data""", @"{""extra"":[{""id"":0,""id"":1}],""data"""),
                Input.Replace(@"{\""resolved\""" , @"{\""meta\"":1,\""meta\"":2,\""resolved\""")
            })
            {
                bool rejected = false;
                try { DocsSlice.Read(duplicate, out structured); }
                catch (InvalidDataException) { rejected = true; }
                Check(rejected && structured, "duplicate metadata on an otherwise valid equation");
                var test = new ExchangeCase(true);
                test.Clipboard.Payload = duplicate;
                Check(test.Exchange.Begin(true) && !test.Exchange.Waiting && test.Exchange.Advice != null &&
                    test.App.ActiveDocument.Writes == 0, "ambiguous object cannot fall through as plain text");
            }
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
            Check(SingleCommand("\\text", "\u0019км/ч\u001b").Commands.Count == 1, "unit text with slash");
            Check(SingleCommand("\\frac", "\u00194.75\u001dk/w\u001b").Commands.Count == 1, "decimal and literal slash");
            Check(DocsSlice.Validate("\u001ak:3=v:8+4.75q/r+8*z\u001e", new Dictionary<int, string>()).Commands.Count == 0,
                "decimal, proportions, slash and star are literal");
            bool damagedBase = false;
            try { DocsSlice.Validate("\u001a(k-3\u0019)\u001d7\u001b\u001e",
                new Dictionary<int, string> { { 5, "\\superscript" } }); }
            catch (InvalidDataException) { damagedBase = true; }
            Check(damagedBase, "superscript on a closing parenthesis");
            Check(DocsSlice.Validate("\u001a\u0019\u0019k-3\u001b\u001d7\u001b\u001e",
                new Dictionary<int, string> { { 1, "\\superscript" }, { 2, "\\rbracelr" } }).Commands.Count == 2,
                "whole fused parenthesized base");
            foreach (string invalid in new[] { "n//t", "http://example", "m*", "1.3.8", "q.r" })
                InvalidSlots("\\sqrt", "\u0019" + invalid + "\u001b");
            InvalidSlots("\\text", "\u0019m//s\u001b");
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
                @"\left(k-3\right)^{7}", @"k:3=v:8", @"4.75q/r+8*z", @"\text{км/ч}",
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
