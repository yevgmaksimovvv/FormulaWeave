using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace FormulaWeave.Word
{
    public partial interface IRibbonCommands
    {
        [DispId(48)]
        [return: MarshalAs(UnmanagedType.VariantBool)]
        bool AutoEnabled([MarshalAs(UnmanagedType.IDispatch)] object control);
        [DispId(49)]
        void ToggleAuto([MarshalAs(UnmanagedType.IDispatch)] object control, [MarshalAs(UnmanagedType.VariantBool)] bool pressed);
        [DispId(40)]
        void DocsLoad([MarshalAs(UnmanagedType.IDispatch)] object ui);
        [DispId(41)]
        void ToggleDocs([MarshalAs(UnmanagedType.IDispatch)] object control, [MarshalAs(UnmanagedType.VariantBool)] bool pressed);
        [DispId(42)]
        [return: MarshalAs(UnmanagedType.VariantBool)]
        bool DocsEnabled([MarshalAs(UnmanagedType.IDispatch)] object control);
        [DispId(43)]
        [return: MarshalAs(UnmanagedType.BStr)]
        string DocsStatus([MarshalAs(UnmanagedType.IDispatch)] object control);
        [DispId(47)]
        [return: MarshalAs(UnmanagedType.BStr)]
        string DocsDiagnostics([MarshalAs(UnmanagedType.IDispatch)] object control);
        [DispId(46)]
        [return: MarshalAs(UnmanagedType.BStr)]
        string DocsResult([MarshalAs(UnmanagedType.IDispatch)] object control);
        [DispId(44)]
        void DocsCopy([MarshalAs(UnmanagedType.IDispatch)] object control, [In, Out, MarshalAs(UnmanagedType.VariantBool)] ref bool cancelDefault);
        [DispId(45)]
        void DocsPaste([MarshalAs(UnmanagedType.IDispatch)] object control, [In, Out, MarshalAs(UnmanagedType.VariantBool)] ref bool cancelDefault);
    }

    // Called only by Word's own Copy/Paste command. No global hook.
    internal static class WordShortcut
    {
        [DllImport("user32.dll")] private static extern short GetKeyState(int key);
        [DllImport("user32.dll")] private static extern IntPtr GetFocus();
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder result, int size);

        internal static bool Matches(bool paste, Func<Keys, bool> down)
        {
            return down(Keys.ControlKey) && down(paste ? Keys.V : Keys.C) &&
                !down(Keys.ShiftKey) && !down(Keys.Menu) && !down(Keys.LWin) && !down(Keys.RWin);
        }

        internal static Func<bool> Capture(bool paste, bool automatic)
        {
            if (automatic && !Matches(paste, key => GetKeyState((int)key) < 0)) return null;
            IntPtr frame = GetForegroundWindow(), focus = GetFocus();
            var name = new System.Text.StringBuilder(64);
            if (frame == IntPtr.Zero || !IsChild(frame, focus) ||
                GetClassName(focus, name, name.Capacity) == 0 || name.ToString() != "_WwG") return null;
            return () => frame == GetForegroundWindow() && focus == GetFocus() && IsChild(frame, focus);
        }

        internal static bool Foreground(object window)
        {
            return new IntPtr((int)((dynamic)window).Hwnd) == GetForegroundWindow();
        }
    }

    // The converter may not exist when the first Copy arrives. The guard
    // needs only a sequence number, never the clipboard contents.
    internal sealed class EarlyCopy
    {
        private uint? previous;
        internal bool Pending { get { return previous.HasValue; } }
        internal void End(bool explicitOff, DocsService service)
        {
            if (explicitOff) previous = null;
            else if (service != null && service.ProtectedSequence.HasValue) previous = service.ProtectedSequence;
        }

        // Test both versions before any fallible event subscription or
        // converter call. A technical disconnect does not release a guard.
        internal bool RejectPaste(DocsService service, Func<uint> sequence)
        {
            // The live service owns its baseline, including the first
            // non-zero value after an initially unavailable clipboard.
            return service != null && service.RejectPrevious() || Blocks(sequence);
        }
        internal void Observe(Func<bool> whole, Func<uint> sequence)
        {
            bool protect;
            try { protect = whole(); }
            catch (Exception) { protect = true; }
            if (!protect) return;
            try { previous = sequence(); }
            catch (Exception) { previous = 0; }
        }

        internal bool Blocks(Func<uint> sequence)
        {
            if (!previous.HasValue) return false;
            uint value;
            try { value = sequence(); }
            catch (Exception) { return true; }
            if (previous == 0) previous = value;
            if (value == 0 || previous == value) return true;
            previous = null;
            return false;
        }
    }

    [ComImport, Guid("00020400-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IWordTypeSource
    {
        void GetTypeInfoCount(out uint count);
        void GetTypeInfo(uint index, uint locale, out System.Runtime.InteropServices.ComTypes.ITypeInfo info);
    }

    // Only Word's own WindowDeactivate event. No system input subscription.
    // Once deactivated a request stays invalid, even after returning to Word.
    internal sealed class WordFocus : IDisposable
    {
        private static readonly Guid Events = new Guid("00020A01-0000-0000-C000-000000000046");
        private object source;
        private int identifier;
        private long generation;
        private readonly Action<object, object> handler;
        internal WordFocus() { handler = Deactivate; }
        internal void Deactivate(object document, object window) { generation++; }
        internal Func<bool> Capture(Func<bool> current)
        {
            long token = generation;
            return () => generation == token && current() && generation == token;
        }

        internal void Connect(object app)
        {
            if (ReferenceEquals(app, source)) return;
            Dispose();
            System.Runtime.InteropServices.ComTypes.ITypeInfo info, events;
            System.Runtime.InteropServices.ComTypes.ITypeLib library;
            int index;
            ((IWordTypeSource)app).GetTypeInfo(0, 0, out info);
            info.GetContainingTypeLib(out library, out index);
            Guid iid = Events;
            library.GetTypeInfoOfGuid(ref iid, out events);
            int[] ids = new int[1];
            events.GetIDsOfNames(new[] { "WindowDeactivate" }, 1, ids);
            identifier = ids[0];
            ComEventsHelper.Combine(app, Events, identifier, handler);
            source = app;
        }

        public void Dispose()
        {
            generation++;
            var app = source;
            source = null;
            if (app == null) return;
            try { ComEventsHelper.Remove(app, Events, identifier, handler); }
            catch (Exception error) { HostTrace.Record("detach-deactivation", error); }
        }
    }

    public sealed partial class AddIn
    {
        private const string Off = "Обмен выключен";
        private const string Failed = DocsService.Failed;
        private object ribbon;
        private DocsStartup startup;
        private readonly EarlyCopy earlyCopy = new EarlyCopy();
        private readonly WordFocus wordFocus = new WordFocus();
        private DocsService exchange;
        private DocsNotice feedback;
        private string notice = Off;

        public void DocsLoad(object ui) { ribbon = ui; }
        private const string PendingCopy = "Новая копия не подтверждена. Скопируйте формулу заново.";
        private bool InterruptedCopy { get { return earlyCopy.Pending && !AutoEnabled(null); } }
        public string DocsStatus(object control) { return InterruptedCopy ? PendingCopy : AutoEnabled(control) ? notice : Off; }

        public string DocsDiagnostics(object control)
        {
            if (InterruptedCopy) return PendingCopy + " Ctrl+V заблокирован до смены данных в буфере.";
            string mode = !AutoEnabled(control) ? "Обмен выключен. Копирование и вставка работают как обычно в Word." :
                DocsEnabled(control) ? "Ctrl+C готовит формулу для Google Документов. Дождитесь подтверждения." :
                "Ctrl+C копирует средствами Word. Ctrl+V принимает одну формулу из FormulaWeave или Google Документов.";
            string state = notice;
            return mode + (state == Off ? "" : " Диагностика — " + state);
        }

        public string DocsResult(object control)
        {
            if (InterruptedCopy) return PendingCopy;
            if (notice == Off || notice == DocsExchange.Loading || notice == DocsExchange.Connected)
                return "";
            return AutoEnabled(control) || feedback != null ? notice : "";
        }

        public bool AutoEnabled(object control)
        {
            return dispatcher != null && startup != null && startup.Enabled;
        }

        public bool DocsEnabled(object control)
        {
            return dispatcher != null && startup != null && startup.Requested;
        }

        private void Report(string text)
        {
            notice = text;
            var target = dispatcher;
            if (target == null || ribbon == null) return;
            try
            {
                target.BeginInvoke((MethodInvoker)delegate
                {
                    if (ribbon == null || dispatcher != target) return;
                    try
                    {
                        dynamic ui = ribbon;
                        ui.InvalidateControl("FormulaWeaveAuto");
                        ui.InvalidateControl("FormulaWeaveDocs");
                        ui.InvalidateControl("FormulaWeaveDocsState");
                    }
                    catch (Exception error) { HostTrace.Record("docs-ribbon", error); }
                });
            }
            catch (InvalidOperationException) { /* Word закрывает окно. */ }
        }

        public void ToggleAuto(object control, bool pressed) { SetMode(pressed, false); }
        public void ToggleDocs(object control, bool pressed) { SetMode(true, pressed); }

        private void SetMode(bool enabled, bool docsCopy)
        {
            var target = dispatcher;
            if (target == null) return;
            try
            {
                if (target.InvokeRequired)
                    target.BeginInvoke((MethodInvoker)delegate
                    {
                        if (dispatcher == target) ChangeDocsMode(enabled, docsCopy);
                    });
                else ChangeDocsMode(enabled, docsCopy);
            }
            catch (InvalidOperationException) { /* Отключение надстройки. */ }
        }

        private void PrepareDocs(Control owner)
        {
            startup = new DocsStartup(work => owner.BeginInvoke(work), delegate
            {
                if (dispatcher == owner) StartDocs(owner);
            });
            notice = DocsExchange.Loading;
            try { startup.Queue(); }
            catch (Exception error)
            {
                HostTrace.Record("docs-queue", error);
                EndDocs(Failed);
            }
        }

        private void ChangeDocsMode(bool enabled, bool docsCopy)
        {
            if (dispatcher == null || application == null || startup == null) return;
            if (!enabled) { EndDocs(Off); return; }
            try
            {
                if (exchange != null && startup.Requested != docsCopy) exchange.CancelCommand();
                startup.Enable(docsCopy);
                Report(exchange == null ? DocsExchange.Loading : exchange.Status);
            }
            catch (Exception error)
            {
                HostTrace.Record("docs-enable", error);
                EndDocs(Failed);
            }
        }

        private void StartDocs(Control owner)
        {
            if (exchange != null || startup == null || !startup.Enabled) return;
            try
            {
                if (!DocsWebView.Available)
                {
                    EndDocs("Нет модуля обмена. Проверьте комплект.");
                    return;
                }
                DocsService service = null;
                Func<bool> active = () => dispatcher == owner && exchange == service;
                service = new DocsService(new WordSession(application, active, foreground:WordShortcut.Foreground), new DocsClipboard(owner.Handle),
                    new DocsWebView(owner), active, DocsChanged, Schedule);
                exchange = service;
                Report(service.Status);
                service.Start();
            }
            catch (Exception error)
            {
                HostTrace.Record("docs-on", error);
                if (dispatcher == owner) EndDocs(Failed);
            }
        }

        private static IDisposable Schedule(int milliseconds, Action tick)
        {
            var timer = new Timer { Interval = milliseconds };
            timer.Tick += delegate { tick(); };
            timer.Start();
            return timer;
        }

        private void EndDocs(string reason)
        {
            if (startup != null) startup.Disable();
            earlyCopy.End(reason == Off, exchange);
            wordFocus.Dispose();
            var service = exchange;
            exchange = null;
            if (service != null) service.Dispose();
            DismissDocsNotice();
            Report(reason);
        }

        private void DocsChanged(DocsService service)
        {
            if (exchange != service || dispatcher == null) return;
            // A background startup has no result for the visible document.
            bool userMode = service.Generation != 0 && startup != null && startup.Enabled;
            if (!service.Enabled)
            {
                exchange = null;
                if (startup != null) startup.Disable();
            }
            if (userMode) ShowDocsResult(service);
            else if (notice != service.Status) Report(service.Status);
        }

        private void DismissDocsNotice()
        {
            if (feedback != null && !feedback.IsDisposed) feedback.Dispose();
            feedback = null;
        }

        private void ShowDocsResult(DocsService session)
        {
            string title = session.Status, advice = session.Advice;
            int generation = session.Generation;
            if (notice != title) Report(title);
            if (advice == null)
            {
                DismissDocsNotice();
                return;
            }
            // Предупреждение видно и на другой вкладке ленты. Не переводим
            // фокус из Word и не запускаем вложенный цикл сообщений в onAction.
            var source = dispatcher;
            if (source == null) return;
            source.BeginInvoke((MethodInvoker)delegate
            {
                // Две удачные операции могут иметь одинаковый заголовок.
                // Не показываем отложенную подсказку уже другой формулы.
                if (!session.Focused || dispatcher != source || notice != title || session.Generation != generation ||
                    session.Advice != advice || exchange != null && exchange != session) return;
                try
                {
                    DismissDocsNotice();
                    var owner = new Owner((int)((dynamic)application).ActiveWindow.Hwnd);
                    feedback = new DocsNotice(title, advice, delegate { OpenEditor(null); });
                    feedback.Show(owner);
                }
                catch (Exception error) { HostTrace.Record("docs-notice", error); }
            });
        }

        public void DocsCopy(object control, ref bool cancelDefault) { DocsCommand(control, false, ref cancelDefault); }
        public void DocsPaste(object control, ref bool cancelDefault) { DocsCommand(control, true, ref cancelDefault); }

        private void DocsCommand(object control, bool paste, ref bool cancelDefault)
        {
            cancelDefault = false;
            var service = exchange;
            if ((!AutoEnabled(control) && !(paste && earlyCopy.Pending)) ||
                dispatcher == null || dispatcher.InvokeRequired ||
                control == null || !Marshal.IsComObject(control)) return;
            try
            {
                bool automatic = !DocsEnabled(control);
                var focused = WordShortcut.Capture(paste, automatic);
                if (focused == null)
                {
                    if (service == null) return;
                    int prior = service.Generation;
                    service.CancelCommand();
                    if (prior != service.Generation) DocsChanged(service);
                    return;
                }
                var clipboard = new DocsClipboard(dispatcher.Handle);
                if (paste && earlyCopy.RejectPaste(service, () => clipboard.Sequence))
                {
                    cancelDefault = true;
                    Report(PendingCopy);
                    return;
                }
                if (!AutoEnabled(control))
                {
                    // InterruptedCopy can have overlaid the failure notice.
                    // Invalidate the cached label even if that notice did not change.
                    Report(notice == PendingCopy ? Off : notice);
                    return;
                }
                if (service == null || !service.Ready)
                {
                    if (!paste)
                        earlyCopy.Observe(() => new WordSession(application, null, foreground:WordShortcut.Foreground).WholeSelection(),
                            () => clipboard.Sequence);
                    if (service == null) return;
                }
                if (service.Ready && (paste || !automatic))
                {
                    try { wordFocus.Connect(application); }
                    catch (Exception error)
                    {
                        HostTrace.Record("deactivation-unavailable", error);
                        service.CancelCommand();
                        cancelDefault = paste && earlyCopy.RejectPaste(service, () => clipboard.Sequence);
                        if (!paste)
                            earlyCopy.Observe(() => new WordSession(application, null, foreground:WordShortcut.Foreground).WholeSelection(),
                                () => clipboard.Sequence);
                        Report(cancelDefault ? "Новая копия не подтверждена." :
                            "Не удалось проверить смену окна. Используются команды Word.");
                        return;
                    }
                    if (service != exchange || !focused()) { cancelDefault = true; return; }
                    focused = wordFocus.Capture(focused);
                }
                cancelDefault = service.Begin(paste, automatic, focused);
                DocsChanged(service);
            }
            catch (Exception error)
            {
                if (paste) cancelDefault = true;
                HostTrace.Record("docs-command", error);
                if (exchange == service) EndDocs(Failed);
            }
        }
    }
}
