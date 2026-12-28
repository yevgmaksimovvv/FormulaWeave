using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace FormulaWeave.Word
{
    internal sealed class BatchState
    {
        internal readonly BatchSource Source;
        internal readonly int Length, Start, End, SelectionType;
        internal readonly bool Saved;
        internal readonly string TextHash, Name, SelectionAppearance;
        internal readonly BatchEntry Selected;
        internal readonly NumberBook Numbers;
        internal readonly string NumberError, AddError, LinkError;

        internal static string Label(string name)
        {
            // Use Document.Name only. Refuse paths, URLs, control characters
            // and direction overrides rather than trying to strip a prefix.
            if (String.IsNullOrWhiteSpace(name) || name.Length > 255 || name == "." || name == ".." ||
                name.IndexOfAny(new[] {'/', '\\', ':', '*', '?', '"', '<', '>', '|'}) >= 0 ||
                Regex.IsMatch(name, @"[\p{Cc}\p{Cf}]|%(?:25)*(?:2[fF]|5[cC]|3[aA])")) return "Документ Word";
            return name;
        }

        internal static string Appearance(object value, int? alignment = null)
        {
            dynamic span = value, font = span.Font;
            return BatchRules.Hash(String.Join("\u001F", new object[] { font.Name, font.Size, font.Color,
                font.Bold, font.Italic, font.Underline, font.Hidden, font.StrikeThrough, font.DoubleStrikeThrough,
                font.Subscript, font.Superscript, font.SmallCaps, font.AllCaps, span.HighlightColorIndex,
                alignment ?? (int)span.ParagraphFormat.Alignment }));
        }

        internal static void Writable(object document, object window)
        {
            dynamic doc = document;
            BatchRules.Require(!(bool)doc.ReadOnly && (int)doc.ProtectionType == -1 && !(bool)doc.TrackRevisions &&
                (int)doc.Signatures.Count == 0 && (int)doc.Revisions.Count == 0, BatchRules.Protected);
            BatchRules.Require(!(bool)((dynamic)window).View.ShowFieldCodes,
                "Отключите показ кодов полей Word и обновите список.");
        }

        // COM-only checks. Do not fetch XML from between StartCustomRecord
        // and EndCustomRecord, even when revalidating a target.
        internal void CheckSelection(object document, object window)
        {
            dynamic doc = document;
            Writable(document, window);
            BatchRules.Require(Label((string)doc.Name) == Name && (bool)doc.Saved == Saved &&
                (int)doc.Content.End == Length && (int)doc.OMaths.Count == Source.Items.Count &&
                BatchRules.Hash((string)doc.Content.Text) == TextHash, BatchRules.Stale);
            dynamic cursor = ((dynamic)window).Selection;
            BatchRules.Require((int)cursor.Type == SelectionType && (int)cursor.StoryType == 1 &&
                Appearance((object)cursor.Range) == SelectionAppearance &&
                (int)cursor.Range.Start == Start && (int)cursor.Range.End == End, BatchRules.Stale);
        }

        internal BatchState(object document, object window, Func<object, string> readXml,
            BatchPlan expected = null, bool selection = true)
        {
            dynamic doc = document;
            dynamic view = window;
            Writable(document, window);
            Name = Label((string)doc.Name);
            if (selection)
            {
                dynamic cursor = view.Selection;
                SelectionType = (int)cursor.Type;
                BatchRules.Require((int)cursor.StoryType == 1 && (SelectionType == 1 || SelectionType == 2),
                    "Поставьте курсор в основной части документа Word.");
                Start = (int)cursor.Range.Start;
                End = (int)cursor.Range.End;
                SelectionAppearance = Appearance((object)cursor.Range);
            }
            dynamic content = doc.Content;
            Length = (int)content.End;
            BatchRules.Require(Length > 0 && Length <= 500000, BatchRules.TooLarge);
            Saved = (bool)doc.Saved;
            TextHash = BatchRules.Hash((string)content.Text);
            Source = BatchSource.Parse(readXml((object)content), expected);
            BatchRules.Require(Source.FieldRisk.Length == 0, Source.FieldRisk);
            dynamic equations = doc.OMaths;
            BatchRules.Require((int)equations.Count == Source.Items.Count, BatchRules.Inconsistent);
            int previous = 0;
            foreach (var item in Source.Items)
            {
                dynamic equation = equations[item.Ordinal];
                dynamic range = equation.Range;
                item.Start = (int)range.Start;
                item.End = (int)range.End;
                BatchRules.Require(item.Start >= previous && item.End > item.Start && item.End < Length &&
                    (int)range.StoryType == 1, BatchRules.Inconsistent);
                previous = item.End;
                if ((int)range.Font.Hidden != 0) item.Omit(BatchRules.Restricted);
                if (item.Display != ((int)equation.Type == 0)) item.CanNumber = false;
                if (selection && ((Start == item.Start && End == item.End) ||
                    (Start == End && Start > item.Start && Start < item.End))) Selected = item;
            }
            NumberError = "";
            try { Numbers = NumberBook.Read(document, Source); }
            catch (ToolError error) { NumberError = error.Message; }
            catch (Exception) { NumberError = NumberBook.Invalid; }
            if (!selection) return;
            AddError = NumberError.Length != 0 ? NumberError : NumberPosition(document, Selected);
            LinkError = NumberError.Length != 0 ? NumberError : LinkPosition(document);
            CheckSelection(document, window);
        }

        internal bool Same(BatchState other)
        {
            return Length == other.Length && TextHash == other.TextHash && Saved == other.Saved &&
                Name == other.Name && SelectionAppearance == other.SelectionAppearance &&
                Start == other.Start && End == other.End && SelectionType == other.SelectionType &&
                Source.Stamp == other.Source.Stamp && Source.Styles == other.Source.Styles &&
                Source.Items.Count == other.Source.Items.Count &&
                Source.Items.Zip(other.Source.Items, (a, b) => a.Start == b.Start && a.End == b.End &&
                    a.Omml == b.Omml && a.Display == b.Display && a.SectionId == b.SectionId).All(match => match);
        }

        internal static bool Safe(object value)
        {
            dynamic range = value;
            return (int)range.StoryType == 1 && (int)range.Font.Hidden == 0 &&
                !(bool)range.Information[44] && !(bool)range.Information[45] && !(bool)range.Information[46] &&
                (int)range.Fields.Count == 0 && (int)range.ContentControls.Count == 0 &&
                (int)range.Revisions.Count == 0 && (int)range.InlineShapes.Count == 0 &&
                (int)range.Comments.Count == 0 && (int)range.Hyperlinks.Count == 0 &&
                (int)range.Bookmarks.Count == 0;
        }

        internal string LinkPosition(object document)
        {
            if (Start != End || Start < 0 || End >= Length || Source.Items.Any(i => i.Start <= Start && Start <= i.End))
                return NumberBook.Caret;
            dynamic doc = document;
            dynamic point = doc.Range(Start, Start);
            if (Source.HasHiddenRows && (bool)point.Information[12]) return BatchRules.Restricted;
            if (!Safe((object)point) || (int)point.OMaths.Count != 0 || (int)point.Paragraphs[1].OutlineLevel != 10 ||
                Numbers.Touches(Start)) return NumberBook.Caret;
            return "";
        }

        internal static string NumberPosition(object document, BatchEntry item)
        {
            if (item == null) return NumberBook.Select;
            if (item.Omml == null || item.Reason.Length != 0) return BatchRules.Restricted;
            if (!item.CanNumber || item.Number != null) return NumberBook.Duplicate;
            dynamic doc = document;
            dynamic range = doc.OMaths[item.Ordinal].Range;
            dynamic paragraph = range.Paragraphs[1];
            if (!Safe((object)range) || !Safe((object)doc.Range(item.End, item.End)) ||
                (int)paragraph.OutlineLevel != 10) return BatchRules.Restricted;
            int stop = (int)paragraph.Range.End;
            if (item.Display)
            {
                if (item.Table != 0 || (int)paragraph.Range.Start != item.Start || stop != item.End + 1 ||
                    (int)paragraph.Range.ListFormat.ListType != 0 || !Safe((object)paragraph.Range) ||
                    (bool)paragraph.Range.Style.AutomaticallyUpdate || (bool)doc.Styles[-1].AutomaticallyUpdate)
                    return "Для отдельной формулы нужен свободный абзац без таблицы, списка и автообновления стиля.";
            }
            else
            {
                string rest = (string)doc.Range(item.End, stop).Text;
                if (!Regex.IsMatch(rest ?? "", @"\A[ \t\u00a0.,:;!?…]*\r?\a?\z"))
                    return "После формулы уже есть текст или номер. Выберите формулу в конце абзаца.";
            }
            return "";
        }

        internal object Response(string id, string token)
        {
            var numbered = Numbers == null ? new NumberMark[0] : Numbers.Equations;
            return new {
                id = id, ok = true, token = token, name = Name, items = Source.Items.Select(i => i.Public()).ToArray(),
                fields = Source.FieldCount, pictures = Source.Pictures, embedded = Source.Embedded,
                numbering = new {
                    scheme = Numbers == null ? NumberScheme.Default : Numbers.Plan.Scheme.Key,
                    schemeError = Numbers == null ? "" : Numbers.Plan.Error,
                    conflicts = Numbers == null ? new string[0] : NumberScheme.Keys.Where(key =>
                        Numbers.Conflicts(Source, NumberScheme.Parse(key))).ToArray(),
                    selected = Selected == null ? null : Selected.Id,
                    placement = Selected == null ? null : Selected.Display ? "below" : "inline",
                    addError = AddError, linkError = LinkError, updateError = NumberError,
                    stale = Numbers == null ? 0 : Numbers.Stale,
                    references = Numbers == null ? 0 : Numbers.References,
                    targets = numbered.Select(n => new {
                        target = Source.Items[n.Ordinal - 1].Id, number = n.Current, expected = n.Expected
                    }).ToArray()
                }
            };
        }
    }

    internal sealed class BatchRange
    {
        private readonly object range;
        private readonly BatchSlot slot;
        private readonly string original;
        internal readonly string Appearance;
        internal readonly int Start, End;

        private static int FunctionType(string shape)
        {
            switch (shape)
            {
                case "f": return 7;
                case "rad": return 16;
                case "nary": return 13;
                case "sPre": return 15;
                case "sSub": return 17;
                case "sSubSup": return 18;
                case "sSup": return 19;
                default: throw new ToolError(BatchRules.Ambiguous);
            }
        }

        private static object Argument(object parent, BatchStep step)
        {
            dynamic functions = ((dynamic)parent).Functions;
            int count = (int)functions.Count;
            BatchRules.Require(count <= 512, BatchRules.Ambiguous);
            var siblings = new List<object>();
            for (int i = 1; i <= count; ++i)
            {
                dynamic f = functions[i];
                if ((int)f.Type == FunctionType(step.Shape)) siblings.Add(f);
            }
            BatchRules.Require(siblings.Count == step.Count, BatchRules.Ambiguous);
            dynamic function = siblings[step.Index];
            switch (step.Shape)
            {
                case "f": return step.Child == "num" ? function.Frac.Num : function.Frac.Den;
                case "rad": return step.Child == "deg" ? function.Rad.Deg : function.Rad.E;
                case "nary": return step.Child == "sub" ? function.Nary.Sub :
                    step.Child == "sup" ? function.Nary.Sup : function.Nary.E;
                case "sPre": return step.Child == "sub" ? function.ScrPre.Sub :
                    step.Child == "sup" ? function.ScrPre.Sup : function.ScrPre.E;
                case "sSub": return step.Child == "sub" ? function.ScrSub.Sub : function.ScrSub.E;
                case "sSup": return step.Child == "sup" ? function.ScrSup.Sup : function.ScrSup.E;
                case "sSubSup": return step.Child == "sub" ? function.ScrSubSup.Sub :
                    step.Child == "sup" ? function.ScrSubSup.Sup : function.ScrSubSup.E;
                default: throw new ToolError(BatchRules.Ambiguous);
            }
        }

        internal static bool Matches(string displayed, string source)
        {
            if (!BatchRules.Symbol(source)) return false;
            if (displayed == source) return true;
            if (displayed == null || displayed.Length != 2 || !Char.IsSurrogatePair(displayed, 0)) return false;
            int code = Char.ConvertToUtf32(displayed, 0);
            return code >= 0x1D400 && code <= 0x1D7FF && displayed.Normalize(NormalizationForm.FormKC) == source;
        }

        internal static object Equation(object document, BatchEntry item, Func<object, string> readXml)
        {
            BatchRules.Require(item != null && item.Omml != null, BatchRules.Restricted);
            dynamic equation = ((dynamic)document).OMaths[item.Ordinal];
            dynamic range = equation.Range;
            BatchRules.Require((int)range.Start == item.Start && (int)range.End == item.End &&
                BatchState.Safe((object)range), BatchRules.Restricted);
            var individual = BatchSource.Parse(readXml((object)range));
            BatchRules.Require(individual.Items.Count == 1 && individual.Items[0].Omml == item.Omml,
                BatchRules.Ambiguous);
            return equation;
        }

        private BatchRange(object equation, BatchEntry entry, BatchSlot pick)
        {
            slot = pick;
            object current = equation;
            foreach (var step in pick.Path) current = Argument(current, step);
            dynamic span = ((dynamic)current).Range.Duplicate;
            Start = (int)span.Start;
            End = (int)span.End;
            original = (string)span.Text;
            Appearance = BatchState.Appearance((object)span);
            BatchRules.Require(Start >= entry.Start && Start < End && End <= entry.End &&
                Matches(original, pick.Value) && (int)span.Characters.Count == 1 &&
                (string)span.Characters[1].Text == original && BatchState.Safe((object)span), BatchRules.Ambiguous);
            range = span;
        }

        internal static BatchRange[] Resolve(object document, BatchState state, BatchPlan plan, Func<object, string> readXml)
        {
            var ranges = new List<BatchRange>();
            foreach (var group in plan.Picks.GroupBy(p => p.Ordinal))
            {
                var item = state.Source.Items[group.Key - 1];
                var equation = Equation(document, item, readXml);
                foreach (var pick in group)
                {
                    BatchRules.Require(item.Slots.Any(s => s.Key == pick.Key && s.Role == pick.Role &&
                        s.Value == pick.Value && s.Leaf == pick.Leaf), BatchRules.Stale);
                    ranges.Add(new BatchRange(equation, item, pick));
                }
            }
            var ordered = ranges.OrderByDescending(r => r.Start).ToArray();
            for (int i = 1; i < ordered.Length; ++i)
                BatchRules.Require(ordered[i].End <= ordered[i - 1].Start, BatchRules.Ambiguous);
            return ordered;
        }

        private object CheckedCharacter(object span)
        {
            dynamic current = span;
            BatchRules.Require((int)current.Start == Start && (int)current.End == End &&
                (string)current.Text == original && BatchState.Safe(span) &&
                BatchState.Appearance(span) == Appearance && (int)current.Characters.Count == 1, BatchRules.Stale);
            dynamic character = current.Characters[1];
            BatchRules.Require((int)character.Start == Start && (int)character.End == End &&
                (string)character.Text == original && BatchState.Safe((object)character), BatchRules.Stale);
            return character;
        }

        internal void Verify() { CheckedCharacter(range); }

        private object CurrentSpan(object equation)
        {
            object current = equation;
            foreach (var step in slot.Path) current = Argument(current, step);
            return ((dynamic)current).Range;
        }

        internal void Replace(object document, string text, BatchProof proof, BatchWrite write)
        {
            var equation = proof.Equation(slot.Ordinal);
            object character = null;
            write(delegate {
                object current = equation.Check(document);
                character = CheckedCharacter(CurrentSpan(current));
            }, () => ((dynamic)character).Text = text, delegate {
                // Check the resolved character again without a second OMath
                // traversal after the final ownership check.
                character = CheckedCharacter(range);
            });
            // A Word Range can collapse after a setter. Resolve the same
            // structural path again, including its newly displayed width.
            dynamic changed = CurrentSpan((object)((dynamic)document).OMaths[slot.Ordinal]);
            string actual = (string)changed.Text;
            int end = (int)changed.End;
            BatchRules.Require((int)changed.Start == Start && end > Start && Matches(actual, text) &&
                (int)changed.Characters.Count == 1 && BatchState.Safe((object)changed), BatchRules.Inconsistent);
            equation.Replaced(document, End, end, original, actual);
        }
    }
}
