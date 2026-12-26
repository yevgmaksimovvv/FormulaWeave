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
            evidence.Append(NumberBook.FieldStamp(document));
            state.CheckSelection(document, window);
            return BatchRules.Hash(evidence.ToString());
        }

        // A failure detected before EndCustomRecord may be recoverable.
        // Confirm that both the target and surrounding state still match
        // what was observed inside the owned record, including non-text edits.
        internal string AtFailure()
        {
            dynamic doc = document;
            dynamic selection = ((dynamic)window).Selection;
            var evidence = new StringBuilder(BatchState.Appearance((object)doc.Content));
            evidence.Append((bool)doc.Saved).Append(':').Append(BatchState.Label((string)doc.Name))
                .Append(':').Append((int)selection.StoryType).Append(':').Append((int)selection.Type)
                .Append(':').Append((int)selection.Range.Start).Append(':').Append((int)selection.Range.End)
                .Append(':').Append(BatchState.Appearance((object)selection.Range));
            foreach (int ordinal in ordinals)
            {
                dynamic equation = doc.OMaths[ordinal], span = equation.Range;
                evidence.Append('#').Append((int)span.Start).Append(':').Append((int)span.End)
                    .Append(':').Append(BatchState.Appearance((object)span))
                    .Append(':').Append(EquationStructure.Read((object)equation, (int)span.Start, (int)span.End));
            }
            foreach (var range in ranges) evidence.Append(':').Append(range.CurrentAppearance());
            evidence.Append(':').Append(NumberBook.FieldStamp(document));
            return BatchRules.Hash(evidence.ToString());
        }

        internal void Check()
        {
            BatchRules.Require(Read() == Signature, BatchRules.Stale);
        }
    }
}
