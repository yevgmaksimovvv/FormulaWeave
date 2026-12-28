using System;
using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;

namespace FormulaWeave.Word
{
    // One dispatcher for the visible editor. The in-private converter has its
    // own protocol and never receives this object. A reentrant message cannot
    // open another path to Word while a native command is in progress.
    internal sealed class EditorBridge : IDisposable
    {
        // A public display mark carries no write authority. Never retain a closed
        // document or window just to recognize a previously visited binding.
        private static readonly ConditionalWeakTable<object, ConditionalWeakTable<object, string>> marks =
            new ConditionalWeakTable<object, ConditionalWeakTable<object, string>>();
        internal string Caption { get; private set; }
        private string mark;

        private void Describe()
        {
            string name = "";
            try
            {
                string raw = (string)((dynamic)document).Name;
                name = Regex.Replace(raw.Substring(raw.LastIndexOfAny(new[] { '/', '\\', ':' }) + 1),
                    @"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]", "").Trim();
                if (name.Length > 96) name = name.Substring(0, Char.IsHighSurrogate(name[95]) ? 95 : 96) + "…";
            }
            catch (Exception) { name = ""; }
            Caption = "FormulaWeave · Word " + mark + " · " + (name.Length == 0 ? "Документ" : name);
        }

        private readonly object owner, application;
        private readonly Func<bool> active;
        private readonly bool fixedTarget;
        private readonly Bridge editor;
        private object document, window;
        private WordTools tools;
        private bool busy, closed;
        private long generation, invocation;
        private bool listening;
        // Never exported, logged or used as a persistent storage key.
        private string fullName;
        private bool pathKnown, addressNotice;

        private bool SameLocation()
        {
            if (addressNotice) return false;
            string next;
            try { next = (string)((dynamic)document).FullName; }
            catch (Exception) { next = null; }
            if (closed || invocation != generation) return false;
            if (String.IsNullOrEmpty(next)) next = null;
            if (!pathKnown && next != null)
            {
                pathKnown = true;
                fullName = next;
                return true;
            }
            if (pathKnown && String.Equals(fullName, next, StringComparison.Ordinal))
                return next != null;

            // Even a transient failure to verify the path consumes all
            // outstanding authority. A later successful probe must re-read.
            pathKnown = true;
            fullName = next;
            ResetTools();
            mark = Guid.NewGuid().ToString("N").Substring(0, 10).ToUpperInvariant();
            editor.ChangeAddress(mark);
            addressNotice = true;
            Describe();
            return false;
        }

        // Retain the notice if WebView cannot accept it yet. Delivery never
        // replays a command. Both channels must obtain a fresh snapshot.
        internal bool NotifyAddress(Action notify)
        {
            if (!addressNotice || closed || busy) return false;
            busy = true;
            try
            {
                notify();
                addressNotice = false;
                return true;
            }
            finally { busy = false; }
        }
        private Tuple<int, int, int, int, int, bool, long> observed;

        // Only coordinates and cheap document metadata. A tick never reads
        // text, serializes WordOpenXML or grants permission to write.
        private Tuple<int, int, int, int, int, bool, long> Position()
        {
            dynamic selection = ((dynamic)window).Selection;
            int story = (int)selection.StoryType, type = (int)selection.Type;
            dynamic range = selection.Range;
            return Tuple.Create(story, type, (int)range.Start, (int)range.End,
                (int)((dynamic)document).Content.End, (bool)((dynamic)document).Saved, WordSession.PasteVersion(document));
        }

        internal void PollSelection(Action notify)
        {
            if (!fixedTarget || !listening || closed || busy || addressNotice) return;
            busy = true;
            invocation = ++generation;
            try
            {
                if (!Current()) { observed = null; editor.Reset(); return; }
                var next = Position();
                if (!Current()) { observed = null; editor.Reset(); return; }
                if (next.Equals(observed)) return;
                editor.Reset();
                observed = null;
                notify();
                if (!closed && invocation == generation) observed = next;
            }
            catch
            {
                observed = null;
                editor.Reset();
                throw;
            }
            finally { busy = false; }
        }

        internal EditorBridge(object application, object core, object document, object window,
            Func<bool> active, IWordSession session = null, bool fixedTarget = false, Func<bool> foreground = null)
        {
            owner = core;
            this.application = application;
            this.active = active;
            this.fixedTarget = fixedTarget;
            editor = new Bridge(session ?? new WordSession(application, Current, foreground),
                delegate { tools.Reset(); }, Rebind, Current, fixedTarget);
            Bind(document, window);
        }

        private void Bind(object doc, object view)
        {
            document = doc;
            window = view;
            mark = marks.GetOrCreateValue(doc).GetValue(view, key =>
                Guid.NewGuid().ToString("N").Substring(0, 10).ToUpperInvariant());
            editor.ChangeAddress(mark);
            Describe();
            tools = new WordTools(application, owner, document, window, Ready, editor.Reset);
        }

        private bool Ready()
        {
            return !closed && busy && invocation == generation && active() && invocation == generation &&
                (!fixedTarget || (SameLocation() && !closed && invocation == generation));
        }

        private bool Current()
        {
            dynamic app = application;
            return Ready() && (int)app.Documents.Count > 0 &&
                Object.ReferenceEquals(document, (object)app.ActiveDocument) &&
                Object.ReferenceEquals(window, (object)app.ActiveWindow) &&
                Object.ReferenceEquals(document, (object)((dynamic)window).Document) && Ready();
        }

        // Only an explicit refresh in the editor or tools panel can switch the binding.
        // Automatic initial selection must still match the opening window.
        private void Rebind()
        {
            dynamic app = application;
            if (!Ready() || (int)app.Documents.Count == 0) throw new UserError(Bridge.Changed);
            object view = app.ActiveWindow, doc = app.ActiveDocument;
            if (!Object.ReferenceEquals(doc, (object)((dynamic)view).Document) || !Ready())
                throw new UserError(Bridge.Changed);
            if (Object.ReferenceEquals(window, view) && Object.ReferenceEquals(document, doc))
            {
                Describe();
                return;
            }
            if (fixedTarget) throw new UserError(Bridge.Changed);
            tools.Reset();
            Bind(doc, view);
        }

        internal void ResetTools()
        {
            generation++;
            observed = null;
            tools.Reset();
            editor.Reset();
        }

        internal string Dispatch(object sender, string source, string activeSource, string message)
        {
            if (closed || busy || !Object.ReferenceEquals(sender, owner) ||
                source != WordTools.Page || activeSource != WordTools.Page) return null;
            busy = true;
            invocation = ++generation;
            try
            {
                if (!Ready()) ResetTools();
                string response = tools.Dispatch(sender, source, activeSource, message, delegate {
                    Rebind();
                    return tools;
                });
                if (response == null && !closed)
                {
                    listening = true;
                    var previous = editor.Latest;
                    response = editor.Dispatch(message);
                    var target = editor.Latest;
                    if (fixedTarget && target != null && target.Writable &&
                        !ReferenceEquals(previous, target) && invocation == generation)
                        observed = Tuple.Create(1, target.SelectionType, target.SelectionStart,
                            target.SelectionEnd, target.Length, target.Saved, WordSession.PasteVersion(document));
                }
                return closed ? null : response;
            }
            finally { busy = false; }
        }

        public void Dispose()
        {
            closed = true;
            addressNotice = false;
            fullName = null;
            ResetTools();
        }
    }
}
