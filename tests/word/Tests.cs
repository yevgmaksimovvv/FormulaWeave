using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Xml.Linq;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    internal static partial class Tests
    {
        private static int checks;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        private static void Check(bool success, string title)
        {
            if (!success) throw new InvalidOperationException(title);
            checks++;
        }

        private static void Reject(Action run, string title)
        {
            try { run(); }
            catch (UserError) { checks++; return; }
            throw new InvalidOperationException("Accepted " + title);
        }

        private static string Wrap(string body)
        {
            return "<m:oMath xmlns:m=\"" + EquationXml.M + "\" xmlns:w=\"" + EquationXml.W + "\">" + body + "</m:oMath>";
        }
        private static string Run(string text) { return "<m:r><m:t>" + text + "</m:t></m:r>"; }
        private static string Fraction(string letter)
        {
            return Wrap("<m:f><m:num><m:rad><m:radPr><m:degHide m:val=\"1\"/></m:radPr><m:deg/>" +
                "<m:e>" + Run(letter + "+1") + "</m:e></m:rad></m:num><m:den>" + Run("y−2") + "</m:den></m:f>");
        }

        private static void Xml()
        {
            XNamespace p = EquationXml.P, w = EquationXml.W, m = EquationXml.M;
            string source = Fraction("x");
            string package = EquationXml.Package(source);
            var xml = XElement.Parse(package);
            Check(xml.Name == p + "package" && xml.Elements(p + "part").Count() == 2, "Flat OPC parts");
            var rel = xml.Elements(p + "part").First().Element(p + "xmlData").Elements().Single().Elements().Single();
            Check((string)rel.Attribute("Target") == "word/document.xml" && rel.Attribute("TargetMode") == null, "internal relation");
            var formula = xml.Elements(p + "part").Last().Element(p + "xmlData").Element(w + "document")
                .Element(w + "body").Element(w + "p").Elements().Single();
            Check(formula.Name == m + "oMath" && formula.Descendants(m + "rad").Count() == 1, "nested fraction");
            Check(!EquationXml.Extract(package).Contains("word/document.xml"), "no package leakage");
            Check(EquationXml.Package(source.Replace("<m:deg/>", "")).Contains("degHide"), "Docs hidden degree");
            Check(EquationXml.Package(Wrap("<m:r><m:rPr><m:nor/></m:rPr><w:rPr><w:b/><w:i/><w:color w:val=\"12AA34\"/>" +
                "</w:rPr><m:t xml:space=\"preserve\"> 𝑥 </m:t></m:r>")).Contains("12AA34"), "color, bold, spaces");
            string pre = Wrap("<m:sPre><m:sub/><m:sup/><m:e>" + Run("z") + "</m:e></m:sPre>");
            Reject(() => EquationXml.Package(pre), "both prescripts blank");
            const string invisible = "<m:d><m:dPr><m:begChr m:val=\"\"/><m:endChr m:val=\"\"/></m:dPr><m:e/></m:d>";
            string empty = invisible.Replace("<m:e/>", "<m:e>" + invisible + "</m:e>");
            Reject(() => EquationXml.Package(pre.Replace("<m:sub/>", "<m:sub>" + empty + "</m:sub>")),
                "empty group as prescript");
            string operand = Operator("∑", Run("1"), Run("n"), "");
            Reject(() => EquationXml.Package(Wrap(operand + empty)), "empty adjacent group after sum");
            Reject(() => EquationXml.Package(Wrap(Operator("∑", Run("1"), Run("n"), empty))), "empty sum body");
            string den = Wrap("<m:f><m:num>" + Run("1") + "</m:num><m:den>@</m:den></m:f>");
            foreach (string value in new[] { invisible, empty, Run("\u202A"), Run("\u2066\u2069"), Run("\u00AD") })
                Reject(() => EquationXml.Package(den.Replace("@", value)), "blank denominator");
            foreach (string value in new[] { Run("\u2066x\u2069"), invisible.Replace("<m:e/>", "<m:e>" + Run("x") + "</m:e>"),
                invisible.Replace("m:begChr m:val=\"\"", "m:begChr m:val=\"(\""),
                "<m:phant><m:phantPr><m:show m:val=\"0\"/></m:phantPr><m:e>" + Run("x") + "</m:e></m:phant>" })
                Check(EquationXml.Package(den.Replace("@", value)).Contains("m:den"), "intentional denominator");
            foreach (string index in new[] { "sub", "sup" })
            {
                string one = pre.Replace("<m:" + index + "/>", "<m:" + index + ">" + Run("1") + "</m:" + index + ">");
                Check(EquationXml.Package(one).Contains("sPre"), "prescript " + index);
                Reject(() => EquationXml.Package(one.Replace(Run("1"), Run("\u200B"))), "invisible prescript");
            }
            foreach (string sum in new[] { Operator("∑", Run("1"), Run("n"), ""), Operator("∑", Run("1"), "", "") })
            {
                Reject(() => EquationXml.Package(Wrap(Run("x") + sum)), "missing operand");
                Reject(() => EquationXml.Package(Wrap(sum + Run("\u2060"))), "invisible operand");
                Check(EquationXml.Package(Wrap(sum + Run(" ") + Run("x"))).Contains("nary"), "adjacent Docs operand");
            }
            Check(EquationXml.Package(Wrap("<m:m><m:mr><m:e>" + Run("a") + "</m:e><m:e/></m:mr></m:m>"))
                .Contains("m:mr"), "matrix");
            const string dPr = "<m:dPr><m:begChr m:val=\"{\"/><m:endChr m:val=\"}\"/></m:dPr>";
            string field = "<m:e>" + Run("a") + "</m:e>";
            foreach (int count in new[] { 1, 2, 64 })
            {
                var fence = Wrap("<m:d>" + dPr + String.Concat(Enumerable.Repeat(field, count)) + "</m:d>");
                Check(XElement.Parse(EquationXml.Package(fence)).Descendants(m + "e").Count() == count, "fence arity");
            }
            Reject(() => EquationXml.Package(Wrap("<m:d>" + dPr + "</m:d>" + Run("a"))), "empty fence arguments");
            Reject(() => EquationXml.Package(Wrap("<m:d>" + field + "</m:d>")), "missing fence properties");
            Reject(() => EquationXml.Package(Wrap("<m:d>" + dPr + String.Concat(Enumerable.Repeat(field, 65)) + "</m:d>")),
                "too many fence arguments");
            Reject(() => EquationXml.Package(Wrap("")), "empty equation");
            Reject(() => EquationXml.Package("<!DOCTYPE x [<!ENTITY x 'test'>]>" + source), "DTD");
            Reject(() => EquationXml.Package(source + source), "two roots");
            Reject(() => EquationXml.Package(Wrap(source)), "nested equation");
            Reject(() => EquationXml.Package("<?test data?>" + source), "processing instruction");
            Reject(() => EquationXml.Package(package), "whole package");
            Reject(() => EquationXml.Package(source.Replace("m:num", "m:den")), "missing numerator");
            Reject(() => EquationXml.Package(source.Replace("m:degHide", "w:instrText")), "field");
            Reject(() => EquationXml.Package(source.Replace("m:val=\"1\"", "m:val=\"bad\"")), "malformed flag");
            Reject(() => EquationXml.Package(Wrap("<m:r><m:t w:val=\"abc\">x</m:t></m:r>")), "unexpected attribute");
            Reject(() => EquationXml.Package(Wrap("<m:r><w:rPr><w:color w:val=\"bad\"/></w:rPr><m:t>x</m:t></m:r>")), "color");
            Reject(() => EquationXml.Package(Wrap("<m:r><m:t>x</m:t><w:drawing/></m:r>")), "external drawing");
            Reject(() => EquationXml.Package(Wrap(Run("x\ry"))), "paragraph break");
            Reject(() => EquationXml.Package(Wrap(Run(new string('x', EquationXml.Limit)))), "size limit");
            string deep = Run("x");
            for (int i = 0; i < 50; i++) deep = "<m:borderBox><m:e>" + deep + "</m:e></m:borderBox>";
            Reject(() => EquationXml.Package(Wrap(deep)), "depth limit");
            formula.AddAfterSelf(new XElement(formula));
            Reject(() => EquationXml.Extract(xml.ToString()), "multiple formulas");
        }

        private static Dictionary<string, object> Request(Bridge editor, object command, bool ok)
        {
            string response = DocumentClient.Send(editor, command);
            Check(!response.Contains("private document information") && !response.Contains("Head | Tail"), "no diagnostics or document leakage");
            var result = (Dictionary<string, object>)Json.DeserializeObject(response);
            Check((bool)result["ok"] == ok, "unexpected response: " + response);
            return result;
        }

        private static Dictionary<string, object> Selection(Bridge editor, string kind)
        {
            var result = Request(editor, new { id = "selection", action = "selection" }, true);
            Check((string)result["kind"] == kind, "selection " + kind);
            return result;
        }

        private static Dictionary<string, object> Insert(Bridge editor, object token, bool ok, bool replace = false, string letter = "x")
        {
            return Request(editor, new { id = "insert", action = "insert", token = token,
                omml = Fraction(letter), replaceText = replace }, ok);
        }

        private static void Stale(Action<FakeWord> change)
        {
            var app = new FakeWord();
            var editor = new Bridge(new WordSession(app));
            object token = Selection(editor, "caret")["token"];
            change(app);
            Insert(editor, token, false);
            Check(app.ActiveDocument.Writes == 0 && app.UndoRecord.Starts == 0, "stale target modified document");
        }

        private static void FollowNeighbours()
        {
            var app = new FakeWord();
            var doc = app.ActiveDocument;
            doc.Examples = new[] {2, 8, 14};
            doc.Text = "A x/7 B x/7 C x/7 D\r";
            string initial = doc.Text;
            doc.Package = EquationXml.Package(Fraction("x"));
            doc.Range(2, 5).Select();
            bool focused = true;
            var channel = new Bridge(new WordSession(app, null, () => focused), trackEquations:true);
            int next = 0;
            Func<string> id = () => "formulaweave.word." + ++next;
            Func<object, Dictionary<string, object>> send = data =>
                (Dictionary<string, object>)Json.DeserializeObject(channel.Dispatch(Json.Serialize(data)));
            Func<Dictionary<string, object>> read = () => send(new { version = 1, action = "selection",
                id = id(), refresh = true });
            Func<Dictionary<string, object>, string, Dictionary<string, object>> go = (from, action) =>
                send(new { version = 1, action, id = id(), documentId = from["documentId"],
                    windowId = from["windowId"], token = from["token"] });
            var first = read();
            var left = go(first, "previous");
            Check((bool)left["boundary"] && !Equals(left["token"], first["token"]) &&
                Equals(first["equationId"], left["equationId"]), "first equation boundary");
            var second = go(left, "next");
            Check((bool)second["ok"] && app.ActiveWindow.Selection.Range.Start == 8 &&
                !Equals(first["equationId"], second["equationId"]), "next identical fraction");
            var third = go(second, "next");
            Check((bool)third["ok"] && app.ActiveWindow.Selection.Range.Start == 14, "third equation");
            var right = go(third, "next");
            Check((bool)right["boundary"] && app.ActiveWindow.Selection.Range.Start == 14, "last equation");
            var back = go(right, "previous");
            Check(Equals(back["equationId"], second["equationId"]) && app.ActiveWindow.Selection.Range.Start == 8,
                "return to middle");
            var text = go(back, "return");
            Check((bool)text["ok"] && app.ActiveWindow.Returns == 1, "manual return");
            Check(!(bool)go(back, "next")["ok"], "reject replay");
            var selected = read();
            focused = false;
            Check(!(bool)go(selected, "return")["ok"] && app.ActiveWindow.Returns == 1, "foreign foreground");
            focused = true;
            selected = read();
            doc.Text = "Z" + initial.Substring(1);
            Check(!(bool)go(selected, "next")["ok"] && app.ActiveWindow.Selection.Range.Start == 8,
                "no jump after the story changed");
            Check(doc.Writes == 0 && doc.Undos == 0 && app.UndoRecord.Starts == 0, "navigation never writes");
        }

        private static void ObserveExchange()
        {
            var exchange = new ExchangeCase(true);
            var app = exchange.App;
            var doc = app.ActiveDocument;
            var owner = new object();
            var other = new FakeDocument();
            doc.Saved = false;
            using (var pane = new EditorBridge(app, owner, doc, app.ActiveWindow, () => true, fixedTarget: true))
            {
                Func<int, Dictionary<string, object>> read = id =>
                    (Dictionary<string, object>)Json.DeserializeObject(pane.Dispatch(owner, OfflineSite.Entry,
                        OfflineSite.Entry, Json.Serialize(new { version = 1, id = "formulaweave.word." + id,
                            action = "selection", refresh = true })));
                var old = read(1);
                int start = doc.EquationStart, end = doc.EquationEnd, size = doc.Text.Length, changes = 0;
                Action notify = () => changes++;
                pane.PollSelection(notify);
                Check(changes == 0 && exchange.Exchange.Begin(true), "stable panel before paste");
                exchange.Exchange.Receive(exchange.Response(Fraction("r")));
                Check(doc.Writes == 1 && doc.EquationStart == start && doc.EquationEnd == end &&
                    doc.Text.Length == size && !doc.Saved && app.ActiveWindow.Selection.Range.Start == start &&
                    app.ActiveWindow.Selection.Range.End == end, "same-size paste into a dirty document");
                pane.PollSelection(notify);
                pane.PollSelection(notify);
                Check(changes == 1 && WordSession.PasteVersion(other) == 0, "one notice for affected document");
                var current = read(2);
                Check(!Equals(old["equationId"], current["equationId"]) &&
                    (string)current["omml"] == EquationXml.Extract(doc.Package) && doc.Writes == 1 && doc.Undos == 0,
                    "panel now sees the new formula, no automatic write or undo");
            }
        }

        private static void ObserveWithoutWriting()
        {
            var app = new FakeWord();
            var doc = app.ActiveDocument;
            var ids = new Bridge(new WordSession(app), trackEquations:true);
            Func<int, string, Target> capture = (start, letter) => new Target(doc, app.ActiveWindow, start, start + 3,
                start, start + 3, 32, "equation", Fraction(letter), "same", "face", true);
            string equation = ids.EquationId(capture(1, "x"));
            Check(equation != ids.EquationId(capture(9, "x")) && equation != ids.EquationId(capture(1, "z")) &&
                equation == ids.EquationId(capture(1, "x")), "recognize equal equations by range and content");
            ids.ChangeAddress("BBBBBBBBBB");
            Check(equation != ids.EquationId(capture(1, "x")), "do not carry equation identities across addresses");
            var owner = new object();
            bool visible = true;
            int signals = 0;
            Action notify = () => signals++;
            using (var pane = new EditorBridge(app, owner, doc, app.ActiveWindow,
                () => visible, fixedTarget: true))
            {
                Func<object, Dictionary<string, object>> send = command =>
                    (Dictionary<string, object>)Json.DeserializeObject(pane.Dispatch(owner, OfflineSite.Entry,
                        OfflineSite.Entry, Json.Serialize(command)));
                var old = send(new { version = 1, id = "formulaweave.word.1", action = "selection" });
                Check((string)old["kind"] == "caret", "initial caret");
                int original = app.ActiveWindow.Selection.Range.Start;
                pane.PollSelection(notify);
                Check(signals == 0, "no startup echo");
                doc.Range(4, 4).Select();
                pane.PollSelection(notify);
                pane.PollSelection(notify);
                Check(signals == 1, "one change for a stable destination");
                doc.Range(original, original).Select();
                pane.PollSelection(notify);
                Check(signals == 2, "return to original coordinates");
                var replay = send(new { version = 1, id = "formulaweave.word.2", action = "insert",
                    windowId = old["windowId"], documentId = old["documentId"],
                    token = old["token"], omml = Fraction("x") });
                Check(!(bool)replay["ok"], "return does not restore old authority");
                visible = false;
                pane.ResetTools();
                pane.PollSelection(notify);
                Check(signals == 2, "hidden pane silent");
                visible = true;
                pane.PollSelection(notify);
                Check(signals == 3, "revalidate on show");
                var home = app.ActiveWindow;
                app.ActiveWindow = new FakeWindow(doc);
                pane.PollSelection(notify);
                Check(signals == 3, "foreign window silent");
                app.ActiveWindow = home;
                pane.PollSelection(notify);
                Check(signals == 4, "return to bound window");
                pane.Dispose();
                pane.PollSelection(notify);
                Check(signals == 4 && doc.Writes == 0 && app.UndoRecord.Starts == 0,
                    "observation and replay never write");
            }
        }

        private static void FixedAddresses()
        {
            var app = new FakeWord();
            var doc = app.ActiveDocument;
            var first = app.ActiveWindow;
            var other = new FakeDocument { FullName = @"C:\B\same.docx" };
            var second = new FakeWindow(other);
            var third = new FakeWindow(doc);
            var a = new object();
            var b = new object();
            var c = new object();
            int seq = 0, notices = 0;
            Action notice = () => notices++;
            Func<EditorBridge, object, object, Dictionary<string, object>> send = (pane, owner, body) =>
                (Dictionary<string, object>)Json.DeserializeObject(pane.Dispatch(owner, OfflineSite.Entry,
                    OfflineSite.Entry, Json.Serialize(body)));
            Func<object> read = () => new { version = 1, action = "selection",
                id = "formulaweave.word." + ++seq, refresh = true };
            Func<Dictionary<string, object>, object> write = selected => new {
                version = 1, id = "formulaweave.word." + ++seq, action = "insert",
                documentId = selected["documentId"], windowId = selected["windowId"],
                token = selected["token"], omml = Fraction("x")
            };
            Action<FakeWindow> activate = view => {
                app.ActiveDocument = view.Document;
                app.ActiveWindow = view;
                view.Document.Window = view;
            };
            using (var left = new EditorBridge(app, a, doc, first, () => true, fixedTarget:true))
            using (var right = new EditorBridge(app, b, other, second, () => true, fixedTarget:true))
            using (var twin = new EditorBridge(app, c, doc, third, () => true, fixedTarget:true))
            {
                activate(first);
                var old = send(left, a, read());
                activate(second);
                var another = send(right, b, read());
                Check(!Equals(old["documentId"], another["documentId"]) &&
                    !(bool)send(left, a, read())["ok"] &&
                    !(bool)send(right, b, write(old))["ok"], "same file name cannot redirect a command");

                activate(third);
                var sibling = send(twin, c, read());
                Check(!Equals(sibling["windowId"], old["windowId"]) &&
                    !(bool)send(twin, c, write(old))["ok"], "two views cannot exchange tokens");
                sibling = send(twin, c, read());

                activate(first);
                old = send(left, a, read());
                doc.FullName = @"C:\C\same.docx";
                Check(!(bool)send(left, a, write(old))["ok"], "Save As before next tick");
                Check(left.NotifyAddress(notice) && !left.NotifyAddress(notice) && notices == 1,
                    "single address notice after command");
                var fresh = send(left, a, read());
                Check((bool)fresh["ok"] && !Equals(old["documentId"], fresh["documentId"]) &&
                    !Equals(old["windowId"], fresh["windowId"]) &&
                    !Json.Serialize(fresh).Contains("same.docx") && !left.Caption.Contains(@"C:\"),
                    "rotate address without exporting path");
                Check(!(bool)send(left, a, write(old))["ok"], "revoked address stays revoked");

                activate(third);
                twin.PollSelection(delegate { throw new Exception("ordinary change for Save As"); });
                Check(twin.NotifyAddress(notice) && notices == 2 &&
                    !(bool)send(twin, c, write(sibling))["ok"], "second view detects Save As on poll");
                fresh = send(twin, c, read());
                app.UndoRecord.OnStart = delegate { doc.FullName = @"C:\D\same.docx"; };
                Check(!(bool)send(twin, c, write(fresh))["ok"] &&
                    twin.NotifyAddress(notice) && notices == 3, "Save As during custom record");
                app.UndoRecord.OnStart = null;

                activate(second);
                right.Dispose();
                Check(right.Dispatch(b, OfflineSite.Entry, OfflineSite.Entry,
                    Json.Serialize(write(another))) == null, "late command after close");
                Check(doc.Writes == 0 && other.Writes == 0 && doc.Undos == 0 && other.Undos == 0,
                    "no stale write or compensating undo");
            }
        }

        private static void VisibleSession()
        {
            var app = new FakeWord();
            var first = app.ActiveDocument;
            var sender = new object();
            bool visible = true;
            using (var panel = new EditorBridge(app, sender, first, app.ActiveWindow, () => visible))
            {
                Func<object, Dictionary<string, object>> send = command =>
                    (Dictionary<string, object>)Json.DeserializeObject(panel.Dispatch(sender, OfflineSite.Entry,
                        OfflineSite.Entry, Json.Serialize(command)));
                int n = 0;
                Func<bool, object> read = refresh => {
                    var fields = new Dictionary<string, object> {
                        {"version", 1}, {"id", "formulaweave.word." + ++n}, {"action", "selection"}
                    };
                    if (refresh) fields.Add("refresh", true);
                    return fields;
                };
                Func<Dictionary<string, object>, object> write = selected => new {
                    version = 1, id = "formulaweave.word." + ++n, action = (string)selected["kind"] == "caret" ? "insert" : "replace",
                    windowId = selected["windowId"], documentId = selected["documentId"], token = selected["token"],
                    omml = Fraction("x")
                };
                var selection = send(read(false));
                Check((string)selection["kind"] == "caret", "visible startup");
                int nameReads = 0;
                app.UndoRecord.OnNameRead = delegate {
                    // Execute checks ownership first, BeforeWrite checks it again.
                    if (++nameReads == 2) panel.ResetTools();
                };
                Check(!(bool)send(write(selection))["ok"] && nameReads >= 2 &&
                    first.Writes == 0 && first.Undos == 0 && app.UndoRecord.Ends == 1,
                    "editor reset during the final CustomRecordName read");
                app.UndoRecord.OnNameRead = null;
                selection = send(read(true));
                int beforeMove = app.ActiveWindow.Selection.Range.Start;
                nameReads = 0;
                app.UndoRecord.OnNameRead = delegate {
                    if (++nameReads == 2) first.Range(beforeMove == 4 ? 3 : 4, beforeMove == 4 ? 3 : 4).Select();
                };
                Check(!(bool)send(write(selection))["ok"] && nameReads >= 2 &&
                    first.Writes == 0 && first.Undos == 0 && app.UndoRecord.Ends == 2,
                    "move within the same document while reading final CustomRecordName");
                app.UndoRecord.OnNameRead = null;
                foreach (int interrupt in new[] { 2, 3 })
                {
                    first.Range(0, 4).Select();
                    selection = send(read(true));
                    nameReads = 0;
                    app.UndoRecord.OnNameRead = delegate {
                        if (++nameReads == interrupt) first.Text = "Lead | Tail\r";
                    };
                    var replace = new {
                        version = 1, id = "formulaweave.word." + ++n, action = "replace", replaceText = true,
                        windowId = selection["windowId"], documentId = selection["documentId"],
                        token = selection["token"], omml = Fraction("x")
                    };
                    Check(!(bool)send(replace)["ok"] && nameReads >= interrupt &&
                        first.Text == "Lead | Tail\r" && first.Writes == 0 && first.Undos == 0,
                        "same-length replacement during final CustomRecordName");
                    app.UndoRecord.OnNameRead = null;
                    first.Text = "Head | Tail\r";
                }
                first.Range(beforeMove, beforeMove).Select();
                selection = send(read(true));
                Check((bool)send(write(selection))["ok"] && first.Writes == 1, "active insertion");
                selection = send(read(true));
                Check((string)selection["kind"] == "equation", "explicit active read");
                visible = false;
                panel.ResetTools();
                var next = new FakeDocument();
                app.ActiveDocument = next;
                app.ActiveWindow = new FakeWindow(next);
                Check(!(bool)send(read(true))["ok"], "inactive explicit read");
                visible = true;
                var stale = new { version = 1, id = "formulaweave.word." + ++n, action = "selection",
                    windowId = selection["windowId"], documentId = selection["documentId"] };
                Check(!(bool)send(stale)["ok"] && !(bool)send(write(selection))["ok"],
                    "stale startup and write in different document");
                var current = send(read(true));
                Check(!Equals(current["windowId"], selection["windowId"]) && !Equals(current["documentId"], selection["documentId"]),
                    "new address after explicit rebind");
                Check((bool)send(write(current))["ok"] && next.Writes == 1 &&
                    first.Writes == 1, "new window after explicit rebind");
                selection = send(read(true));
                app.UndoRecord.OnStart = panel.ResetTools;
                Check(!(bool)send(write(selection))["ok"] && next.Writes == 1 && next.Undos == 0,
                    "deactivation just before editor InsertXML");
            }
        }

        private static void Session()
        {
            Stale(app => app.ActiveDocument.Range(4, 4).Select());
            Stale(app => app.ActiveDocument.Text = "Lead | Tail\r");
            Stale(app => app.ActiveDocument.Font.Bold = -1);
            Stale(app => app.ActiveDocument.Saved = true);
            Stale(app => app.ActiveDocument = new FakeDocument());
            Stale(app => app.ActiveWindow = new FakeWindow(app.ActiveDocument));
            Stale(app => app.ActiveDocument.ReadOnly = true);
            Stale(app => app.ActiveDocument.ProtectionType = 1);
            Stale(app => app.ActiveWindow.Selection.StoryType = 2);
            Stale(app => app.ActiveDocument.TrackRevisions = true);
            Stale(app => app.ActiveDocument.Special.Count = 1);
            Stale(app => app.UndoRecord.IsRecordingCustomRecord = true);
            foreach (var unavailable in new[] {
                new FakeDocument { ReadOnly = true }, new FakeDocument { ProtectionType = 1 },
                new FakeDocument { TrackRevisions = true }
            })
            {
                var testApp = new FakeWord { ActiveDocument = unavailable, ActiveWindow = new FakeWindow(unavailable) };
                var handler = new Bridge(new WordSession(testApp));
                var denied = Selection(handler, "unsupported");
                Check(!String.IsNullOrEmpty((string)denied["reason"]), "explain unsupported document");
                Insert(handler, denied["token"], false);
                Check(unavailable.Writes == 0, "protected document untouched");
            }
            var word = new FakeWord();
            var doc = word.ActiveDocument;
            var editor = new Bridge(new WordSession(word));
            object earlier = Selection(editor, "caret")["token"];
            object token = Selection(editor, "caret")["token"];
            Insert(editor, earlier, false);
            token = Selection(editor, "caret")["token"];
            Request(editor, new { id = "v2", version = 2, action = "insert", token = token, omml = Fraction("x") }, false);
            var future = new Target(null, null, 0, 0, 0, 0, 0, "future", null, null, null, false);
            Check(!future.Writable && !future.Matches(future), "unknown selection kind");
            Check(doc.Writes == 0 && word.UndoRecord.Starts == 0, "unknown version modified document");
            token = Selection(editor, "caret")["token"];
            Request(editor, new { id = "x", action = "insert", token = token, omml = "<malformed" }, false);
            Check(doc.Writes == 0, "bad XML reached Word");
            string denominator = "<m:den>" + Run("y−2") + "</m:den>";
            foreach (string invalid in new[] {
                Fraction("x").Replace(denominator, "<m:den/>"),
                Fraction("x").Replace(denominator, "<m:den>" + Run(" ") + "</m:den>"),
                Fraction("x").Replace(denominator, "<m:den>" + Run("\u200B\u2060\uFEFF") + "</m:den>"),
                Fraction("x").Replace("</m:oMath>", "<m:future/></m:oMath>"),
                Wrap("<m:f><m:num/><m:den>" + Run("y") + "</m:den></m:f>"),
                Wrap("<m:sPre><m:sub/><m:sup/><m:e>" + Run("z") + "</m:e></m:sPre>"),
                Wrap(Operator("∑", Run("1"), Run("n"), "")),
                Wrap("<m:f><m:den>" + Run("y") + "</m:den><m:num>" + Run("x") + "</m:num></m:f>"),
                Wrap("<m:m><m:mr m:future=\"2\"><m:e>" + Run("a") + "</m:e></m:mr></m:m>"),
                Wrap("<m:rad><m:e>" + Run("x") + "</m:e></m:rad>"),
                Wrap("<m:sSup><m:e>" + Run("x") + "</m:e><m:sup/></m:sSup>"),
                Wrap("<m:m><m:mr><m:e/><m:e><m:f><m:num>" + Run("x") + "</m:num><m:den/></m:f></m:e></m:mr></m:m>")
            })
            {
                token = Selection(editor, "caret")["token"];
                Request(editor, new { id = "invalid", action = "insert", token = token, omml = invalid }, false);
                Check(doc.Writes == 0 && word.UndoRecord.Starts == 0, "invalid expression reached Word");
            }
            token = Selection(editor, "caret")["token"];
            var inserted = Insert(editor, token, true);
            Check((string)inserted["kind"] == "equation" && ((string)inserted["omml"]).Contains("x+1"), "equation feedback");
            Insert(editor, token, false);
            Insert(editor, inserted["token"], false);
            var edited = Insert(editor, Selection(editor, "equation")["token"], true, false, "z");
            Check(doc.Writes == 2 && doc.Text == "Head [z+1y−2]| Tail\r", "edit in place");
            Check(word.UndoRecord.Starts == 2 && word.UndoRecord.Ends == 2, "one undo per change");
            doc.Range(6, 6).Select();
            Selection(editor, "equation");
            foreach (int edge in new[] { doc.EquationStart, doc.EquationEnd })
            {
                doc.Range(edge, edge).Select();
                var boundary = Selection(editor, "unsupported");
                Check(((string)boundary["reason"]).Contains("границе"), "boundary explanation");
                Insert(editor, boundary["token"], false);
                Check(doc.Writes == 2, "outside caret cannot replace an equation");
            }
            doc.Range(6, 7).Select();
            Selection(editor, "unsupported");
            Insert(editor, edited["token"], false);
            doc.Range(0, 2).Select();
            object beforeStyle = Selection(editor, "text")["token"];
            doc.RunStyle = "new style";
            Insert(editor, beforeStyle, false, true);
            Check(doc.Writes == 2, "mixed style changed before replacement");
            var selected = Selection(editor, "text");
            Check((string)selected["text"] == "He" && !selected.ContainsKey("omml"), "selected text only");
            Insert(editor, selected["token"], false);
            Request(editor, new { id = "x", action = "insert", token = Selection(editor, "text")["token"], omml = Fraction("q"), replaceText = "true" }, false);
            Insert(editor, Selection(editor, "text")["token"], true, true);
            Check(doc.Text.StartsWith("[x+1y−2]ad "), "confirmed text replacement");
            Request(editor, new { id = "x", action = "selection", file = "secret" }, false);
            Request(editor, new { id = "x", action = "save" }, false);
            Check(editor.Dispatch("{").Contains("\"ok\":false"), "broken JSON");
            Check(editor.Dispatch("{\"id\":{\"a\":{\"b\":{\"c\":{\"d\":{}}}}}}").Contains("\"ok\":false"), "JSON depth");

            foreach (string failure in new[] { "before", "not-math", "dirty-only" })
            {
                word = new FakeWord();
                word.ActiveDocument.Failure = failure;
                word.ActiveDocument.Saved = true;
                editor = new Bridge(new WordSession(word));
                var answer = Insert(editor, Selection(editor, "caret")["token"], false);
                doc = word.ActiveDocument;
                bool partial = failure == "not-math";
                Check(doc.Undos == 0 && word.UndoRecord.Ends == 1, "failure preserves undo stack");
                Check(doc.Text == (partial ? "Head [x+1y−2]| Tail\r" : "Head | Tail\r") && doc.Package == null &&
                    (string)answer["error"] == (partial ? WordRecord.Unknown : WordRecord.Unchanged),
                    "report actual effect after " + failure);
                if (partial) Check(doc.Undo(1) && doc.Text == "Head | Tail\r", "user can undo partial insertion");
            }
        }

        private static Dictionary<string, object> Replace(Bridge editor, object token, string xml, bool ok)
        {
            return Request(editor, new { id = "replace", action = "insert", token = token, omml = xml }, ok);
        }

        private static void VerifyWrites()
        {
            const string color = "<w:rPr><w:color w:val=\"245BBC\"/></w:rPr>";
            const string bold = "<m:rPr><m:sty m:val=\"b\"/></m:rPr>";
            string plain = Fraction("x");
            string colored = plain.Replace("<m:r>", "<m:r>" + color);
            Check(EquationXml.ContentKey(plain) != EquationXml.ContentKey(colored), "same text, different color");
            Check(EquationXml.ContentKey(plain) != EquationXml.ContentKey(plain.Replace("<m:r>", "<m:r>" + bold)),
                "same text, different weight");
            Check(EquationXml.ContentKey(colored) == EquationXml.ContentKey(colored.Replace("245BBC", "245bbc")),
                "case-insensitive RGB");
            string split = Wrap(Run("x") + Run("−") + Run("5"));
            string merged = Wrap("<m:r><w:rPr><w:rFonts w:ascii=\"Cambria Math\"/></w:rPr><m:t>x-5</m:t></m:r>");
            Check(EquationXml.ContentKey(split) == EquationXml.ContentKey(merged), "run merging and minus normalization");
            string f = Wrap("<m:f><m:num>" + Run("1") + "</m:num><m:den>" + Run("23") + "</m:den></m:f>");
            string g = Wrap("<m:f><m:num>" + Run("12") + "</m:num><m:den>" + Run("3") + "</m:den></m:f>");
            Check(EquationXml.ContentKey(f) != EquationXml.ContentKey(g), "same flattened text, different arguments");
            Check(EquationXml.ContentKey(f) != EquationXml.ContentKey(f.Replace("<m:f>",
                "<m:f><m:fPr><m:type m:val=\"noBar\"/></m:fPr>")), "same text and arguments, different fraction");
            string bar = Wrap("<m:bar><m:e>" + Run("u") + "</m:e></m:bar>");
            string under = bar.Replace("<m:bar>", "<m:bar><m:barPr><m:pos m:val=\"bot\"/></m:barPr>");
            Check(EquationXml.ContentKey(under) == EquationXml.ContentKey(bar), "Word default underbar");
            Check(EquationXml.ContentKey(under) == EquationXml.ContentKey(under.Replace(" m:val=\"bot\"", "")),
                "Word empty position is underbar");
            Check(EquationXml.ContentKey(under) != EquationXml.ContentKey(under.Replace("\"bot\"", "\"top\"")),
                "overbar is different");

            foreach (string failure in new[] { "wrong-color", "silent-noop", "not-math" })
            {
                var word = new FakeWord();
                var doc = word.ActiveDocument;
                var editor = new Bridge(new WordSession(word));
                var first = Insert(editor, Selection(editor, "caret")["token"], true);
                string original = doc.Package, content = doc.Text;
                doc.Failure = failure;
                var answer = Replace(editor, first["token"], colored, false);
                bool changed = failure == "wrong-color";
                Check(doc.Text == content && doc.Package == (changed ? EquationXml.Package(colored).Replace("245BBC", "FF0000") : original),
                    "detect changed color even with identical text");
                Check(doc.Undos == 0 && doc.HistoryDepth == (changed ? 2 : 1) &&
                    (string)answer["error"] == (changed ? WordRecord.Unknown : WordRecord.Unchanged),
                    "report style-only change without taking user undo");
                if (changed) Check(doc.Undo(1) && doc.Package == original, "manual undo restores color");
                Check(doc.HistoryDepth == 1 && doc.Undo(1) && doc.Package == null, "preserve older undo entry");
            }
            {
                var word = new FakeWord();
                var editor = new Bridge(new WordSession(word));
                var before = Replace(editor, Selection(editor, "caret")["token"], f, true);
                word.ActiveDocument.Failure = "silent-noop";
                Replace(editor, before["token"], g, false);
                Check(word.ActiveDocument.Undos == 0, "no-op with restructured arguments preserves previous undo");
                Check(word.ActiveDocument.Undo(1) && word.ActiveDocument.Package == null, "previous action available");
            }
            foreach (string failure in new[] { "after", "select", "capture", "not-math", "wrong", "silent-noop", "before" })
            foreach (string style in new[] { "", color, bold, bold + color })
            {
                var word = new FakeWord();
                var doc = word.ActiveDocument;
                var editor = new Bridge(new WordSession(word));
                var initial = Insert(editor, Selection(editor, "caret")["token"], true);
                string oldText = doc.Text, oldXml = doc.Package;
                int oldStart = doc.EquationStart, oldEnd = doc.EquationEnd;
                doc.Failure = failure;
                bool skip = failure == "silent-noop" || failure == "before";
                bool stale = failure == "not-math" || failure == "wrong";
                string xml = Fraction(stale || style == "" ? "z" : "x").Replace("<m:r>", "<m:r>" + style);
                var error = Replace(editor, initial["token"], xml, false);
                Check(!((string)error["error"]).Contains("повторите"), "no blind retry");
                var expectedXml = skip || failure == "not-math" ? oldXml : EquationXml.Package(xml);
                if (failure == "wrong") expectedXml = expectedXml.Replace(">z+1<", ">q+1<");
                string expectedText = skip || (!stale && style != "") ? oldText :
                    oldText.Replace("x+1", failure == "wrong" ? "q+1" : "z+1");
                Check(doc.Text == expectedText && doc.Package == expectedXml && doc.EquationStart == oldStart &&
                    doc.EquationEnd == oldEnd, "exact state at failure " + failure);
                Check(doc.Undos == 0 && doc.HistoryDepth == (skip ? 1 : 2) &&
                    (string)error["error"] == (skip ? WordRecord.Unchanged : WordRecord.Unknown),
                    "preserve preceding undo after " + failure);
                if (!skip)
                {
                    Check(doc.Undo(1) && doc.Text == oldText && doc.Package == oldXml &&
                        doc.EquationStart == oldStart && doc.EquationEnd == oldEnd, "user restores prior equation");
                    Check(doc.Redo(1) && doc.Text == expectedText && doc.Package == expectedXml &&
                        doc.Undo(1) && doc.Package == oldXml, "user can redo and undo the same step");
                }
                Check(doc.Undo(1) && doc.Text == "Head | Tail\r" && doc.Package == null, "previous action still undoable");
            }
            foreach (bool refused in new[] { true, false })
            {
                var word = new FakeWord();
                var doc = word.ActiveDocument;
                var editor = new Bridge(new WordSession(word));
                var before = Insert(editor, Selection(editor, "caret")["token"], true);
                doc.RefuseUndo = refused;
                doc.IgnoreUndo = !refused;
                doc.Failure = "select";
                var failed = Insert(editor, before["token"], false, false, "z");
                Check(doc.Undos == 0 && doc.HistoryDepth == 2 && doc.Text.Contains("z+1") &&
                    (string)failed["error"] == WordRecord.Unknown, "no automatic undo even when unavailable");
                Check(doc.Undo(1) == !refused && doc.Text.Contains("z+1") && doc.HistoryDepth == 2,
                    "simulated manual undo can fail or report success without restoring original");
            }
            {
                var word = new FakeWord();
                var editor = new Bridge(new WordSession(word));
                var first = Insert(editor, Selection(editor, "caret")["token"], true);
                word.ActiveDocument.Failure = "normalized";
                string styled = Fraction("x").Replace("<m:r>", "<m:r>" + bold + color);
                var actual = Replace(editor, first["token"], styled, true);
                Check(((string)actual["omml"]).Contains("Cambria Math") && ((string)actual["omml"]).Contains("245BBC"),
                    "successful style-only edit with natural Word properties");
            }
        }

        private static void Offline()
        {
            string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "test-web");
            Directory.CreateDirectory(path);
            File.WriteAllText(Path.Combine(path, "index.html"), "html");
            File.WriteAllText(Path.Combine(path, "app.js"), "script");
            File.WriteAllText(Path.Combine(path, "hidden.txt"), "not exposed");
            var site = new OfflineSite(path);
            string type;
            using (var file = site.Open("GET", OfflineSite.Entry, out type))
                Check(file != null && !file.CanWrite && type.StartsWith("text/html"), "entry");
            using (var file = site.Open("GET", OfflineSite.Origin + "app.js", out type))
                Check(file != null && type.StartsWith("text/javascript"), "script");
            Check(site.Open("POST", OfflineSite.Entry, out type) == null, "verb");
            foreach (var address in new[] { "https://example.invalid/", "file:///test", OfflineSite.Entry + "?x=1",
                OfflineSite.Origin + "../index.html", OfflineSite.Origin + "hidden.txt", OfflineSite.Origin + "%2e%2e/app.js" })
                Check(site.Open("GET", address, out type) == null, "blocked resource " + address);
            Check(OfflineSite.Policy.Contains("connect-src 'none'") && OfflineSite.Policy.Contains("script-src 'self';"), "CSP");
        }

        private static void IsolatedPanels()
        {
            var windows = new[] {
                new KeyValuePair<int, string>(1, "first"),
                new KeyValuePair<int, string>(2, "second")
            };
            foreach (bool resetFailed in new[] { false, true })
            {
                var visited = new List<string>();
                AddIn.RefreshEditors(windows, () => true, entry =>
                {
                    visited.Add(entry);
                    if (entry == "first") throw new COMException("Synthetic failure reading Visible");
                    return false;
                }, entry => {
                    visited.Add("invalidate:" + entry);
                    if (resetFailed) throw new COMException("Synthetic failure invalidating first pane");
                }, (key, entry) => visited.Add("remove:" + key + ":" + entry));
                Check(visited.SequenceEqual(new[] { "first", "invalidate:first", "second", "remove:2:second" }),
                    "one failed pane cannot block the next or lose its draft");
            }
            bool connected = true;
            int attempts = 0;
            AddIn.RefreshEditors(windows, () => connected, entry =>
            {
                attempts++;
                connected = false;
                return false;
            }, entry => attempts++, (key, entry) => attempts++);
            Check(attempts == 1, "stale timer cannot dispose panes on reconnect");
        }

        private static void Ribbon()
        {
            var configuration = typeof(AddIn).Assembly.GetCustomAttributes(
                typeof(System.Reflection.AssemblyConfigurationAttribute), false).Single();
            Check(((System.Reflection.AssemblyConfigurationAttribute)configuration).Configuration == "Release",
                "release build without diagnostic tracing");
            var instance = new AddIn();
            Check(PaneLayout.Width(330, 800, 192) < PaneLayout.Width(330, 1920, 96) &&
                PaneLayout.Width(150, 800, 192) == 150, "clamp restored width without enlarging a narrower pane");
            var ribbon = instance.GetCustomUI("Microsoft.Word.Document");
            var withoutBreaks = ribbon.Replace("\r\n", "");
            Check(ribbon.Contains("\r\n") && withoutBreaks.IndexOfAny(new[] { '\r', '\n' }) < 0,
                "same ribbon line endings for checkout and Git export");
            var xml = XElement.Parse(ribbon);
            XNamespace ns = "http://schemas.microsoft.com/office/2009/07/customui";
            var buttons = xml.Descendants(ns + "button").ToArray();
            Check(buttons.Length == 4, "editor, docking, quick and context controls");
            var quick = buttons.Single(b => (string)b.Attribute("id") == "FormulaWeaveQuick");
            var menu = xml.Descendants(ns + "contextMenu").Single();
            Check((string)menu.Attribute("idMso") == "ContextMenuEquation" &&
                (string)menu.Element(ns + "button").Attribute("onAction") == "QuickEditor" &&
                (string)quick.Attribute("keytip") == "Q" &&
                (string)xml.Descendants(ns + "tab").Single().Attribute("keytip") == "YFW" &&
                (string)quick.Attribute("onAction") == "QuickEditor" &&
                typeof(IRibbonCommands).GetMethod("QuickEditor") != null, "quick entry points");
            var button = buttons.Single(b => (string)b.Attribute("id") == "FormulaWeaveEditor");
            var side = buttons.Single(b => (string)b.Attribute("id") == "FormulaWeaveSide");
            Check((string)button.Attribute("onAction") == "OpenEditor" &&
                (string)side.Attribute("onAction") == "SwitchSide" &&
                typeof(IRibbonCommands).GetMethod("SwitchSide") != null, "pane callbacks");
            Check((string)xml.Descendants(ns + "tab").Single().Attribute("label") == "FormulaWeave", "ribbon tab");
            Check(typeof(IRibbonCommands).GetMethod((string)button.Attribute("onAction")) != null, "callback");
            IntPtr obj = Marshal.GetIUnknownForObject(instance);
            try
            {
                foreach (var type in new[] { typeof(IDTExtensibility2), typeof(IRibbonExtensibility), typeof(IRibbonCommands), typeof(ICustomTaskPaneConsumer) })
                {
                    Guid iid = type.GUID;
                    IntPtr iface;
                    Check(Marshal.QueryInterface(obj, ref iid, out iface) == 0 && iface != IntPtr.Zero, type.Name);
                    Marshal.Release(iface);
                }
            }
            finally { Marshal.Release(obj); }
        }

        [STAThread]
        public static int Main(string[] args)
        {
            try
            {
                if (args.Length == 1 && (args[0] == "--measure-exchange" || args[0] == "--measure-with-editor"))
                {
                    MeasureExchange(args[0] == "--measure-with-editor");
                    return 0;
                }
                if (args.Length == 1 && (args[0] == "--exchange" || args[0] == "--exchange-release"))
                {
                    if (args[0] == "--exchange-release")
                    {
                        Ribbon();
                        string type;
                        using (var stream = DocsWebView.Open("GET", DocsWebView.Script, out type))
                            Check(DocsWebView.Available && stream != null && !stream.CanWrite && stream.Length > 0 &&
                                type.StartsWith("text/javascript"), "release script unavailable");
                    }
                    WireExchange();
                    return 0;
                }
                if (args.Length == 1 && args[0] == "--bridge")
                {
                    // JSON lines carry the actual WebView messages. This test-only
                    // entry point can only mutate the in-memory fake document.
                    Console.InputEncoding = new System.Text.UTF8Encoding(false);
                    Console.OutputEncoding = new System.Text.UTF8Encoding(false);
                    var bridge = new Bridge(new WordSession(new FakeWord()));
                    string request;
                    while ((request = Console.ReadLine()) != null) Console.WriteLine(bridge.Dispatch(request));
                    return 0;
                }
                Xml();
                Session();
                VisibleSession();
                ObserveWithoutWriting();
                ObserveExchange();
                FixedAddresses();
                FollowNeighbours();
                Protocol();
                VerifyHistoryBoundary();
                VerifyWrites();
                Offline();
                Ribbon();
                DocsRead();
                DocsActions();
                Check(PaneLayout.Width(330, 1920, 96) == 330 && PaneLayout.Width(330, 800, 192) == 150,
                    "pane retains document area when moving to a narrower high-DPI screen");
                Check(PaneLayout.Width(-1, 1440, 0) == 330 && PaneLayout.Width(1400, 3840, 96) == 720 &&
                    PaneLayout.Width(401, 1366, 144) == 341, "pane width and corrupt settings");
                Check(PaneLayout.Side(0) == 0 && PaneLayout.Side(2) == 2 && PaneLayout.Side(4) == 2,
                    "pane restored to a docked side");
                IsolatedPanels();
                ServiceTests();
                Console.WriteLine("OK: {0} checks. No Word, registry writes or WebView startup.", checks);
                if (args.Length == 1 && args[0] == "--live") LiveWord.Run();
                return 0;
            }
            catch (Exception error) { Console.Error.WriteLine(error); return 1; }
        }
    }
}
