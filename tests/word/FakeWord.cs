using System;
using System.Collections.Generic;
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
        public FakeWindow ActivePane { get { return this; } }
        public int Returns;
        public void Activate() { Returns++; }
        public readonly FakeDocument Document;
        public FakeWindow(FakeDocument document)
        {
            Document = document;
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
        private string recordName;
        public Action OnNameRead { get; set; }
        public string CustomRecordName
        {
            get
            {
                if (OnNameRead != null) OnNameRead();
                return recordName;
            }
            set { recordName = value; }
        }
        public Action OnStart, OnEnd;
        public int CustomRecordLevel { get; set; }
        public void StartCustomRecord(string name)
        {
            Starts++;
            CustomRecordName = name;
            CustomRecordLevel = 1;
            IsRecordingCustomRecord = true;
            if (OnStart != null) OnStart();
        }
        public void EndCustomRecord()
        {
            Ends++;
            IsRecordingCustomRecord = false;
            CustomRecordName = null;
            CustomRecordLevel = 0;
            if (OnEnd != null) OnEnd();
        }
    }

    public sealed class FakeParagraphFormat { public int Alignment; }

    public sealed class FakeFont
    {
        public string Name = "Cambria Math";
        public int Size = 11, Color, Bold, Italic, Underline, Hidden;
        public int StrikeThrough, DoubleStrikeThrough, Subscript, Superscript, SmallCaps, AllCaps;
    }

    public sealed class FakeDocument
    {
        public FakeWindow Window;
        public string Name = "same.docx";
        public string FullName = @"C:\A\same.docx";
        public int[] Examples;
        public string Text = "Head | Tail\r", Package, Failure;
        private readonly Stack<Action> history = new Stack<Action>(), future = new Stack<Action>();
        public int HistoryDepth { get { return history.Count; } }
        public bool RefuseUndo, IgnoreUndo, FailNextCapture;
        public Action OnReadXml, OnWrite;
        public Func<FakeFunctions> NativeFunctions;
        public int StructureReads;
        public string RunStyle = "reference";
        public FakeFont Font = new FakeFont();
        public int EquationStart = -1, EquationEnd = -1, Writes, Undos, Alignment;
        public bool ReadOnly, TrackRevisions, Saved;
        public int ProtectionType = -1;
        public Collection Special = new Collection();
        public FakeRange Content { get { return Range(0, Text.Length); } }
        public FakeRange Range(int start, int end) { return new FakeRange(this, start, end); }

        private Action Snapshot()
        {
            string text = Text, package = Package;
            int begin = EquationStart, end = EquationEnd, align = Alignment, color = Font.Color;
            bool saved = Saved;
            return delegate {
                Text = text;
                Package = package;
                EquationStart = begin;
                EquationEnd = end;
                Saved = saved;
                Alignment = align;
                Font.Color = color;
            };
        }

        public void Record()
        {
            history.Push(Snapshot());
            future.Clear();
        }

        public bool Undo(int steps)
        {
            Undos++;
            if (steps != 1 || history.Count == 0) throw new InvalidOperationException();
            if (RefuseUndo) return false;
            if (!IgnoreUndo)
            {
                future.Push(Snapshot());
                history.Pop()();
            }
            return true;
        }

        public bool Redo(int steps)
        {
            if (steps != 1 || future.Count == 0) throw new InvalidOperationException();
            history.Push(Snapshot());
            future.Pop()();
            return true;
        }
    }

    public sealed class FakeMaths
    {
        private readonly FakeDocument doc;
        public int Count;
        private int[] hits;
        private int? position;
        public FakeMaths(FakeDocument doc, int start, int end)
        {
            this.doc = doc;
            if (doc.Examples != null)
            {
                var found = new List<int>();
                foreach (int i in doc.Examples)
                    if (start <= i + 3 && end >= i) found.Add(i);
                hits = found.ToArray();
                Count = hits.Length;
                return;
            }
            Count = doc.Package != null && start <= doc.EquationEnd && end >= doc.EquationStart ? 1 : 0;
        }
        public FakeMaths this[int index]
        {
            get
            {
                if (hits != null)
                {
                    if (index < 1 || index > hits.Length) throw new InvalidOperationException();
                    var item = new FakeMaths(doc, hits[index - 1], hits[index - 1] + 3);
                    item.position = hits[index - 1];
                    return item;
                }
                if (index != 1 || Count != 1) throw new InvalidOperationException();
                return this;
            }
        }
        public FakeRange Range { get { return position.HasValue ? doc.Range(position.Value, position.Value + 3)
                : doc.Range(doc.EquationStart, doc.EquationEnd); } }
        public FakeFunctions Functions
        {
            get
            {
                doc.StructureReads++;
                if (doc.NativeFunctions != null) return doc.NativeFunctions();
                var root = XElement.Parse(EquationXml.Extract(doc.Package));
                return FakeFunctions.From(doc, root, doc.EquationStart, doc.EquationEnd);
            }
        }
    }

    // У модели исходная запись OMML меняется независимо от видимой строки.
    // .Functions отражает состояние на момент обращения, не вызывает WordOpenXML.
    public sealed class FakeFunctions
    {
        public readonly List<FakeNode> Items = new List<FakeNode>();
        public int Count { get { return Items.Count; } }
        public FakeNode this[int index] { get { return Items[index - 1]; } }

        internal static FakeFunctions From(FakeDocument doc, XElement root, int start, int end)
        {
            var result = new FakeFunctions();
            foreach (var child in root.Elements())
            {
                string kind = child.Name.LocalName;
                int type = kind == "f" ? 7 : kind == "sSup" ? 19 : kind == "sSub" ? 17 : 20;
                var node = new FakeNode { Type = type, Range = doc.Range(start, end) };
                result.Items.Add(node);
                if (type == 7)
                {
                    var value = child.Elements(EquationXml.M + "fPr").Elements(EquationXml.M + "type").FirstOrDefault();
                    string style = value == null ? "bar" : (string)value.Attribute(EquationXml.M + "val");
                    node.Frac.Type = Array.IndexOf(new[] { "bar", "skw", "lin", "noBar" }, style);
                }
                if (type == 20) continue;
                int from = start;
                foreach (var argument in child.Elements().Where(e => !e.Name.LocalName.EndsWith("Pr")))
                {
                    int width = argument.Descendants(EquationXml.M + "t").Sum(t => t.Value.Length);
                    int to = Math.Min(end, from + Math.Min(width, Math.Max(0, end - start - 1)));
                    node.Fields.Items.Add(new FakeNode {
                        Range = doc.Range(from, to), Functions = From(doc, argument, from, to)
                    });
                    from = to;
                }
            }
            return result;
        }
    }

    public sealed class FakeFraction { public int Type; }

    public sealed class FakeNode
    {
        public int Type;
        public readonly FakeFraction Frac = new FakeFraction();
        public FakeRange Range;
        public FakeFunctions Functions;
        public FakeFunctions Fields = new FakeFunctions();
        public FakeFunctions Args
        {
            get
            {
                if (Type == 20 || Type == 21 || Type == 22) throw new InvalidOperationException("text Args");
                return Fields;
            }
        }
    }

    public sealed class FakeRange
    {
        private readonly FakeDocument doc;
        public int Start, End;
        public int StoryType = 1;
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
        public FakeParagraphFormat ParagraphFormat { get { return new FakeParagraphFormat { Alignment = doc.Alignment }; } }
        public string WordOpenXML
        {
            get
            {
                if (doc.OnReadXml != null) doc.OnReadXml();
                if (doc.FailNextCapture)
                {
                    doc.FailNextCapture = false;
                    throw new InvalidOperationException("private document information");
                }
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
            if (doc.Failure == "select") throw new InvalidOperationException();
            if (doc.Failure == "capture") doc.FailNextCapture = true;
            doc.Window.Selection.Range = this;
            doc.Window.Selection.Type = Start == End ? 1 : 2;
        }

        public void InsertXML(string package)
        {
            if (doc.Failure == "before") throw new InvalidOperationException("private document information");
            if (doc.Failure == "dirty-only") { doc.Saved = false; throw new InvalidOperationException(); }
            if (doc.Failure == "silent-noop") return;
            if (doc.Failure == "wrong") package = package.Replace(">z+1<", ">q+1<");
            if (doc.Failure == "wrong-color") package = package.Replace("245BBC", "FF0000");
            if (doc.Failure == "normalize-asterisk") package = package.Replace('∗', '*');
            if (doc.Failure == "force-asterisk") package = package.Replace('*', '∗').Replace('⋆', '*')
                .Replace(">∗<", ">*<");
            if (doc.Failure == "normalized")
            {
                var formatted = XElement.Parse(package);
                XNamespace m = EquationXml.M, w = EquationXml.W;
                foreach (var run in formatted.Descendants(m + "r"))
                {
                    var props = run.Element(w + "rPr");
                    if (props == null) run.AddFirst(props = new XElement(w + "rPr"));
                    props.AddFirst(new XElement(w + "rFonts", new XAttribute(w + "ascii", "Cambria Math")));
                    var text = run.Element(m + "t");
                    text.Value = text.Value.Replace('−', '-');
                }
                package = formatted.ToString(SaveOptions.DisableFormatting);
            }
            string xml = EquationXml.Extract(package);
            string body = "[" + String.Concat(XElement.Parse(xml).Descendants(EquationXml.M + "t").Select(t => t.Value)) + "]";
            string newText = doc.Text.Substring(0, Start) + body + doc.Text.Substring(End);
            if (doc.Failure != "not-math" || doc.Text != newText) doc.Record();
            doc.Writes++;
            doc.Text = newText;
            if (doc.Failure != "not-math")
            {
                doc.Package = package;
                doc.EquationStart = Start;
                doc.EquationEnd = Start + body.Length;
            }
            End = Start;
            if (doc.OnWrite != null) doc.OnWrite();
            if (doc.Failure == "after") throw new InvalidOperationException("private document information");
        }
    }
}
