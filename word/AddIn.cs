using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("FormulaWeave for Word")]
[assembly: AssemblyVersion("1.0.0.0")]
#if TRACE_HOST
[assembly: AssemblyConfiguration("Diagnostics")]
#else
[assembly: AssemblyConfiguration("Release")]
#endif
[assembly: ComVisible(false)]
[assembly: InternalsVisibleTo("FormulaWeave.Word.Tests")]

namespace FormulaWeave.Word
{
    internal static class HostTrace
    {
#if TRACE_HOST
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();
#endif

        [Conditional("TRACE_HOST")]
        internal static void Record(string stage, Exception error = null)
        {
#if TRACE_HOST
            try
            {
                string path = Path.Combine(Path.GetDirectoryName(typeof(AddIn).Assembly.Location), "FormulaWeave-diagnostic.log");
                string code = error == null ? "" : (" " + error.GetType().Name + " 0x" + error.HResult.ToString("X8"));
                File.AppendAllText(path, String.Format("{0:HH:mm:ss.fff} {1} {2} {3} {4}{5}\r\n",
                    DateTime.UtcNow, GetCurrentThreadId(), Thread.CurrentThread.ManagedThreadId,
                    Thread.CurrentThread.GetApartmentState(), stage, code));
            }
            catch (Exception) { /* Optional local diagnostics must not affect Word. */ }
#endif
        }
    }

