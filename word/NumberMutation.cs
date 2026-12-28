using System;
using System.Collections.Generic;
using System.Linq;

namespace FormulaWeave.Word
{
    internal sealed partial class NumberBook
    {
        // Do not infer ownership from a bookmark name or an identical REF
        // instruction. Project the authorised ranges through our own writes
        // only, then resolve each field and its equation at those positions.
        internal sealed class Mutation
        {
            private readonly object document;
            private readonly BatchProof proof;
            private readonly BatchState before;
            private readonly NumberPlan plan;
            private readonly Dictionary<string, NumberMark> expected;
            private readonly int position;
            private readonly string name, target, prefix, inserted;
            private readonly bool display;
            private readonly string original;
            private readonly int offset;
            private string suffix = "";
            private int length, fieldCount;
            private BatchWrite write;

            internal Mutation(object document, BatchState before, BatchProof proof, int position,
                bool display, string name, string target, NumberPlan plan)
            {
                this.document = document;
                this.before = before;
                this.proof = proof;
                this.position = position;
                this.display = display;
                this.name = name;
                this.target = target;
                prefix = display ? "\r(" : " (";
                length = before.Length;
                dynamic doc = document;
                fieldCount = (int)doc.Fields.Count;
                if (name != null)
                {
                    original = (string)doc.Content.Text;
                    offset = ((string)doc.Range(0, position).Text ?? "").Length;
                    BatchRules.Require(BatchRules.Hash(original) == before.TextHash && offset <= original.Length, Invalid);
                }
                var book = before.Numbers;
                this.plan = plan;
                var numbers = plan.Labels;
                expected = book.marks.ToDictionary(m => m.Name, m => m.Copy());
                foreach (var mark in expected.Values) mark.Expected = numbers[mark.Target ?? mark.Name];
                inserted = name == null ? null : numbers[target ?? ""];
                foreach (var mark in expected.Values.Where(Realign)) LabelParagraph(mark);
            }

            private void CheckStory()
            {
                dynamic doc = document;
                BatchRules.Require(BatchState.Label((string)doc.Name) == before.Name &&
                    (int)doc.Content.End == length && (int)doc.Fields.Count == fieldCount &&
                    (int)doc.OMaths.Count == before.Source.Items.Count, Invalid);
            }

            private void Shift(int start, int delta)
            {
                if (delta == 0) return;
                length += delta;
                foreach (var mark in expected.Values)
                {
                    if (mark.Start < start) continue;
                    mark.Start += delta;
                    mark.End += delta;
                }
            }

            private object Resolve(NumberMark mark)
            {
                if (mark.IsReference)
                {
                    var number = expected[mark.Target];
                    BatchRules.Require(!number.IsReference, Invalid);
                    Resolve(number);
                }
                else
                {
                    var item = before.Source.Items[mark.Ordinal - 1];
                    proof.Equation(mark.Ordinal).Check(document, mark.Start - 2 - item.End);
                }
                object field;
                var current = ReadMark(document, mark.Name, out field);
                BatchRules.Require(mark.Matches(current), Invalid);
                return field;
            }

            private bool Realign(NumberMark mark)
            {
                return mark.Prefix == "\r(" && plan.Scheme.Alignment != before.Numbers.Plan.Scheme.Alignment &&
                    mark.Alignment != plan.Scheme.Alignment;
            }

            private object LabelParagraph(NumberMark mark)
            {
                CheckStory();
                Resolve(mark);
                dynamic doc = document;
                dynamic label = doc.Range(mark.Start - 1, mark.End + 1);
                dynamic paragraph = label.Paragraphs[1].Range;
                BatchRules.Require(before.Source.Items[mark.Ordinal - 1].Display && Accessible((object)paragraph) &&
                    (int)paragraph.Start == mark.Start - 1 && (int)paragraph.End == mark.End + 2 &&
                    (string)paragraph.Text == "(" + mark.Current + ")\r" && !(bool)paragraph.Style.AutomaticallyUpdate &&
                    (int)paragraph.ListFormat.ListType == 0 && (int)label.Paragraphs[1].OutlineLevel == 10 &&
                    (int)paragraph.Hyperlinks.Count == 0 && (int)paragraph.Font.Hidden == 0, Invalid);
                return label;
            }

            private void ChangeCode(NumberMark mark, string code)
            {
                string instruction = " " + code + " ";
                object field = null;
                write(delegate {
                    CheckStory();
                    field = Resolve(mark);
                }, () => ((dynamic)field).Code.Text = instruction);
                // Replacing a field code changes native CPs even when the
                // displayed label has the same width. Accept an eager Word
                // refresh only if it already produced the planned result.
                object ignored;
                var actual = ReadMark(document, mark.Name, out ignored);
                BatchRules.Require(actual.Current == mark.Current || actual.Current == mark.Expected, Invalid);
                int delta = instruction.Length - mark.Instruction.Length + actual.Current.Length - mark.Current.Length;
                Shift(mark.End, delta);
                mark.End += delta;
                mark.Current = actual.Current;
                mark.Instruction = instruction;
                CheckStory();
                Resolve(mark);
            }

