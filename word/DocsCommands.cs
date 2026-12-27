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
        private DocsService exchange;
        private DocsNotice feedback;
        private string notice = Off;

        public void DocsLoad(object ui) { ribbon = ui; }
        public string DocsStatus(object control) { return notice; }
        public bool DocsEnabled(object control) { return exchange != null; }

        private void Report(string text)
        {
            notice = text;
            var target = dispatcher;
            if (target == null || ribbon == null) return;
            try
            {
                target.BeginInvoke((MethodInvoker)delegate
                {
                    if (ribbon == null || dispatcher == null) return;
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
                    target.BeginInvoke((MethodInvoker)delegate { ChangeDocsMode(pressed); });
                else ChangeDocsMode(pressed);
            }
            catch (InvalidOperationException) { /* Отключение надстройки. */ }
        }

        private void ChangeDocsMode(bool enabled)
        {
            if (dispatcher == null || application == null) return;
            if (!enabled) { EndDocs(Off); return; }
            if (exchange != null) return;
            try
            {
                if (!DocsWebView.Available) { Report("Нет модуля обмена. Проверьте комплект."); return; }
                if ((int)((dynamic)application).Documents.Count == 0) { Report("Сначала откройте документ"); return; }
                var owner = dispatcher;
                if (owner == null || exchange != null) return;
                DocsService service = null;
                Func<bool> active = () => dispatcher == owner && exchange == service;
                service = new DocsService(new WordSession(application, active), new DocsClipboard(owner.Handle),
                    new DocsWebView(owner), active, DocsChanged, Schedule);
                exchange = service;
                Report(service.Status);
                owner.BeginInvoke((MethodInvoker)service.Start);
            }
            catch (Exception error)
            {
                HostTrace.Record("docs-on", error);
                EndDocs(Failed);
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
            var service = exchange;
            exchange = null;
            if (service != null) service.Dispose();
            DismissDocsNotice();
            Report(reason);
        }

        private void DocsChanged(DocsService service)
        {
            if (exchange != service || dispatcher == null) return;
            if (!service.Enabled) exchange = null;
            ShowDocsResult(service);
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
            if (dispatcher == null) return;
            dispatcher.BeginInvoke((MethodInvoker)delegate
            {
                // Две удачные операции могут иметь одинаковый заголовок.
                // Не показываем отложенную подсказку уже другой формулы.
                if (dispatcher == null || notice != title || session.Generation != generation ||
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
            if (service == null || dispatcher == null || dispatcher.InvokeRequired ||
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
