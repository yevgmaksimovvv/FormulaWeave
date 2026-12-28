using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace FormulaWeave.Word
{
    public partial interface IRibbonCommands
    {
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

    public sealed partial class AddIn
    {
        private const string Off = "Обмен выключен";
        private const string Failed = DocsService.Failed;
        private object ribbon;
        private DocsStartup startup;
        private DocsService exchange;
        private DocsNotice feedback;
        private string notice = Off;

        public void DocsLoad(object ui) { ribbon = ui; }
        public string DocsStatus(object control) { return DocsEnabled(control) ? notice : Off; }

        public string DocsDiagnostics(object control)
        {
            bool enabled = DocsEnabled(control);
            string mode = enabled ? "Обмен включён. Перед вставкой проверьте результат копирования." :
                "Обмен выключен. Копирование и вставка работают как обычно в Word.";
            string state = !enabled && notice == DocsExchange.Connected ? "Преобразователь подготовлен." : notice;
            return mode + (state == Off ? "" : " Диагностика — " + state);
        }

        public string DocsResult(object control)
        {
            if (notice == Off || notice == DocsExchange.Loading || notice == DocsExchange.Connected)
                return "";
            return DocsEnabled(control) || feedback != null ? notice : "";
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
                        ui.InvalidateControl("FormulaWeaveDocs");
                        ui.InvalidateControl("FormulaWeaveDocsState");
                    }
                    catch (Exception error) { HostTrace.Record("docs-ribbon", error); }
                });
            }
            catch (InvalidOperationException) { /* Word закрывает окно. */ }
        }

        public void ToggleDocs(object control, bool pressed)
        {
            var target = dispatcher;
            if (target == null) return;
            try
            {
                if (target.InvokeRequired)
                    target.BeginInvoke((MethodInvoker)delegate
                    {
                        if (dispatcher == target) ChangeDocsMode(pressed);
                    });
                else ChangeDocsMode(pressed);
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

        private void ChangeDocsMode(bool enabled)
        {
            if (dispatcher == null || application == null || startup == null) return;
            if (!enabled) { EndDocs(Off); return; }
            try
            {
                startup.Enable();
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
                service = new DocsService(new WordSession(application, active), new DocsClipboard(owner.Handle),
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
            bool userMode = startup != null && startup.Requested;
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
                if (dispatcher != source || notice != title || session.Generation != generation ||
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
            // Подготовка сама по себе не разрешает перехват команд Word.
            // Begin также сохраняет защиту прежней копии после разрыва связи.
            if (!DocsEnabled(control) || service == null || dispatcher == null || dispatcher.InvokeRequired ||
                control == null || !Marshal.IsComObject(control)) return;
            try
            {
                cancelDefault = service.Begin(paste);
                DocsChanged(service);
            }
            catch (Exception error)
            {
                HostTrace.Record("docs-command", error);
                EndDocs(Failed);
            }
        }
    }
}
