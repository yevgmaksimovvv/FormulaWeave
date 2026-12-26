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
        internal readonly string TextHash;
        internal readonly BatchEntry Selected;
        internal readonly NumberBook Numbers;
        internal readonly string NumberError, AddError, LinkError;

        internal BatchState(object document, object window, BatchPlan expected = null, bool selection = true)
        {
            dynamic doc = document;
            dynamic view = window;
            BatchRules.Require(!(bool)doc.ReadOnly && (int)doc.ProtectionType == -1 && !(bool)doc.TrackRevisions &&
                (int)doc.Signatures.Count == 0 && (int)doc.Revisions.Count == 0, BatchRules.Protected);
            BatchRules.Require(!(bool)view.View.ShowFieldCodes, "Отключите показ кодов полей Word и обновите список.");
            if (selection)
            {
                dynamic cursor = view.Selection;
                SelectionType = (int)cursor.Type;
                BatchRules.Require((int)cursor.StoryType == 1 && (SelectionType == 1 || SelectionType == 2),
                    "Поставьте курсор в основной части документа Word.");
                Start = (int)cursor.Range.Start;
                End = (int)cursor.Range.End;
            }
            dynamic content = doc.Content;
            Length = (int)content.End;
            BatchRules.Require(Length > 0 && Length <= 500000, BatchRules.TooLarge);
            Saved = (bool)doc.Saved;
            TextHash = BatchRules.Hash((string)content.Text);
            Source = BatchSource.Parse((string)content.WordOpenXML, expected);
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
        }

        internal bool Same(BatchState other)
        {
            return Length == other.Length && TextHash == other.TextHash && Saved == other.Saved &&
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

        private string LinkPosition(object document)
        {
            if (Start != End || Start < 0 || End >= Length || Source.Items.Any(i => i.Start <= Start && Start <= i.End))
                return NumberBook.Caret;
            dynamic doc = document;
            dynamic point = doc.Range(Start, Start);
            if (!Safe((object)point) || (int)point.OMaths.Count != 0 || (int)point.Paragraphs[1].OutlineLevel != 10 ||
                Numbers.Touches(Start)) return NumberBook.Caret;
            return "";
        }

        private static string NumberPosition(object document, BatchEntry item)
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
                id = id, ok = true, token = token, items = Source.Items.Select(i => i.Public()).ToArray(),
                fields = Source.FieldCount, pictures = Source.Pictures, embedded = Source.Embedded,
                numbering = new {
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
        private readonly string original;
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

        internal static object Equation(object document, BatchEntry item)
        {
            BatchRules.Require(item != null && item.Omml != null, BatchRules.Restricted);
            dynamic equation = ((dynamic)document).OMaths[item.Ordinal];
            dynamic range = equation.Range;
            BatchRules.Require((int)range.Start == item.Start && (int)range.End == item.End &&
                BatchState.Safe((object)range), BatchRules.Restricted);
            var individual = BatchSource.Parse((string)range.WordOpenXML);
            BatchRules.Require(individual.Items.Count == 1 && individual.Items[0].Omml == item.Omml,
                BatchRules.Ambiguous);
            return equation;
        }

        private BatchRange(object equation, BatchEntry entry, BatchSlot pick)
        {
            object current = equation;
            foreach (var step in pick.Path) current = Argument(current, step);
            dynamic span = ((dynamic)current).Range.Duplicate;
            Start = (int)span.Start;
            End = (int)span.End;
            original = (string)span.Text;
            BatchRules.Require(Start >= entry.Start && Start < End && End <= entry.End &&
                Matches(original, pick.Value) && (int)span.Characters.Count == 1 &&
                (string)span.Characters[1].Text == original && BatchState.Safe((object)span), BatchRules.Ambiguous);
            range = span;
        }

        internal static BatchRange[] Resolve(object document, BatchState state, BatchPlan plan)
        {
            var ranges = new List<BatchRange>();
            foreach (var group in plan.Picks.GroupBy(p => p.Ordinal))
            {
                var item = state.Source.Items[group.Key - 1];
                var equation = Equation(document, item);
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

        internal void Replace(string text)
        {
            dynamic current = range;
            BatchRules.Require((int)current.Start == Start && (int)current.End == End &&
                (string)current.Text == original && BatchState.Safe(range), BatchRules.Stale);
            current.Characters[1].Text = text;
        }
    }
}
