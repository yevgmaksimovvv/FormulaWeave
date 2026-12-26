using System;
using System.Linq;
using System.Xml.Linq;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    // Match the late-bound subset of Word used by WordSession. In particular,
    // a range collapses after InsertXML and must be found again by position.
    public sealed class FakeWord
    {
        public FakeDocument ActiveDocument = new FakeDocument();
        public FakeWindow ActiveWindow;
        public FakeUndo UndoRecord = new FakeUndo();
        public Collection Documents = new Collection { Count = 1 };
        public FakeWord() { ActiveWindow = new FakeWindow(ActiveDocument); }
    }

    public sealed class Collection
    {
        public int Count;
        public bool this[int index] { get { return Count != 0; } }
    }

    public sealed class FakeWindow
    {
        public FakeSelection Selection;
        public FakeWindow(FakeDocument document)
        {
            document.Window = this;
            Selection = new FakeSelection { Range = document.Range(5, 5) };
        }
    }

    public sealed class FakeSelection
    {
        public int Type = 1, StoryType = 1;
        public FakeRange Range;
    }

    public sealed class FakeUndo
    {
        public int Starts, Ends;
        public bool IsRecordingCustomRecord;
        public void StartCustomRecord(string name) { Starts++; IsRecordingCustomRecord = true; }
        public void EndCustomRecord() { Ends++; IsRecordingCustomRecord = false; }
    }

    public sealed class FakeFont
    {
        public string Name = "Cambria Math";
        public int Size = 11, Color, Bold, Italic, Underline;
    }

    public sealed class FakeDocument
    {
        public FakeWindow Window;
        public string Text = "Head | Tail\r", Package, Failure, Before;
        public string RunStyle = "reference";
        public FakeFont Font = new FakeFont();
        public int EquationStart = -1, EquationEnd = -1, Writes, Undos;
        public bool ReadOnly, TrackRevisions, Saved;
        public int ProtectionType = -1;
        public Collection Special = new Collection();
        public FakeRange Content { get { return Range(0, Text.Length); } }
        public FakeRange Range(int start, int end) { return new FakeRange(this, start, end); }

        public bool Undo(int steps)
        {
            if (steps != 1 || Before == null) throw new InvalidOperationException();
            Undos++;
            Text = Before;
            Package = null;
            EquationStart = EquationEnd = -1;
            return true;
        }
    }

    public sealed class FakeMaths
    {
        private readonly FakeDocument doc;
        public int Count;
        public FakeMaths(FakeDocument doc, int start, int end)
        {
            this.doc = doc;
            Count = doc.Package != null && start <= doc.EquationEnd && end >= doc.EquationStart ? 1 : 0;
        }
        public FakeMaths this[int index]
        {
            get
            {
                if (index != 1 || Count != 1) throw new InvalidOperationException();
                return this;
            }
        }
        public FakeRange Range { get { return doc.Range(doc.EquationStart, doc.EquationEnd); } }
    }

    public sealed class FakeRange
    {
        private readonly FakeDocument doc;
        public int Start, End;
        public FakeRange(FakeDocument doc, int start, int end)
        {
            this.doc = doc;
            Start = start;
            End = end;
        }

        public Collection Information { get { return doc.Special; } }
        public Collection Fields = new Collection(), ContentControls = new Collection(), Revisions = new Collection(),
            InlineShapes = new Collection(), Hyperlinks = new Collection(), Comments = new Collection(), Bookmarks = new Collection();
        public string Text { get { return doc.Text.Substring(Start, End - Start); } }
        public FakeMaths OMaths { get { return new FakeMaths(doc, Start, End); } }
        public FakeFont Font { get { return doc.Font; } }
        public int HighlightColorIndex;
        public string WordOpenXML
        {
            get
            {
                if (OMaths.Count == 1) return doc.Package;
                XNamespace p = EquationXml.P, w = EquationXml.W;
                var run = new XElement(w + "r",
                    new XElement(w + "rPr", new XElement(w + "rStyle", new XAttribute(w + "val", doc.RunStyle))),
                    new XElement(w + "t", Text));
                return new XElement(p + "package", new XAttribute("nonce", Guid.NewGuid()),
                    new XElement(p + "part", new XAttribute(p + "name", "/word/document.xml"),
                        new XElement(p + "xmlData", new XElement(w + "document",
                            new XElement(w + "body", new XElement(w + "p", run)))))).ToString(SaveOptions.DisableFormatting);
            }
        }

        public void Select()
        {
            doc.Window.Selection.Range = this;
            doc.Window.Selection.Type = Start == End ? 1 : 2;
        }

        public void InsertXML(string package)
        {
            if (doc.Failure == "before") throw new InvalidOperationException("private document information");
            if (doc.Failure == "dirty-only") { doc.Saved = false; throw new InvalidOperationException(); }
            string xml = EquationXml.Extract(package);
            string body = "[" + String.Concat(XElement.Parse(xml).Descendants(EquationXml.M + "t").Select(t => t.Value)) + "]";
            doc.Before = doc.Text;
            doc.Writes++;
            doc.Text = doc.Text.Substring(0, Start) + body + doc.Text.Substring(End);
            if (doc.Failure != "not-math")
            {
                doc.Package = package;
                doc.EquationStart = Start;
                doc.EquationEnd = Start + body.Length;
            }
            End = Start;
        }
    }
}
