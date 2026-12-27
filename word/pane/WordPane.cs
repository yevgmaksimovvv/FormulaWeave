using System;
using System.Runtime.InteropServices;
using System.Text;

namespace FormulaWeave.Word
{
    internal sealed class WordPane : IWindowPane
    {
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("user32.dll")] private static extern IntPtr GetFocus();
        [DllImport("user32.dll")] private static extern IntPtr GetActiveWindow();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);

        private readonly object app;
        private readonly Func<bool> connected;
        private object task;
        private PaneControl surface;
        private Bridge bridge;
        private bool busy;
        private int generation, executing;

        public int Hwnd { get; private set; }
        public object Window { get; private set; }
        public object Document { get; private set; }

        internal static bool Fixture(object document)
        {
            try { return (string)((dynamic)document).Variables["FormulaWeavePaneProof"].Value == "synthetic-v1"; }
            catch (Exception) { return false; }
        }

        internal WordPane(ICTPFactory factory, object app, object window, object document, int hwnd, Func<bool> connected)
        {
            this.app = app;
            this.connected = connected;
            Window = window;
            Document = document;
            Hwnd = hwnd;
            if (!IsEditor(GetFocus())) HostTrace.Record("pane-no-initial-editor-focus");
            try
            {
                HostTrace.Record("pane-create");
                task = factory.CreateCTP("FormulaWeave.PaneControl", "FormulaWeave · #135", window);
                HostTrace.Record("pane-created");
                dynamic pane = task;
                if (!ReferenceEquals(window, (object)pane.Window)) throw new InvalidOperationException();
                surface = (PaneControl)(object)pane.ContentControl;
                pane.Width = 330;
                surface.Dispatch = Dispatch;
                surface.InvalidatedTarget = InvalidateTarget;
            }
            catch { Dispose(); throw; }
        }

        public bool Alive
        {
            get
            {
                if (task == null || surface.IsDisposed || !IsWindow(new IntPtr(Hwnd))) return false;
                try { return ReferenceEquals(Document, (object)((dynamic)Window).Document); }
                catch (Exception) { return false; }
            }
        }

        public bool Eligible
        {
            get
            {
                try
                {
                    return connected() && Alive && !IsIconic(new IntPtr(Hwnd)) && (bool)((dynamic)task).Visible &&
                        surface.Visible && surface.IsHandleCreated && IsChild(new IntPtr(Hwnd), surface.Handle) &&
                        ReferenceEquals(Window, (object)((dynamic)app).ActiveWindow) &&
                        ReferenceEquals(Document, (object)((dynamic)app).ActiveDocument);
                }
                catch (Exception) { return false; }
            }
        }

        private bool Current()
        {
            return connected() && busy && executing == generation && Eligible && Fixture(Document) &&
                executing == generation && connected();
        }

        private string Dispatch(string message)
        {
            if (!connected() || busy || bridge == null) return null;
            busy = true;
            executing = generation;
            try { return bridge.Dispatch(message); }
            finally { busy = false; }
        }

        public void InvalidateTarget()
        {
            generation++;
            if (bridge != null) bridge.Reset();
        }

        private bool IsEditor(IntPtr focused)
        {
            if (!IsChild(new IntPtr(Hwnd), focused)) return false;
            var name = new StringBuilder(128);
            GetClassName(focused, name, name.Capacity);
            return name.ToString() == "_WwG";
        }

        internal string State
        {
            get
            {
                if (!Eligible) return "inactive";
                if (IsEditor(GetFocus())) return "word";
                return surface.ContainsFocus ? "focused" : "visible";
            }
        }

        internal void Show(Action<string> done)
        {
            ((dynamic)task).Visible = true;
            if (!surface.HasBrowser)
            {
                // A fresh page starts its sequence at 1. Retire the entire old
                // channel, including IDs and token, before accepting messages.
                InvalidateTarget();
                bridge = new Bridge(new FixtureSession(new WordSession(app, Current)), active: Current);
            }
            surface.Start(false, done);
        }

        internal void Run(string action, Action<string> done)
        {
            if (action == "return")
            {
                if (!Eligible || GetActiveWindow() != new IntPtr(Hwnd)) { done("inactive"); return; }
                ((dynamic)Window).SetFocus();
                surface.BeginInvoke((Action)delegate { done(State); });
            }
            else if (action == "fail") surface.Start(true, done);
            else surface.Command(action, done);
        }

        public void Dispose()
        {
            InvalidateTarget();
            bridge = null;
            var old = task;
            task = null;
            try { if (surface != null) surface.Dispose(); }
            catch (Exception error) { HostTrace.Record("pane-dispose-failed", error); }
            try { if (old != null) ((dynamic)old).Delete(); }
            catch (Exception error) { HostTrace.Record("pane-delete-failed", error); }
            Window = Document = null;
            HostTrace.Record("pane-closed");
        }
    }
}
