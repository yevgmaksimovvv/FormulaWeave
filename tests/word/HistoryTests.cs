using System;
using System.Xml.Linq;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    internal static partial class Tests
    {
        private static void VerifyHistoryBoundary()
        {
            foreach (bool docs in new[] { false, true })
            {
                CheckLateColor(docs);
                CheckNormalHistory(docs);
            }

            // Authorize neither a write nor a close of someone else's group.
            foreach (var replaceRecord in new Action<FakeUndo>[] {
                u => u.CustomRecordName = "Стороннее действие",
                u => u.CustomRecordLevel = 2,
                u => u.IsRecordingCustomRecord = false
            })
            {
                foreach (bool inside in new[] { false, true })
                {
                    var app = new FakeWord();
                    var doc = app.ActiveDocument;
                    var undo = app.UndoRecord;
                    var bridge = new Bridge(new WordSession(app));
                    object key = Selection(bridge, "caret")["token"];
                    if (inside) doc.OnWrite = delegate { replaceRecord(undo); };
                    else undo.OnStart = delegate { replaceRecord(undo); };
                    var reply = Insert(bridge, key, false);
                    Check(undo.Starts == 1 && undo.Ends == 0 && doc.Undos == 0 && doc.Writes == (inside ? 1 : 0),
                        "competing record cannot receive another write, close or undo");
                    if (inside) Check((string)reply["error"] == WordRecord.Unknown, "lost record after mutation");
                }
            }

            var stale = new FakeWord();
            var edit = new Bridge(new WordSession(stale));
            var selected = Selection(edit, "caret");
            stale.UndoRecord.OnStart = delegate { stale.ActiveDocument.Alignment = 2; };
            Insert(edit, selected["token"], false);
            Check(stale.ActiveDocument.Writes == 0 && stale.ActiveDocument.Undos == 0 &&
                stale.ActiveDocument.Alignment == 2 && stale.UndoRecord.Ends == 1, "alignment changed before InsertXML");

            foreach (bool start in new[] { true, false })
            {
                var app = new FakeWord();
                var doc = app.ActiveDocument;
                var bridge = new Bridge(new WordSession(app));
                object token = Selection(bridge, "caret")["token"];
                Action fail = delegate { throw new InvalidOperationException("private document information"); };
                if (start) app.UndoRecord.OnStart = fail;
                else app.UndoRecord.OnEnd = fail;
                var answer = Insert(bridge, token, false);
                Check(doc.Undos == 0 && app.UndoRecord.Starts == 1 && app.UndoRecord.Ends == 1 &&
                    !app.UndoRecord.IsRecordingCustomRecord && doc.Writes == (start ? 0 : 1), "failure opening or closing record");
                if (!start) Check((string)answer["error"] == WordRecord.Unknown, "unconfirmed record close");
            }
        }

        private static void CheckLateColor(bool docs)
        {
            var flow = new ExchangeCase(false);
            var app = flow.App;
            var doc = app.ActiveDocument;
            bool duringRecord = false;
            string own = null;
            doc.OnReadXml = delegate {
                if (app.UndoRecord.IsRecordingCustomRecord) duringRecord = true;
                if (!doc.FailNextCapture) return;
                own = doc.Package;
                doc.Record();
                var file = XElement.Parse(own);
                XNamespace w = EquationXml.W;
                foreach (var run in file.Descendants(EquationXml.M + "r"))
                    run.AddFirst(new XElement(w + "rPr", new XElement(w + "color", new XAttribute(w + "val", "1488AB"))));
                doc.Package = file.ToString(SaveOptions.DisableFormatting);
            };
            doc.Failure = "capture";
            string advice;
            if (docs)
            {
                Check(flow.Exchange.Begin(true), "recognized Docs paste");
                flow.Exchange.Receive(flow.Response(Fraction("u")));
                advice = flow.Exchange.Advice;
            }
            else
            {
                var bridge = new Bridge(new WordSession(app));
                var reply = Insert(bridge, Selection(bridge, "caret")["token"], false, false, "u");
                advice = (string)reply["error"];
            }
            Check(!duringRecord && app.UndoRecord.Ends == 1 && !app.UndoRecord.IsRecordingCustomRecord,
                "post-write XML read occurs only after EndCustomRecord");
            Check(doc.Undos == 0 && doc.HistoryDepth == 2 && doc.Package.Contains("1488AB") &&
                doc.Text.Contains("u+1") && own != doc.Package, "later color and inserted content preserved");
            Check(advice == WordRecord.Unknown && advice.Contains("верхняя команда") &&
                advice.Contains("FormulaWeave"), "inspect history manually before undo");
            string foreign = doc.Package;
            Check(doc.Undo(1) && doc.Package == own && doc.Undo(1) && doc.Package == null, "manual undo in reverse order");
            Check(doc.Redo(1) && doc.Package == own && doc.Redo(1) && doc.Package == foreign, "manual redo in order");
        }

        private static void CheckNormalHistory(bool docs)
        {
            var flow = new ExchangeCase(true);
            var app = flow.App;
            var doc = app.ActiveDocument;
            var original = doc.Package;
            bool readInside = false, writeOwned = false;
            doc.OnReadXml = delegate { readInside |= app.UndoRecord.IsRecordingCustomRecord; };
            doc.OnWrite = delegate {
                writeOwned = app.UndoRecord.IsRecordingCustomRecord && app.UndoRecord.CustomRecordName == "FormulaWeave" &&
                    app.UndoRecord.CustomRecordLevel == 1;
            };
            if (docs)
            {
                Check(flow.Exchange.Begin(true), "start paste");
                flow.Exchange.Receive(flow.Response(Fraction("p")));
                Check(flow.Exchange.Status == "Формула из Docs вставлена", "Docs confirms a verified result");
            }
            else
            {
                var editor = new Bridge(new WordSession(app));
                Insert(editor, Selection(editor, "equation")["token"], true, false, "p");
            }
            string replaced = doc.Package;
            Check(doc.Undos == 0 && replaced != original && replaced.Contains("p+1") && doc.Writes == 1 &&
                app.UndoRecord.Starts == 1 && app.UndoRecord.Ends == 1 && writeOwned && !readInside,
                "exactly one verified record and no XML while recording");
            Check(doc.Undo(1) && doc.Package == original && doc.Redo(1) && doc.Package == replaced,
                "user undo and redo of the verified change");
        }
    }
}