    // Signatures from MSADDNDR.OLB and Office.IRibbonExtensibility. No dependency
    // on a particular version of the Office primary interop assemblies.
    [ComImport, ComVisible(true), Guid("B65AD801-ABAF-11D0-BB8B-00A0C90F2744")]
    [InterfaceType(ComInterfaceType.InterfaceIsDual)]
    public interface IDTExtensibility2
    {
        [DispId(1)]
        void OnConnection([In, MarshalAs(UnmanagedType.IDispatch)] object application, int mode,
            [In, MarshalAs(UnmanagedType.IDispatch)] object addIn,
            [In, MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_VARIANT)] ref Array custom);
        [DispId(2)]
        void OnDisconnection(int mode,
            [In, MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_VARIANT)] ref Array custom);
        [DispId(3)]
        void OnAddInsUpdate([In, MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_VARIANT)] ref Array custom);
        [DispId(4)]
        void OnStartupComplete([In, MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_VARIANT)] ref Array custom);
        [DispId(5)]
        void OnBeginShutdown([In, MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_VARIANT)] ref Array custom);
    }

    [ComImport, ComVisible(true), Guid("000C0396-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsDual)]
    public interface IRibbonExtensibility
    {
        [DispId(1)]
        [return: MarshalAs(UnmanagedType.BStr)]
        string GetCustomUI([In, MarshalAs(UnmanagedType.BStr)] string ribbonId);
    }

#if !PANE_PROOF
    [ComVisible(true), Guid("B8262958-FED9-41F7-9B86-2416B96B8E00")]
#endif
    [InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    public partial interface IRibbonCommands
    {
        [DispId(10)]
        void OpenEditor([MarshalAs(UnmanagedType.IDispatch)] object control);
    }

#if !PANE_PROOF
    [ComVisible(true), Guid("055B0F36-1EF3-4158-810B-11EBECE63B25"), ProgId("FormulaWeave.WordAddin")]
    [ClassInterface(ClassInterfaceType.None), ComDefaultInterface(typeof(IRibbonCommands))]
#endif
    public sealed partial class AddIn : IDTExtensibility2, IRibbonExtensibility, IRibbonCommands
    {
        private object application;
        private object connection;
        private EditorForm editor;
        private Control dispatcher;
        private Control attached;

        public void OnConnection(object application, int mode, object addIn, ref Array custom)
        {
            HostTrace.Record("connect");
            // External COM automation may call the default IDispatch interface
            // from an RPC worker without a message loop. Capture Word's STA now.
            if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA)
                throw new InvalidOperationException("Для подключения требуется основной поток Word.");
            var control = new Control();
            if (control.Handle == IntPtr.Zero) throw new InvalidOperationException();
            // Shutdown мог поставить Release в очередь старого подключения.
            if (attached != null)
            {
                if (attached.InvokeRequired)
                {
                    control.Dispose();
                    throw new InvalidOperationException("Предыдущее подключение Word ещё активно.");
                }
                dispatcher = null;
                Release(attached);
            }
            attached = control;
            this.application = application;
            connection = addIn;
            dispatcher = control;
            HostTrace.Record("dispatcher-ready");
            // Expose the same ribbon command to local Word automation. No API for
            // executing arbitrary scripts, reading selections or writing documents.
            try { ((dynamic)addIn).Object = this; }
            catch (Exception) { connection = null; }
            if (dispatcher == control) PrepareDocs(control);
        }

        public void OnDisconnection(int mode, ref Array custom) { Shutdown(); }
        public void OnAddInsUpdate(ref Array custom) { }
        public void OnStartupComplete(ref Array custom) { }
        public void OnBeginShutdown(ref Array custom) { Shutdown(); }

        private void Shutdown()
        {
            HostTrace.Record("shutdown");
            var control = Interlocked.Exchange(ref dispatcher, null);
            if (control == null) return;
            if (control.InvokeRequired)
            {
                try { control.BeginInvoke((MethodInvoker)delegate { Release(control); }); }
                catch (InvalidOperationException error) { HostTrace.Record("shutdown-failed", error); }
                return;
            }
            Release(control);
        }

        private void Release(Control control)
        {
            if (attached != control) return;
            attached = null;
            HostTrace.Record("release");
            ribbon = null;
            EndDocs(Off);
            startup = null;
            if (editor != null && !editor.IsDisposed) editor.Dispose();
            editor = null;
            application = null;
            if (connection != null)
            {
                try { ((dynamic)connection).Object = null; }
                catch (Exception) { /* Office may have already disconnected the object. */ }
                connection = null;
            }
            control.Dispose();
        }

        public string GetCustomUI(string ribbonId)
        {
            HostTrace.Record("ribbon");
            // Git exports use LF. Preserve the same Windows ribbon string in every build.
            return @"<customUI xmlns=""http://schemas.microsoft.com/office/2009/07/customui"" onLoad=""DocsLoad"">" + "\r\n" +
                @"                <commands>" + "\r\n" +
                @"                  <command idMso=""Copy"" onAction=""DocsCopy"" />" + "\r\n" +
                @"                  <command idMso=""Paste"" onAction=""DocsPaste"" />" + "\r\n" +
                @"                </commands>" + "\r\n" +
                @"                <ribbon><tabs><tab id=""FormulaWeaveTab"" label=""FormulaWeave"">" + "\r\n" +
                @"                  <group id=""FormulaWeaveGroup"" label=""Формулы"">" + "\r\n" +
                @"                    <button id=""FormulaWeaveEditor"" label=""Открыть редактор"" size=""large""" + "\r\n" +
                @"                      imageMso=""EquationInsert"" onAction=""OpenEditor""" + "\r\n" +
                @"                      screentip=""Редактор FormulaWeave""" + "\r\n" +
                @"                      supertip=""Вставьте новую формулу или откройте выделенное уравнение для правки."" />" + "\r\n" +
                @"                  </group>" + "\r\n" +
                @"                  <group id=""FormulaWeaveExchange"" label=""Обмен"">" + "\r\n" +
                @"                    <checkBox id=""FormulaWeaveAuto"" label=""Обмен формулами"" getPressed=""AutoEnabled"" onAction=""ToggleAuto""" + "\r\n" +
                @"                      screentip=""Автоматическая вставка одной формулы по Ctrl+V"" />" + "\r\n" +
                @"                    <toggleButton id=""FormulaWeaveDocs"" label=""Ctrl+C для Google Документов""" + "\r\n" +
                @"                      getPressed=""DocsEnabled"" onAction=""ToggleDocs"" imageMso=""Copy""" + "\r\n" +
                @"                      screentip=""Копировать формулу как LaTeX для Google Документов""" + "\r\n" +
                @"                      getSupertip=""DocsDiagnostics"" />" + "\r\n" +
                @"                    <labelControl id=""FormulaWeaveDocsState"" getLabel=""DocsResult"" />" + "\r\n" +
                @"                  </group>" + "\r\n" +
                @"                </tab></tabs></ribbon>" + "\r\n" +
                @"            </customUI>";
        }

        public void OpenEditor(object control)
        {
            HostTrace.Record("command");
            var target = dispatcher;
            if (target == null) return;
            try { target.BeginInvoke((MethodInvoker)ShowEditor); }
            catch (InvalidOperationException error) { HostTrace.Record("dispatch-failed", error); }
        }

        private void ShowEditor()
        {
            HostTrace.Record("show-dispatched");
            if (dispatcher == null || application == null) return;
            try
            {
                if (editor != null && !editor.IsDisposed)
                {
                    if (editor.WindowState == FormWindowState.Minimized) editor.WindowState = FormWindowState.Normal;
                    editor.Activate();
                    return;
                }
                dynamic window = ((dynamic)application).ActiveWindow;
                var owner = new Owner((int)window.Hwnd);
                editor = new EditorForm(application, (object)window);
                editor.FormClosed += delegate { editor = null; };
                editor.Show(owner);
                HostTrace.Record("show-returned");
            }
            catch (Exception error)
            {
                HostTrace.Record("show-failed", error);
                if (editor != null) editor.Dispose();
                editor = null;
                MessageBox.Show("Не удалось открыть редактор. Проверьте, что открыт документ и доступна полная сборка FormulaWeave.",
                    "FormulaWeave", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private sealed class Owner : IWin32Window
        {
            internal Owner(int hwnd) { Handle = new IntPtr(hwnd); }
            public IntPtr Handle { get; private set; }
        }
    }
}
