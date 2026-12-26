using System;

namespace FormulaWeave.Word
{
    // One dispatcher for the visible editor. The in-private converter has its
    // own protocol and never receives this object. A reentrant message cannot
    // open another path to Word while a native command is in progress.
    internal sealed class EditorBridge : IDisposable
    {
        private readonly object owner;
        private readonly Bridge editor;
        private readonly WordTools tools;
        private bool busy, closed;

        internal EditorBridge(object application, object core, object document, object window,
            Func<bool> active, IWordSession session = null)
        {
            owner = core;
            editor = new Bridge(session ?? new WordSession(application), ResetTools);
            tools = new WordTools(application, core, document, window, active, editor.Reset);
        }

        internal void ResetTools() { tools.Reset(); }

        internal string Dispatch(object sender, string source, string activeSource, string message)
        {
            if (closed || busy || !Object.ReferenceEquals(sender, owner) ||
                source != WordTools.Page || activeSource != WordTools.Page) return null;
            busy = true;
            try
            {
                string response = tools.Dispatch(sender, source, activeSource, message);
                if (response == null && !closed) response = editor.Dispatch(message);
                return closed ? null : response;
            }
            finally { busy = false; }
        }

        public void Dispose()
        {
            closed = true;
            tools.Reset();
            editor.Reset();
        }
    }
}
