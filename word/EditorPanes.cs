#if !PANE_PROOF
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace FormulaWeave.Word
{
    [ComImport, ComVisible(true), Guid("000C033E-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsDual)]
    public interface ICustomTaskPaneConsumer
    {
        [DispId(1)] void CTPFactoryAvailable([In, MarshalAs(UnmanagedType.Interface)] ICTPFactory factory);
    }

    [ComImport, ComVisible(true), Guid("000C033D-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsDual)]
    public interface ICTPFactory
    {
        [DispId(1)]
        [return: MarshalAs(UnmanagedType.IDispatch)]
        object CreateCTP([In, MarshalAs(UnmanagedType.BStr)] string progId,
            [In, MarshalAs(UnmanagedType.BStr)] string title, [In, MarshalAs(UnmanagedType.Struct)] object parent);
    }

    public sealed partial class AddIn : ICustomTaskPaneConsumer
    {
        private ICTPFactory paneFactory;
        private readonly Dictionary<int, EditorWindow> editors = new Dictionary<int, EditorWindow>();
        private Timer paneTimer;
        private bool routing;

        public void CTPFactoryAvailable(ICTPFactory factory)
        {
            // Office can supply the factory before OnConnection.
            paneFactory = factory;
        }

        public void SwitchSide(object control)
        {
            var owner = dispatcher;
            if (owner == null || owner.InvokeRequired || control == null || routing) return;
            routing = true;
            try
            {
                object view = ((dynamic)control).Context;
                object doc = ((dynamic)view).Document;
                EditorWindow entry;
                if (owner == dispatcher && editors.TryGetValue((int)((dynamic)view).Hwnd, out entry) &&
                    entry.Matches(view, doc)) entry.SwitchSide();
            }
            catch (Exception error) { HostTrace.Record("pane-switch", error); }
            finally { routing = false; }
        }

        public void OpenEditor(object control) { RequestEditor(control, false); }
        public void QuickEditor(object control)
        {
            if (control != null) RequestEditor(control, true);
        }

        private void RequestEditor(object control, bool quick)
        {
            var owner = dispatcher;
            if (owner == null) return;
            try
            {
                // Capture ribbon context before yielding. External automation
                // without a context is resolved on the Word STA only.
                bool toggle = control != null;
                if (owner.InvokeRequired && toggle) return;
                object view = owner.InvokeRequired ? null :
                    toggle ? (object)((dynamic)control).Context : (object)((dynamic)application).ActiveWindow;
                object doc = view == null ? null : (object)((dynamic)view).Document;
                if (toggle && view == null) return;
                owner.BeginInvoke((MethodInvoker)delegate { RouteEditor(owner, view, doc, toggle && !quick, quick); });
            }
            catch (Exception error) { HostTrace.Record("dispatch-failed", error); }
        }

        private void RouteEditor(Control owner, object view, object doc, bool toggle, bool quick)
        {
            if (routing || owner != dispatcher || application == null) return;
            routing = true;
            try
            {
                object app = application;
                if (view == null)
                {
                    view = ((dynamic)app).ActiveWindow;
                    doc = ((dynamic)view).Document;
                }
                int hwnd = (int)((dynamic)view).Hwnd;
                Func<bool> connected = () => dispatcher == owner && ReferenceEquals(application, app);
                var candidate = new EditorWindow(app, view, doc, hwnd, connected);
                if (!candidate.Current()) return;
                EditorWindow entry;
                if (editors.TryGetValue(hwnd, out entry) && !entry.Matches(view, doc))
                {
                    editors.Remove(hwnd);
                    entry.Dispose();
                    entry = null;
                }
                if (!candidate.Current()) return;
                if (entry == null) editors.Add(hwnd, entry = candidate);
                if (paneTimer == null)
                {
                    paneTimer = new Timer { Interval = 200 };
                    paneTimer.Tick += delegate { RefreshPanes(owner); };
                    paneTimer.Start();
                }
                entry.Open(paneFactory, toggle, quick);
            }
            catch (Exception error)
            {
                HostTrace.Record("show-failed", error);
                if (dispatcher == owner)
                    MessageBox.Show("Не удалось открыть редактор. Проверьте документ и установку FormulaWeave.",
                        "FormulaWeave", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            finally { routing = false; }
        }

        internal static void RefreshEditors<T>(KeyValuePair<int, T>[] snapshot, Func<bool> connected,
            Func<T, bool> refresh, Action<T> invalidate, Action<int, T> remove)
        {
            foreach (var pair in snapshot)
            {
                if (!connected()) return;
                try
                {
                    if (!refresh(pair.Value) && connected()) remove(pair.Key, pair.Value);
                }
                catch (Exception error)
                {
                    HostTrace.Record("pane-refresh", error);
                    try { if (connected()) invalidate(pair.Value); }
                    catch (Exception reset) { HostTrace.Record("pane-reset", reset); }
                }
            }
        }

        private void RefreshPanes(Control owner)
        {
            if (routing || dispatcher != owner) return;
            routing = true;
            try
            {
                RefreshEditors(editors.ToArray(), () => dispatcher == owner, entry => entry.Refresh(),
                    entry => entry.Invalidate(), (key, entry) =>
                    {
                        editors.Remove(key);
                        entry.Dispose();
                    });
                if (dispatcher != owner) return;
                if (editors.Count == 0 && paneTimer != null)
                {
                    paneTimer.Dispose();
                    paneTimer = null;
                }
            }
            catch (Exception error) { HostTrace.Record("pane-refresh", error); }
            finally { routing = false; }
        }

        private void ReleasePanes()
        {
            paneFactory = null;
            if (paneTimer != null) paneTimer.Dispose();
            paneTimer = null;
            var old = editors.Values.ToArray();
            editors.Clear();
            foreach (var entry in old) entry.Dispose();
        }

        private sealed class EditorWindow : IDisposable
        {
            [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
            [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
            [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);

            private readonly object app, view, doc;
            private readonly int hwnd;
            private readonly Func<bool> connected;
            private object task;
            private EditorPaneControl surface;
            private EditorForm form;
            private bool closed, active, visible;
            private int resize;

            internal EditorWindow(object app, object view, object doc, int hwnd, Func<bool> connected)
            {
                this.app = app;
                this.view = view;
                this.doc = doc;
                this.hwnd = hwnd;
                this.connected = connected;
            }

            internal bool Matches(object window, object document)
            {
                return !closed && ReferenceEquals(view, window) && ReferenceEquals(doc, document);
            }

            internal bool Current()
            {
                try
                {
                    return !closed && connected() && IsWindow(new IntPtr(hwnd)) && !IsIconic(new IntPtr(hwnd)) &&
                        (int)((dynamic)view).Hwnd == hwnd &&
                        ReferenceEquals(app, (object)((dynamic)view).Application) &&
                        ReferenceEquals(doc, (object)((dynamic)view).Document) &&
                        ReferenceEquals(view, (object)((dynamic)app).ActiveWindow) &&
                        ReferenceEquals(doc, (object)((dynamic)app).ActiveDocument) && connected() && !closed;
                }
                catch (Exception) { return false; }
            }

            private bool Eligible()
            {
                try
                {
                    return task != null && (bool)((dynamic)task).Visible &&
                        surface != null && !surface.IsDisposed && surface.Visible && surface.IsHandleCreated &&
                        IsChild(new IntPtr(hwnd), surface.Handle) && Current();
                }
                catch (Exception) { return false; }
            }

            internal void SwitchSide()
            {
                if (!Eligible()) return;
                surface.InvalidateTarget();
                PaneLayout.Switch(task, hwnd);
                Remember();
            }

            private void Remember()
            {
                try { if (task != null) PaneLayout.Remember(task, hwnd); }
                catch (Exception error) { HostTrace.Record("pane-layout", error); }
            }

            internal void Invalidate()
            {
                active = false;
                if (surface != null && !surface.IsDisposed) surface.InvalidateTarget();
                if (form != null && !form.IsDisposed) form.InvalidateTarget();
            }

            internal bool Refresh()
            {
                if (closed || !IsWindow(new IntPtr(hwnd))) return false;
                if (task == null && (form == null || form.IsDisposed)) return false;
                bool now = task == null
                    ? form.Visible && form.WindowState != FormWindowState.Minimized && Current()
                    : Eligible();
                if (active && !now) Invalidate();
                active = now;
                if (task != null)
                {
                    if (surface == null || surface.IsDisposed) return false;
                    bool shown = (bool)((dynamic)task).Visible;
                    if ((visible && !shown) || (resize > 0 && --resize == 0))
                    {
                        if (shown && now) PaneLayout.Refit(task, hwnd);
                        Remember();
                    }
                    visible = shown;
                }
                if (now && !closed && connected())
                {
                    if (task != null && visible && surface != null && !surface.IsDisposed)
                        surface.PollSelection();
                    else if (task == null && form != null && !form.IsDisposed)
                        form.PollSelection();
                }
                return true;
            }

            internal void Open(ICTPFactory factory, bool toggle, bool quick)
            {
                if (!Current()) return;
                if (form != null && !form.IsDisposed)
                {
                    if (quick) return;
                    if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
                    if (Current()) form.Activate();
                    return;
                }
                if (factory != null || task != null)
                {
                    bool creating = task == null;
                    try
                    {
                        if (creating)
                        {
                            task = factory.CreateCTP("FormulaWeave.EditorPane", "FormulaWeave", view);
                            if (!ReferenceEquals(view, (object)((dynamic)task).Window))
                                throw new InvalidOperationException();
                            surface = (EditorPaneControl)(object)((dynamic)task).ContentControl;
                            PaneLayout.Restore(task, hwnd);
                            surface.Resize += delegate { resize = 3; };
                        }
                        else if (toggle && (bool)((dynamic)task).Visible)
                        {
                            Remember();
                            surface.InvalidateTarget();
                            ((dynamic)task).Visible = false;
                            active = visible = false;
                            return;
                        }
                        if (!Current()) return;
                        if (!creating) PaneLayout.Refit(task, hwnd);
                        ((dynamic)task).Visible = true;
                        if (!Current()) { surface.InvalidateTarget(); return; }
                        visible = active = true;
                        surface.Start(app, view, doc, Eligible);
                        if (quick && Eligible()) surface.QuickEdit();
                        return;
                    }
                    catch (Exception error)
                    {
                        HostTrace.Record("pane-unavailable", error);
                        if (!creating)
                        {
                            // Failure to query or toggle an existing pane is not
                            // permission to destroy the user's only live draft.
                            active = false;
                            if (surface != null && !surface.IsDisposed) surface.InvalidateTarget();
                            return;
                        }
                        DropPane();
                    }
                }
                if (!Current()) return;
                if (quick) return;
                form = new EditorForm(app, view, Current);
                try
                {
                    if (!Current()) { form.Dispose(); return; }
                    active = true;
                    form.Show(new Owner(hwnd));
                }
                catch { form.Dispose(); throw; }
            }

            private void DropPane()
            {
                var old = task;
                var control = surface;
                task = null;
                surface = null;
                active = visible = false;
                resize = 0;
                try { if (control != null) control.Revoke(); }
                catch (Exception error) { HostTrace.Record("pane-revoke", error); }
                try { if (control != null) control.Dispose(); }
                catch (Exception error) { HostTrace.Record("pane-dispose", error); }
                try { if (old != null) ((dynamic)old).Delete(); }
                catch (Exception error) { HostTrace.Record("pane-delete", error); }
            }

            public void Dispose()
            {
                if (closed) return;
                closed = true;
                if (visible) Remember();
                DropPane();
                try { if (form != null) form.Dispose(); }
                catch (Exception error) { HostTrace.Record("editor-dispose", error); }
            }
        }
    }
}
#endif