            private void Update(NumberMark mark)
            {
                object field = null;
                write(delegate {
                    CheckStory();
                    field = Resolve(mark);
                }, () => ((dynamic)field).Update());
                int delta = mark.Expected.Length - mark.Current.Length;
                Shift(mark.End, delta);
                mark.End += delta;
                mark.Current = mark.Expected;
                CheckStory();
                Resolve(mark);
            }

            private void CheckNewTarget()
            {
                CheckStory();
                dynamic doc = document;
                BatchRules.Require(OwnName(name) && !(bool)doc.Bookmarks.Exists(name) &&
                    (string)doc.Content.Text == original.Insert(offset, suffix), Invalid);
                if (target != null) Resolve(expected[target]);
                else
                {
                    proof.Equation(before.Selected.Ordinal).Check(document);
                    if (display) BatchRules.Require(BatchState.NumberPosition(document, before.Selected) == "", Invalid);
                }
            }

            private object Plain(int from, int to)
            {
                dynamic span = ((dynamic)document).Range(from, to);
                BatchRules.Require((int)span.Start == from && (int)span.End == to &&
                    BatchState.Safe((object)span), BatchRules.Restricted);
                return span;
            }

            private object DisplaySpan()
            {
                int at = position + 1;
                dynamic span = Plain(at, at + 2);
                Plain(at + 1, at + 1);
                dynamic paragraph = span.Paragraphs[1].Range;
                BatchRules.Require((string)span.Text == "()" && (int)span.OMaths.Count == 0 &&
                    (int)paragraph.Start == at && (int)paragraph.End == at + 3 &&
                    BatchState.Safe((object)paragraph) && !(bool)paragraph.Style.AutomaticallyUpdate, Invalid);
                return span;
            }

            private void Format(Action<dynamic> change)
            {
                object label = null;
                write(delegate {
                    CheckNewTarget();
                    label = DisplaySpan();
                }, () => change(label));
            }

            private void DisplayLabel()
            {
                // Inserting even a tab in the display paragraph converts
                // OfficeMath to inline. Create a paragraph after its own mark.
                dynamic doc = document;
                object paragraph = null;
                write(delegate {
                    CheckNewTarget();
                    paragraph = doc.Range(position, position).Paragraphs[1].Range;
                    dynamic area = paragraph;
                    BatchRules.Require((int)area.Start == before.Selected.Start &&
                        (int)area.End == position + 1 && BatchState.Safe(paragraph), Invalid);
                }, () => ((dynamic)paragraph).InsertParagraphAfter());
                int at = position + 1;
                suffix = "\r";
                Shift(at, 1);
                object blank = null;
                write(delegate {
                    CheckNewTarget();
                    blank = Plain(at, at);
                    BatchRules.Require((string)doc.Range(position, at + 1).Text == "\r\r" &&
                        (int)((dynamic)blank).OMaths.Count == 0, Invalid);
                }, () => ((dynamic)blank).InsertBefore("()"));
                suffix = prefix + ")";
                Shift(at, 2);
                Format(label => label.Style = -1); // wdStyleNormal, independent of the following heading
                Format(label => label.ParagraphFormat.Reset());
                Format(label => label.Font.Reset());
                Format(label => label.ParagraphFormat.Alignment = plan.Scheme.Alignment);
                Format(label => label.ParagraphFormat.KeepWithNext = 0);
                Format(label => label.ParagraphFormat.KeepTogether = -1);
                Format(label => label.ParagraphFormat.PageBreakBefore = 0);
                object anchor = null;
                write(delegate {
                    CheckNewTarget();
                    dynamic label = DisplaySpan();
                    BatchRules.Require((int)label.ListFormat.ListType == 0 &&
                        (int)label.Paragraphs[1].OutlineLevel == 10 && (int)label.ParagraphFormat.Alignment == plan.Scheme.Alignment, Invalid);
                    anchor = Plain(position, position);
                }, () => ((dynamic)anchor).ParagraphFormat.KeepWithNext = -1);
            }

            private void InlineLabel()
            {
                object point = null;
                write(delegate {
                    CheckNewTarget();
                    string error = target == null ? BatchState.NumberPosition(document, before.Selected)
                        : before.LinkPosition(document);
                    BatchRules.Require(error == "", error);
                    point = Plain(position, position);
                }, () => ((dynamic)point).InsertXML(SuffixPackage));
                suffix = prefix + ")";
                Shift(position, 3);
            }

