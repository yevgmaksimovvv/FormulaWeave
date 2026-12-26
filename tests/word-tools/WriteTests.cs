using System;
using System.Collections.Generic;
using System.Text;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        // Model re-entry between two COM mutations. Keep the native position
        // and the displayed mathematical character separate from the OMML.
        internal abstract class WritePage
        {
            public WritePage ActiveDocument { get { return this; } }
            public object ActiveWindow { get; private set; }
            public One Documents { get { return new One(this); } }
            public SimUndo UndoRecord = new SimUndo();
            public string Name { get { return "Модель.docx"; } }
            public int ProtectionType = -1;
            public bool ReadOnly { get { return false; } }
            public bool Saved { get { return false; } }
            public bool TrackRevisions { get { return false; } }
            public One Revisions { get { return new One(null); } }
            public One Signatures { get { return Revisions; } }
            public virtual object Bookmarks { get { return Revisions; } }
            public virtual object Fields { get { return Revisions; } }
            public abstract object OMaths { get; }
            internal abstract string Raw { get; }
            internal abstract string Xml(WriteSpan span);
            internal virtual string Read(WriteSpan span) { return Raw.Substring(span.Start, span.End - span.Start); }
            internal virtual void Change(WriteSpan span, string value) { throw new InvalidOperationException(); }
            internal virtual void Insert(WriteSpan span, string value) { throw new InvalidOperationException(); }
            internal virtual void DisplayEdit(WriteSpan span, string key, int value) { throw new InvalidOperationException(); }
            internal virtual WriteSpan ParagraphAt(int start) { return Content; }
            internal virtual int Alignment(int start) { return 0; }
            internal virtual One Inside(WriteSpan span) { return Revisions; }
            public WriteSpan Content { get { return Range(0, Raw.Length); } }
            public WriteSpan Range(int start, int end) { return new WriteSpan(this, start, end); }
            public int Undos { get; private set; }
            public bool Undo(int n) { Undos++; return false; }
            internal bool SerializedInRecord;
            internal int ControlAt = -1;

            internal void Select(int from, int to)
            {
                ActiveWindow = new { Document = this, View = new { ShowFieldCodes = false },
                    Selection = new { Type = from == to ? 1 : 2, StoryType = 1, Range = Range(from, to) } };
            }

            internal object RatioAt(int start, int upper, int lower, int type = 0, bool swap = false, bool display = false)
            {
                int middle = start + upper + 1;
                var span = Range(start, middle + lower);
                var a = new { Range = Range(start, middle - 1), Functions = Revisions };
                var b = new { Range = Range(middle, span.End), Functions = Revisions };
                object function = type < 0 ? null : new { Range = span, Type = 7, Args = new Pair(a, b),
                    Frac = new { Type = type, Num = swap ? b : a, Den = swap ? a : b } };
                return new { Type = display ? 0 : 1, Range = span, Functions = new One(function) };
            }

            internal void CheckRecord()
            {
                Assert(UndoRecord.Starts == 1 && UndoRecord.Ends == 1 && !UndoRecord.IsRecordingCustomRecord &&
                    !SerializedInRecord && Undos == 0, "Ожидалась одна группа без чтения разметки и автоматической отмены.");
            }
        }

        internal sealed partial class WriteSpan
        {
            private readonly WritePage page;
            public int Start, End;
            internal WriteSpan(WritePage page, int start, int end)
            {
                this.page = page;
                Start = start;
                End = end;
            }
            public int StoryType { get { return 1; } }
            public int HighlightColorIndex { get { return 0; } }
            public bool[] Information
            {
                get
                {
                    var values = new bool[47];
                    values[46] = Start == page.ControlAt;
                    return values;
                }
            }
            public One Paragraphs { get { return new One(new { OutlineLevel = 10, Range = page.ParagraphAt(Start) }); } }
            public One Revisions { get { return page.Revisions; } }
            public One InlineShapes { get { return Revisions; } }
            public One Hyperlinks { get { return Revisions; } }
            public One Comments { get { return Revisions; } }
            public One Bookmarks { get { return Revisions; } }
            public One ContentControls { get { return Revisions; } }
            public One OMaths { get { return Revisions; } }
            public One Fields { get { return page.Inside(this); } }
            public One Characters { get { return new One(this); } }
            public WriteSpan Duplicate { get { return page.Range(Start, End); } }
            public string WordOpenXML
            {
                get
                {
                    page.SerializedInRecord |= page.UndoRecord.IsRecordingCustomRecord;
                    return page.Xml(this);
                }
            }
            public string Text { get { return page.Read(this); } set { page.Change(this, value); } }
            public void InsertXML(string package) { page.Insert(this, package); }
        }

        internal sealed class Symbols : WritePage
        {
            internal bool Single, Swap;
            internal int Variant;
            internal string Left, Right;
            internal Action Interleave;
            internal readonly List<int> Setters = new List<int>();
            internal override string Raw
            {
                get { return Single ? Left + "/" + Right + "\r" : "p" + (Variant < 0 ? "+" : "/") + Left + "\rq/" + Right + "\r"; }
            }
            public override object OMaths
            {
                get
                {
                    if (Single) return new One(RatioAt(0, Left.Length, Right.Length, Variant, Swap));
                    return new Pair(RatioAt(0, 1, Left.Length, Variant, Swap), RatioAt(3 + Left.Length, 1, Right.Length));
                }
            }
            internal override string Xml(WriteSpan span)
            {
                string a = Left.Normalize(NormalizationForm.FormKC), b = Right.Normalize(NormalizationForm.FormKC);
                if (Single) return Flat(Paragraph(MathXml(Fraction(Run(a), Run(b)))));
                string first = Paragraph(MathXml(Variant < 0 ? Run("p+" + a) : Fraction(Run("p"), Run(a))));
                string second = Paragraph(MathXml(Fraction(Run("q"), Run(b))));
                return Flat(span.Start != 0 ? second : span.End == Raw.Length ? first + second : first);
            }
            internal override void Change(WriteSpan span, string value)
            {
                Assert(UndoRecord.IsRecordingCustomRecord, "Изменение вне группы.");
                Setters.Add(span.Start);
                string shown = value == "τ" ? "𝜏" : value;
                if (span.Start == (Single ? 0 : 2)) Left = shown;
                else Right = shown;
                if (Setters.Count == 1) Interleave();
            }
        }

        private static void TestSymbols()
        {
            foreach (bool same in new[] { false, true })
            foreach (string original in new[] { "T", "𝑇" })
            foreach (string replacement in new[] { "7", "τ" })
            foreach (string interruption in new[] { "", "operator", "noBar", "path", "control", "protected", "reset" })
            {
                var page = new Symbols { Single = same, Left = original, Right = original };
                page.Select(0, 0);
                var client = new Client(page);
                var scan = client.Scan();
                var picks = Picks(scan, null, "T", false);
                Assert(picks.Length == 2, "Ожидались две цели.");
                var prepared = client.Post("prepare", new { token = scan["token"], picks = picks, text = replacement });
                var command = new { plan = prepared["plan"] };
                bool ok = interruption == "";
                int next = same ? 0 : 2;
                page.Interleave = delegate {
                    if (interruption == "operator") page.Variant = -1;
                    if (interruption == "noBar") page.Variant = 3;
                    if (interruption == "path") page.Swap = true;
                    if (interruption == "control") page.ControlAt = next;
                    if (interruption == "protected") page.ProtectionType = 3;
                    if (interruption == "reset") client.Tools.Reset();
                };
                var result = client.Post("apply", command, ok);
                client.Post("apply", command, false);
                Assert(page.Setters.Count == (ok ? 2 : 1) && page.Setters[0] > next &&
                    page.Right.Normalize(NormalizationForm.FormKC) == replacement &&
                    (ok ? page.Left == page.Right && page.Setters[1] == next :
                        page.Left == original && (string)result["error"] == WordRecord.Unknown),
                    "Нарушена проверка следующего диапазона: " + interruption);
                page.CheckRecord();
            }
        }
    }
}
