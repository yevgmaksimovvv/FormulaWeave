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

        internal EditorBridge(object application, object core, object document, object window,
            Func<bool> active, IWordSession session = null, bool fixedTarget = false)
        {
            owner = core;
            this.application = application;
            this.active = active;
            this.fixedTarget = fixedTarget;
            editor = new Bridge(session ?? new WordSession(application, Current),
                delegate { tools.Reset(); }, Rebind, Current);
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
            return !closed && busy && invocation == generation && active() && invocation == generation;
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
                if (response == null && !closed) response = editor.Dispatch(message);
                return closed ? null : response;
            }
            finally { busy = false; }
        }

        public void Dispose()
        {
            closed = true;
            ResetTools();
        }
    }
}
