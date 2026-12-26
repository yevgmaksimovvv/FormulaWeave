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
        private const string Failed = "Нет связи. Включите обмен заново.";
        private object ribbon;
        private DocsExchange exchange;
        private DocsWebView converter;
        private Timer deadline;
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
                var view = new DocsWebView(dispatcher);
                converter = view;
                var session = new DocsExchange(new WordSession(application), new DocsClipboard(dispatcher.Handle), view.Post);
                exchange = session;
                var timer = new Timer { Interval = 20000 };
                deadline = timer;
                timer.Tick += delegate
                {
                    if (exchange == session && session.Waiting) DisconnectDocs("Нет ответа. Включите обмен заново.");
                };
                view.Loaded = delegate { if (exchange == session && dispatcher != null) session.Hello(); };
                view.Received = delegate(string message)
                {
                    if (exchange != session || dispatcher == null || !session.Waiting) return;
                    session.Receive(message);
                    if (exchange != session) return;
                    if (!session.Waiting) timer.Stop();
                    ShowDocsResult(session);
                };
                view.Failed = delegate { if (exchange == session) DisconnectDocs(Failed); };
                timer.Start();
                Report(session.Status);
                dispatcher.BeginInvoke((MethodInvoker)view.Start);
            }
            catch (Exception error)
            {
                HostTrace.Record("docs-on", error);
                EndDocs(Failed);
            }
        }

        private void EndDocs(string reason)
        {
            DismissDocsNotice();
            if (exchange != null) exchange.Stop();
            exchange = null;
            CloseDocsChannel();
            Report(reason);
        }

        private void CloseDocsChannel()
        {
            if (deadline != null) deadline.Dispose();
            deadline = null;
            if (converter != null) converter.Dispose();
            converter = null;
        }

        private void DisconnectDocs(string reason)
        {
            var session = exchange;
            session.Disconnect(reason);
            CloseDocsChannel();
            if (!session.GuardingCopy) exchange = null;
            ShowDocsResult(session);
        }

        private void DismissDocsNotice()
        {
            if (feedback != null && !feedback.IsDisposed) feedback.Dispose();
            feedback = null;
        }

        private void ShowDocsResult(DocsExchange session)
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
            var session = exchange;
            if (session == null || (!session.Ready && !session.GuardingCopy) || dispatcher == null || dispatcher.InvokeRequired ||
                control == null || !Marshal.IsComObject(control)) return;
            try
            {
                // Возвращаем ответ Word сразу после отправки запроса. Для
                // неподходящего выделения или буфера остаётся штатная команда.
                int previous = session.Generation;
                cancelDefault = session.Begin(paste);
                if (exchange != session) return;
                if (!session.Ready)
                {
                    CloseDocsChannel();
                    if (!session.GuardingCopy) exchange = null;
                }
                else if (session.Generation != previous)
                {
                    deadline.Stop();
                    if (session.Waiting)
                    {
                        deadline.Interval = 8000;
                        deadline.Start();
                    }
                }
                ShowDocsResult(session);
            }
            catch (Exception error)
            {
                HostTrace.Record("docs-command", error);
                EndDocs(Failed);
            }
        }
    }
}
