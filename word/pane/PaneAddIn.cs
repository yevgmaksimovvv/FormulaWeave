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
        // All resources touched by a delayed release belong to this connection.
        // A later OnConnection can already have published another one.
        private sealed class Connection
        {
            internal readonly Control Dispatcher = new Control();
            internal readonly System.Windows.Forms.Timer Timer = new System.Windows.Forms.Timer { Interval = 200 };
            internal readonly PaneSet<WordPane> Panes = new PaneSet<WordPane>();
            internal object Application;
            internal ICTPFactory Factory;
            internal bool Refreshing;
            internal volatile string Status = "starting";
            internal int Request;
        }

        private ICTPFactory factory;
        private readonly PaneSlot<Connection> connections = new PaneSlot<Connection>();
        private volatile string inactiveStatus = "starting";

        public void CTPFactoryAvailable(ICTPFactory value)
        {
            HostTrace.Record("pane-factory");
            var owner = connections.Current;
            if (owner == null) factory = value;
            else { owner.Factory = value; owner.Status = "connected"; }
        }

        public void OnConnection(object app, int mode, object addIn, ref Array custom)
        {
            HostTrace.Record("pane-connect");
            if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA || connections.Current != null)
                throw new InvalidOperationException();
            var owner = new Connection { Application = app, Factory = factory };
            if (owner.Dispatcher.Handle == IntPtr.Zero) throw new InvalidOperationException();
            factory = null;
            connections.Connect(owner);
            owner.Timer.Tick += delegate { Refresh(owner); };
            // Publish once while connected. Office owns COMAddIn.Object. Do not
            // retain its container or call its setter during either shutdown hook.
            ((dynamic)addIn).Object = this;
            owner.Status = owner.Factory == null ? "awaiting-factory" : "connected";
        }

        private void Refresh(Connection owner)
        {
            if (owner.Refreshing || connections.Current != owner) return;
            owner.Refreshing = true;
            try { owner.Panes.Refresh(); }
            catch (Exception error) { HostTrace.Record("pane-refresh-failed", error); }
            finally { owner.Refreshing = false; }
        }

        public string Status() { return connections.Current?.Status ?? inactiveStatus; }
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
            var owner = connections.Current;
            if (owner == null) return;
            int id = Interlocked.Increment(ref owner.Request);
            owner.Status = "pending";
            Action<string> done = value => { if (id == owner.Request && connections.Current == owner) owner.Status = value; };
            try
            {
                owner.Dispatcher.BeginInvoke((MethodInvoker)delegate {
                    if (id != owner.Request || connections.Current != owner) return;
                    try
                    {
                        Refresh(owner);
                        if (connections.Current != owner) return;
                        dynamic app = owner.Application;
                        dynamic window = app.ActiveWindow;
                        object document = window.Document;
                        if (hwnd != (int)window.Hwnd || !WordPane.Fixture(document) ||
                            !ReferenceEquals(document, (object)app.ActiveDocument))
                        {
                            done("inactive");
                            return;
                        }
                        var panes = owner.Panes;
                        WordPane pane = panes.Find(hwnd, (object)window, document);
                        if (connections.Current != owner) return;
                        if (action == "open")
                        {
                            if (pane == null)
                            {
                                pane = new WordPane(owner.Factory, owner.Application, (object)window, document, hwnd,
                                    connections.Bind(owner));
                                panes.Add(pane);
                                owner.Timer.Start();
                            }
                            pane.Show(done);
                            Refresh(owner);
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
            var owner = connections.Revoke();
            if (owner == null) return;
            var control = owner.Dispatcher;
            inactiveStatus = "disconnected";
            MethodInvoker release = delegate {
                owner.Timer.Dispose();
                owner.Panes.Dispose();
                owner.Factory = null;
                owner.Application = null;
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
