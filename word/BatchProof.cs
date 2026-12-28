using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace FormulaWeave.Word
{
    internal delegate void BatchWrite(Action validate, Action change, Action finalCheck = null);

    // Every setter must still address the equation inspected at preparation.
    // A replacement may change Word character positions (CPs) by one, even
    // when it is a single letter before and after the edit.
    internal sealed class BatchEquation
    {
        private readonly BatchEntry entry;
        private readonly string shape;
        private readonly List<Tuple<int, int>> shifts = new List<Tuple<int, int>>();
        private string text;
        private int delta;

        internal BatchEquation(object document, BatchEntry item)
        {
            entry = item;
            dynamic equation = ((dynamic)document).OMaths[item.Ordinal];
            shape = Shape((object)equation, 0);
            text = (string)equation.Range.Text;
        }

        internal string Signature { get { return shape + ":" + BatchRules.Hash(text); } }

        private int OriginalPosition(int position)
        {
            for (int i = shifts.Count - 1; i >= 0; --i)
                if (position >= shifts[i].Item1) position -= shifts[i].Item2;
            return position;
        }

        private string Shape(object value, int offset)
        {
            dynamic equation = value;
            dynamic span = equation.Range;
            int start = entry.Start + offset, end = entry.End + offset + delta;
            BatchRules.Require((int)span.Start == start && (int)span.End == end &&
                BatchState.Safe((object)span), BatchRules.Restricted);
            return (int)equation.Type + ":" + BatchState.Appearance((object)span) + ":" +
                EquationStructure.Read(value, start, end, OriginalPosition);
        }

        internal object Check(object document, int offset = 0)
        {
            dynamic equation = ((dynamic)document).OMaths[entry.Ordinal];
            BatchRules.Require(Shape((object)equation, offset) == shape &&
                (string)equation.Range.Text == text, BatchRules.Stale);
            return equation;
        }

        internal void Replaced(object document, int oldEnd, int newEnd, string from, string to)
        {
            // Text inside an equation can contain structural separators, so
            // CPs cannot be used directly as indexes into Range.Text.
            string current = (string)((dynamic)document).OMaths[entry.Ordinal].Range.Text;
            int first = 0;
            while (first < current.Length && first < text.Length && current[first] == text[first]) first++;
            // Two mathematical letters often share the first surrogate.
            if (first > 0 && Char.IsHighSurrogate(text[first - 1])) first--;
            BatchRules.Require(first <= text.Length - from.Length && text.Substring(first, from.Length) == from &&
                text.Remove(first, from.Length).Insert(first, to) == current, BatchRules.Inconsistent);
            text = current;
            if (newEnd != oldEnd)
            {
                BatchRules.Require(Math.Abs(newEnd - oldEnd) == 1, BatchRules.Inconsistent);
                shifts.Add(Tuple.Create(newEnd, newEnd - oldEnd));
                delta += newEnd - oldEnd;
            }
            Check(document);
        }
    }

    // Resolve only the equations participating in this operation. Reading
    // ranges, formatting and OMath function properties does not serialize
    // the document or end a custom undo record in Word.
    internal sealed class BatchProof
    {
        private readonly object document, window;
        private readonly BatchState state;
        private readonly int[] ordinals;
        private readonly BatchRange[] ranges;
        private readonly string command;
        private readonly Dictionary<int, BatchEquation> equations;
        internal readonly string Signature;

        internal BatchProof(object document, object window, BatchState state, string command,
            IEnumerable<int> equations, BatchRange[] ranges = null)
        {
            this.document = document;
            this.window = window;
            this.state = state;
            this.command = command;
            this.ranges = ranges ?? new BatchRange[0];
            ordinals = equations.Distinct().OrderBy(n => n).ToArray();
            this.equations = ordinals.ToDictionary(n => n, n => new BatchEquation(document, state.Source.Items[n - 1]));
            Signature = Read(false);
        }

        private string Read(bool recheck)
        {
            dynamic doc = document;
            var evidence = new StringBuilder();
            foreach (int ordinal in ordinals)
            {
                var equation = equations[ordinal];
                if (recheck) equation.Check(document);
                evidence.Append(ordinal).Append(':').Append(equation.Signature).Append('|');
            }
            foreach (var range in ranges)
            {
                range.Verify();
                evidence.Append(range.Start).Append(':').Append(range.End).Append(':').Append(range.Appearance);
            }
            if (command != "tools.apply")
            {
                state.Numbers.CheckCurrent(document);
                if (command == "tools.number")
                    BatchRules.Require(BatchState.NumberPosition(document, state.Selected) == "", BatchRules.Stale);
                if (command == "tools.reference")
                    BatchRules.Require(state.LinkPosition(document) == "", BatchRules.Stale);
            }
            // Even when editing only a denominator, a renamed or shifted
            // bookmark can invalidate the association with its equation.
            dynamic bookmarks = doc.Bookmarks;
            int count = (int)bookmarks.Count;
            BatchRules.Require(count >= 0 && count <= 4096, BatchRules.TooLarge);
            for (int i = 1; i <= count; ++i)
            {
                dynamic mark = bookmarks[i];
                dynamic region = mark.Range;
                evidence.Append('@').Append(BatchRules.Hash((string)mark.Name))
                    .Append(':').Append((int)region.StoryType).Append(':').Append((int)region.Start)
                    .Append(':').Append((int)region.End);
            }
            BatchRules.Require((int)bookmarks.Count == count, BatchRules.Stale);
            evidence.Append(NumberBook.FieldStamp(document));
            state.CheckSelection(document, window);
            return BatchRules.Hash(evidence.ToString());
        }

        // This signature is a precondition for a new write. It must never
        // be treated as evidence of ownership of an already closed record.

        internal void Check()
        {
            BatchRules.Require(Read(true) == Signature, BatchRules.Stale);
        }

        internal BatchEquation Equation(int ordinal) { return equations[ordinal]; }
    }
}