            private NumberMark Unmarked(int right, out object field)
            {
                dynamic doc = document;
                int cp = position + 2;
                dynamic span = doc.Range(cp, right);
                BatchRules.Require((int)span.Bookmarks.Count == 0, Invalid);
                var value = ReadField(document, name, (object)span, out field);
                BatchRules.Require(value.Start == cp && value.End == right && value.Prefix == prefix &&
                    value.Target == target, Invalid);
                return value;
            }

            private void Add()
            {
                if (display) DisplayLabel();
                else InlineLabel();

                dynamic doc = document;
                int cp = position + 2;
                string instruction = target == null ? plan.Codes[""] : "REF " + target + " \\h";
                object point = null;
                dynamic created = null;
                write(delegate {
                    CheckNewTarget();
                    dynamic label = display ? DisplaySpan() : Plain(cp - 1, cp + 1);
                    point = Plain(cp, cp);
                    BatchRules.Require((string)doc.Range(position, cp + 1).Text == prefix + ")" &&
                        (int)label.OMaths.Count == 0 && (int)((dynamic)point).OMaths.Count == 0 &&
                        (int)label.Paragraphs[1].OutlineLevel == 10, Invalid);
                    if (display) BatchRules.Require((int)label.ParagraphFormat.Alignment == plan.Scheme.Alignment &&
                        (int)doc.Range(position, position).ParagraphFormat.KeepWithNext == -1, Invalid);
                }, () => created = doc.Fields.Add((dynamic)point, -1, instruction, false));
                int right = (int)created.Result.End + 1;
                BatchRules.Require((int)created.Code.Start == cp + 1 && right > cp, Invalid);
                object field;
                var pending = Unmarked(right, out field);
                BatchRules.Require(pending.Instruction.Trim(' ') == instruction, Invalid);
                suffix = prefix + pending.Current + ")";
                Shift(cp, right - cp);
                fieldCount++;
                write(delegate {
                    CheckNewTarget();
                    BatchRules.Require(pending.Matches(Unmarked(right, out field)), Invalid);
                }, () => ((dynamic)field).Update());

                string value = target == null ? inserted : expected[target].Current;
                suffix = prefix + value + ")";
                int delta = value.Length - pending.Current.Length;
                Shift(right, delta);
                right += delta;
                object scope = null;
                NumberMark added = null;
                write(delegate {
                    CheckNewTarget();
                    added = Unmarked(right, out field);
                    BatchRules.Require(added.Current == value && added.Instruction == pending.Instruction, Invalid);
                    scope = doc.Range(cp, right);
                    BatchRules.Require((int)((dynamic)scope).Start == cp && (int)((dynamic)scope).End == right &&
                        Accessible(scope) && (int)((dynamic)scope).Bookmarks.Count == 0, Invalid);
                }, () => doc.Bookmarks.Add(name, (dynamic)scope));
                added.Ordinal = target == null ? before.Selected.Ordinal : 0;
                added.Expected = inserted;
                expected.Add(name, added);
                CheckStory();
                Resolve(added);
            }

            internal void Run(BatchWrite guardedWrite)
            {
                write = guardedWrite;
                if (name != null) Add();
                // A new REF may initially show a stale SEQ. Update the
                // sequence first, then validate and update that same REF.
                foreach (var mark in expected.Values.OrderBy(m => m.IsReference).ThenBy(m => m.Start))
                {
                    if (Realign(mark))
                    {
                        object label = null;
                        string appearance = null;
                        write(delegate {
                            label = LabelParagraph(mark);
                            dynamic field = Resolve(mark);
                            appearance = BatchState.Appearance((object)field.Result, plan.Scheme.Alignment);
                        },
                            () => ((dynamic)label).ParagraphFormat.Alignment = plan.Scheme.Alignment);
                        mark.Alignment = plan.Scheme.Alignment;
                        mark.Appearance = appearance;
                        CheckStory();
                        Resolve(mark);
                    }
                    bool changed = !mark.IsReference && mark.Name != name &&
                        mark.Instruction.Trim(' ') != plan.Codes[mark.Name];
                    if (changed) ChangeCode(mark, plan.Codes[mark.Name]);
                    if (changed || mark.Current != mark.Expected) Update(mark);
                }
            }

            internal void CheckSuccessor(NumberBook next)
            {
                BatchRules.Require(next.marks.Length == expected.Count && next.Plan.Error == "" &&
                    next.Plan.Scheme.Key == plan.Scheme.Key, Invalid);
                foreach (var actual in next.marks)
                {
                    NumberMark mark;
                    BatchRules.Require(expected.TryGetValue(actual.Name, out mark) &&
                        mark.Ordinal == actual.Ordinal && mark.Matches(actual), Invalid);
                }
            }
        }
    }
}
