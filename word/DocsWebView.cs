using System;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace FormulaWeave.Word
{
    // В отдельном приватном профиле доступны только встроенные оболочка и
    // скрипт обмена. Экземпляр Bridge редактора сюда не передаётся.
    internal sealed class DocsWebView : IDocsConverter
    {
        internal const string Entry = OfflineSite.Origin + "word-exchange.html";
        internal const string Script = OfflineSite.Origin + "word-exchange.js";
        private const string Resource = "FormulaWeave.Word.Exchange.js";
        private static readonly byte[] Html = Encoding.UTF8.GetBytes(
            "<!doctype html><meta charset=utf-8><title>FormulaWeave</title><script src=\"word-exchange.js\"></script>");
        private readonly Control owner;
        private CoreWebView2Controller controller;
        private CoreWebView2 core;
        private bool navigated, closed;
        private Action Loaded;
        private Action<string> Received;
        private Action Failed;

        internal DocsWebView(Control owner) { this.owner = owner; }

        internal static bool Available
        {
            get { return typeof(DocsWebView).Assembly.GetManifestResourceInfo(Resource) != null; }
        }

        internal static Stream Open(string method, string uri, out string type)
        {
            type = "text/plain";
            if (method != "GET") return null;
            if (uri == Entry)
            {
                type = "text/html; charset=utf-8";
                return new MemoryStream(Html, false);
            }
            if (uri != Script) return null;
            type = "text/javascript; charset=utf-8";
            return typeof(DocsWebView).Assembly.GetManifestResourceStream(Resource);
        }

        private void Later(Action callback)
        {
            if (closed) return;
            try
            {
                owner.BeginInvoke((MethodInvoker)delegate
                {
                    if (closed) return;
                    try { callback(); }
                    catch (Exception) { if (!closed) Failed(); }
                });
            }
            catch (InvalidOperationException) { /* Word завершает работу. */ }
        }

        public async void Start(Action loaded, Action<string> received, Action failed)
        {
            if (closed) return;
            Loaded = loaded;
            Received = received;
            Failed = failed;
            try
            {
                WebViewRuntime.PrepareLoader();
                var environment = await CoreWebView2Environment.CreateAsync(null, WebViewRuntime.BrowserData);
                if (closed || owner.IsDisposed || owner.InvokeRequired)
                {
                    if (!closed) Later(Failed);
                    return;
                }
                var options = environment.CreateCoreWebView2ControllerOptions();
                options.IsInPrivateModeEnabled = true;
                options.ProfileName = "DocsExchange";
                var view = await environment.CreateCoreWebView2ControllerAsync(owner.Handle, options);
                if (closed || owner.IsDisposed) { view.Close(); return; }
                controller = view;
                controller.IsVisible = false;
                core = controller.CoreWebView2;
                var settings = core.Settings;
                settings.AreHostObjectsAllowed = false;
                settings.IsWebMessageEnabled = true;
                settings.AreDefaultContextMenusEnabled = false;
                settings.AreBrowserAcceleratorKeysEnabled = false;
                settings.AreDevToolsEnabled = false;
                settings.AreDefaultScriptDialogsEnabled = false;
                settings.IsStatusBarEnabled = false;
                core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
                core.WebResourceRequested += Request;
                core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e)
                {
                    if (navigated || e.Uri != Entry) e.Cancel = true;
                    else navigated = true;
                };
                core.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs e)
                {
                    if (closed) return;
                    Later(e.IsSuccess && core.Source == Entry ? Loaded : Failed);
                };
                core.FrameNavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) { e.Cancel = true; };
                core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
                core.LaunchingExternalUriScheme += delegate(object s, CoreWebView2LaunchingExternalUriSchemeEventArgs e) { e.Cancel = true; };
                core.DownloadStarting += delegate(object s, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; e.Handled = true; };
                core.PermissionRequested += delegate(object s, CoreWebView2PermissionRequestedEventArgs e)
                {
                    e.State = CoreWebView2PermissionState.Deny;
                };
                core.ProcessFailed += delegate { Later(Failed); };
                core.WebMessageReceived += Message;
                core.Navigate(Entry);
            }
            catch (Exception error)
            {
                HostTrace.Record("docs-start-failed", error);
                Later(Failed);
            }
        }

        private void Request(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            string type;
            Stream body = Open(e.Request.Method, e.Request.Uri, out type);
            e.Response = ((CoreWebView2)sender).Environment.CreateWebResourceResponse(body,
                body == null ? 403 : 200, body == null ? "Forbidden" : "OK",
                "Content-Type: " + type + "\r\n" + OfflineSite.Policy);
        }

        private void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (closed || !Object.ReferenceEquals(sender, core) || e.Source != Entry || core.Source != Entry) return;
            string message = e.WebMessageAsJson;
            if (message.Length > 1024 * 1024) return;
            // После выхода из обработчика WebView2 возвращаемся на STA Word.
            Later(delegate { if (core.Source == Entry) Received(message); });
        }

        public void Post(string json)
        {
            if (closed || core == null || core.Source != Entry) throw new InvalidOperationException();
            core.PostWebMessageAsJson(json);
        }

        public void Dispose()
        {
            if (closed) return;
            closed = true;
            if (controller != null)
            {
                try { controller.Close(); }
                catch (Exception) { /* Может быть уже закрыт WebView2. */ }
            }
            core = null;
            controller = null;
            Loaded = Failed = null;
            Received = null;
        }
    }
}
