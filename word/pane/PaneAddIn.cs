using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace FormulaWeave.Word
{
    // Office 15 type library. Word supplies the factory via QueryInterface.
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

    [ComVisible(true), Guid("B6E7A6FA-7664-4F7E-96E2-59B44D22E26A")]
    [InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    public interface IProofCommands
    {
        [DispId(1)] void OpenPane(int hwnd);
        [DispId(2)] void ReadEquation(int hwnd);
        [DispId(3)] void ReplaceEquation(int hwnd);
        [DispId(4)] void FailView(int hwnd);
        [DispId(5)] void ReturnFocus(int hwnd);
        [DispId(6)] string Status();
        [DispId(7)] void Inspect(int hwnd);
        [DispId(8)] void FocusPane(int hwnd);
    }

    [ComVisible(true), Guid("76762AEA-FC92-4A0B-827D-9C53C36E32BE"), ProgId("FormulaWeave.PaneProof")]
    [ClassInterface(ClassInterfaceType.None), ComDefaultInterface(typeof(IProofCommands))]
    public sealed class PaneAddIn : IDTExtensibility2, ICustomTaskPaneConsumer, IProofCommands
    {
        private object application;
        private ICTPFactory factory;
        private Control dispatcher;
        private System.Windows.Forms.Timer timer;
        private PaneSet<WordPane> panes;
        private volatile string status = "starting";
        private int request;
        private bool refreshing;

        public void CTPFactoryAvailable(ICTPFactory value)
        {
            HostTrace.Record("pane-factory");
            factory = value;
            if (dispatcher != null) status = "connected";
        }

        public void OnConnection(object app, int mode, object addIn, ref Array custom)
        {
            HostTrace.Record("pane-connect");
            if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA) throw new InvalidOperationException();
            var control = new Control();
            if (control.Handle == IntPtr.Zero) throw new InvalidOperationException();
            application = app;
            panes = new PaneSet<WordPane>();
            dispatcher = control;
            timer = new System.Windows.Forms.Timer { Interval = 200 };
            timer.Tick += delegate { Refresh(); };
            // Publish once while connected. Office owns COMAddIn.Object. Do not
            // retain its container or call its setter during either shutdown hook.
            ((dynamic)addIn).Object = this;
            status = factory == null ? "awaiting-factory" : "connected";
        }

        private void Refresh()
        {
            if (refreshing || panes == null) return;
            refreshing = true;
            try { panes.Refresh(); }
            catch (Exception error) { HostTrace.Record("pane-refresh-failed", error); }
            finally { refreshing = false; }
        }

        public string Status() { return status; }
        public void OpenPane(int hwnd) { Queue(hwnd, "open"); }
        public void ReadEquation(int hwnd) { Queue(hwnd, "read"); }
        public void ReplaceEquation(int hwnd) { Queue(hwnd, "replace"); }
        public void FailView(int hwnd) { Queue(hwnd, "fail"); }
        public void ReturnFocus(int hwnd) { Queue(hwnd, "return"); }
        public void Inspect(int hwnd) { Queue(hwnd, "inspect"); }
        public void FocusPane(int hwnd) { Queue(hwnd, "focus"); }

        // COM automation can arrive on an RPC thread. Only the Word STA owns RCWs.
        private void Queue(int hwnd, string action)
        {
            var control = Volatile.Read(ref dispatcher);
            if (control == null) return;
            int id = Interlocked.Increment(ref request);
            status = "pending";
            Action<string> done = value => { if (id == request && dispatcher == control) status = value; };
            try
            {
                control.BeginInvoke((MethodInvoker)delegate {
                    if (id != request || dispatcher != control) return;
                    try
                    {
                        Refresh();
                        dynamic app = application;
                        dynamic window = app.ActiveWindow;
                        object document = window.Document;
                        if (hwnd != (int)window.Hwnd || !WordPane.Fixture(document) ||
                            !ReferenceEquals(document, (object)app.ActiveDocument))
                        {
                            done("inactive");
                            return;
                        }
                        WordPane pane = panes.Find(hwnd, (object)window, document);
                        if (action == "open")
                        {
                            if (pane == null)
                            {
                                pane = new WordPane(factory, application, (object)window, document, hwnd);
                                panes.Add(pane);
                                timer.Start();
                            }
                            pane.Show(done);
                            Refresh();
                        }
                        else if (action == "inspect")
                            done(panes.Count + "/" + (pane == null ? "absent" : pane.State));
                        else if (pane == null || !pane.Eligible) done("inactive");
                        else pane.Run(action, done);
                    }
                    catch (Exception error)
                    {
                        HostTrace.Record("pane-" + action + "-failed", error);
                        done("failed");
                    }
                });
            }
            catch (InvalidOperationException) { done("disconnected"); }
        }

        public void OnDisconnection(int mode, ref Array custom) { Shutdown(); }
        public void OnBeginShutdown(ref Array custom) { Shutdown(); }
        public void OnAddInsUpdate(ref Array custom) { }
        public void OnStartupComplete(ref Array custom) { }

        private void Shutdown()
        {
            // Revoke automation before deleting panes. A previously returned
            // IDispatch can outlive the connection and still receive calls.
            var control = Interlocked.Exchange(ref dispatcher, null);
            if (control == null) return;
            status = "disconnected";
            MethodInvoker release = delegate {
                timer.Dispose();
                panes.Dispose();
                panes = null;
                factory = null;
                application = null;
                control.Dispose();
                HostTrace.Record("pane-release");
            };
            if (!control.InvokeRequired) release();
            else
            {
                try { control.BeginInvoke(release); }
                catch (InvalidOperationException error) { HostTrace.Record("pane-release-failed", error); }
            }
        }
    }
}
