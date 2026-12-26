using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace FormulaWeave.Word
{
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
            Signature = Read();
        }

        private string Read()
        {
            dynamic doc = document;
            var evidence = new StringBuilder();
            foreach (int ordinal in ordinals)
            {
                var item = state.Source.Items[ordinal - 1];
                dynamic equation = doc.OMaths[ordinal];
                dynamic span = equation.Range;
                BatchRules.Require((int)span.Start == item.Start && (int)span.End == item.End &&
                    BatchState.Safe((object)span), BatchRules.Restricted);
                evidence.Append(ordinal).Append(':').Append((int)equation.Type).Append(':')
                    .Append(BatchState.Appearance((object)span)).Append(':')
                    .Append(BatchRules.Hash((string)span.Text)).Append(':')
                    .Append(EquationStructure.Read((object)equation, item.Start, item.End)).Append('|');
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
            BatchRules.Require(Read() == Signature, BatchRules.Stale);
        }
    }
}
