using System;
using System.Linq;
using System.Text;

namespace FormulaWeave.Word
{
    internal static partial class Tests
    {
        internal sealed partial class WriteSpan
        {
            public object Style
            {
                get { return new { AutomaticallyUpdate = false }; }
                set { page.DisplayEdit(this, "style", (int)value); }
            }
            public object ListFormat { get { return new { ListType = 0 }; } }
            public void InsertParagraphAfter() { page.DisplayEdit(this, "paragraph", 0); }
            public void InsertBefore(string value)
            {
                Assert(value == "()", "Содержимое нового абзаца.");
                page.DisplayEdit(this, "suffix", 0);
            }
            public NativeFormat Font { get { return new NativeFormat(this, true); } }
            public NativeFormat ParagraphFormat { get { return new NativeFormat(this, false); } }

            internal sealed class NativeFormat
            {
                private readonly WriteSpan span;
                private readonly bool font;
                internal NativeFormat(WriteSpan span, bool font) { this.span = span; this.font = font; }
                public string Name { get { return "Cambria Math"; } }
                public int Bold = 0, Italic = 0, Underline = 0, Hidden = 0, Size = 12, Color = 0,
                    StrikeThrough = 0, DoubleStrikeThrough = 0, Subscript = 0, Superscript = 0, SmallCaps = 0, AllCaps = 0;
                public int Alignment
                {
                    get { return span.page.Alignment(span.Start); }
                    set { span.page.DisplayEdit(span, "align", value); }
                }
                public int KeepWithNext
                {
                    get { return ((Labels)span.page).Keep; }
                    set { span.page.DisplayEdit(span, value == 0 ? "detach" : "anchor", value); }
                }
                public int KeepTogether { set { span.page.DisplayEdit(span, "together", value); } }
                public int PageBreakBefore { set { span.page.DisplayEdit(span, "break", value); } }
                public void Reset() { span.page.DisplayEdit(span, font ? "font" : "format", 0); }
            }
        }

        internal sealed partial class Labels
        {
            internal sealed class StyleList
            {
                public object this[int n] { get { return new { AutomaticallyUpdate = n != -1 }; } }
            }
            public StyleList Styles { get { return new StyleList(); } }
            internal readonly bool Below;
            private bool extra;
            private int alignment;
            internal int Keep;

            private void DisplayLayout()
            {
                var story = new StringBuilder(Top + "/T\r");
                xml = Display(Top);
                if (extra)
                {
                    var body = new StringBuilder();
                    AddLabel(story, body, Sequence, Brackets);
                    xml += Paragraph(body.ToString());
                    story.Append('\r');
                }
                raw = story.Append(Context).Append('\r').ToString();
                xml = Flat(xml + Paragraph(Text(Context)));
            }

            internal override WriteSpan ParagraphAt(int from)
            {
                if (!Below) return Content;
                return from <= Position ? Range(0, Position + 1) : Range(Position + 1, Raw.Length - Context.Length - 1);
            }
            internal override int Alignment(int from) { return from > Position ? alignment : 0; }
            internal override void DisplayEdit(WriteSpan span, string key, int value)
            {
                Assert(Below, "Потерян способ размещения номера.");
                if (key == "paragraph")
                {
                    Assert(span.Start == 0 && span.End == Position + 1, "Новый абзац после уравнения.");
                    extra = true;
                }
                else if (key == "anchor")
                {
                    Assert(span.Start == Position && span.Start == span.End && value == -1, "Связь уравнения и номера.");
                    Keep = value;
                }
                else
                {
                    Assert(span.Start == Position + 1 && span.End == span.Start + (Brackets ? 2 : 0) + (Sequence == null ? 0 : Sequence.End - Sequence.At),
                        "Правка затронула соседний абзац.");
                    if (key == "suffix") Brackets = true;
                    if (key == "align") alignment = value;
                }
                Event(key);
            }
        }

        private static void TestDisplayWrites()
        {
            foreach (string step in new[] { "paragraph", "suffix", "style", "format", "font", "align",
                "detach", "together", "break", "anchor" })
            foreach (bool control in new[] { true, false })
            {
                var page = new Labels("below");
                page.Interrupt = key => {
                    if (key != step) return;
                    if (control) page.ControlAt = page.Position + (step == "paragraph" ? 1 : 2);
                    else page.Shape = 3;
                };
                RunLabels(page, "below", false);
                Assert(page.Calls.Last() == step && page.Adds == 0, "После смены цели продолжилось форматирование: " + step);
            }
        }
    }
}
