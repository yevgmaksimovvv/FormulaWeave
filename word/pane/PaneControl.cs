using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace FormulaWeave.Word
{
    [ComVisible(true), Guid("589A5C7A-2C78-4BA8-84C6-90B072C193A5"), ProgId("FormulaWeave.PaneControl")]
    [ClassInterface(ClassInterfaceType.AutoDispatch)]
    public sealed class PaneControl : UserControl
    {
        private WebView2 view;
        private Action<string> pending;
        internal Func<string, string> Dispatch;
        internal Action InvalidatedTarget;
        internal bool HasBrowser { get { return view != null; } }

        public PaneControl()
        {
            HostTrace.Record("pane-control");
            VisibleChanged += delegate { if (!Visible) InvalidatedTarget?.Invoke(); };
        }

        private void Finish(string result)
        {
            var callback = pending;
            pending = null;
            callback?.Invoke(result);
        }

        private void Stop()
        {
            InvalidatedTarget?.Invoke();
            var old = view;
            view = null;
            old?.Dispose();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                pending = null;
                Dispatch = null;
                Stop();
                InvalidatedTarget = null;
            }
            base.Dispose(disposing);
        }

        private void Failed(WebView2 owner, Exception error = null)
        {
            if (owner != view || IsDisposed) return;
            HostTrace.Record("pane-webview-failed", error);
            Stop();
            Controls.Add(new Label { Dock = DockStyle.Fill, Text = "WebView2 недоступен. Команды отключены." });
            Finish("webview-failed");
        }

        internal async void Start(bool fail, Action<string> done)
        {
            if (view != null && !fail) { done("existing"); return; }
            Stop();
            while (Controls.Count > 0) Controls[0].Dispose();
            pending = done;
            var browser = new WebView2 { Dock = DockStyle.Fill };
            view = browser;
            try
            {
                var root = WebViewRuntime.PrepareLoader();
                // Ask the loader for a missing fixed runtime in the proof directory.
                browser.CreationProperties = new CoreWebView2CreationProperties {
                    UserDataFolder = Path.Combine(root, "profile"),
                    BrowserExecutableFolder = fail ? Path.Combine(root, Guid.NewGuid().ToString("N")) : null
                };
                Controls.Add(browser);
                await browser.EnsureCoreWebView2Async();
                if (browser != view || IsDisposed) return;
                browser.AllowExternalDrop = false;
                var core = browser.CoreWebView2;
                var settings = core.Settings;
                settings.AreHostObjectsAllowed = false;
                settings.AreDevToolsEnabled = false;
                settings.AreBrowserAcceleratorKeysEnabled = false;
                settings.AreDefaultContextMenusEnabled = false;
                settings.AreDefaultScriptDialogsEnabled = false;
                settings.IsStatusBarEnabled = false;
                settings.IsWebMessageEnabled = true;
                core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
                core.WebResourceRequested += Resource;
                bool navigated = false;
                core.NavigationStarting += (s, e) => {
                    if (navigated || e.Uri != OfflineSite.Entry) e.Cancel = true;
                    navigated = true;
                };
                core.FrameNavigationStarting += (s, e) => e.Cancel = true;
                core.NewWindowRequested += (s, e) => e.Handled = true;
                core.LaunchingExternalUriScheme += (s, e) => e.Cancel = true;
                core.DownloadStarting += (s, e) => e.Cancel = e.Handled = true;
                core.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
                core.ProcessFailed += (s, e) => Later(browser, () => Failed(browser));
                core.NavigationCompleted += (s, e) => { if (!e.IsSuccess) Later(browser, () => Failed(browser)); };
                core.WebMessageReceived += (s, e) => {
                    if (view != browser || !ReferenceEquals(core, s) || e.Source != OfflineSite.Entry) return;
                    string json = e.WebMessageAsJson;
                    if (json.Length <= 32768) Later(browser, () => Receive(core, json));
                };
                core.Navigate(OfflineSite.Entry);
            }
            catch (Exception error) { Failed(browser, error); }
        }

        private static void Resource(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            string uri = e.Request.Uri;
            string file = uri == OfflineSite.Entry ? "index.html" :
                uri == OfflineSite.Origin + "probe.js" ? "probe.js" : null;
            var stream = file != null && e.Request.Method == "GET" ?
                typeof(PaneControl).Assembly.GetManifestResourceStream("FormulaWeave.Pane." + file) : null;
            string mime = file == "index.html" ? "text/html" : "text/javascript";
            e.Response = ((CoreWebView2)sender).Environment.CreateWebResourceResponse(stream,
                stream == null ? 403 : 200, stream == null ? "Forbidden" : "OK",
                "Content-Type: " + mime + "; charset=utf-8\r\n" + OfflineSite.Policy);
        }

        private void Later(WebView2 owner, Action action)
        {
            if (owner != view || IsDisposed) return;
            try
            {
                BeginInvoke((MethodInvoker)delegate {
                    if (owner != view || IsDisposed) return;
                    try { action(); }
                    catch (Exception error) { Failed(owner, error); }
                });
            }
            catch (InvalidOperationException) { /* Word has already destroyed the host. */ }
        }

        internal void Command(string action, Action<string> done)
        {
            if (view == null || view.CoreWebView2 == null || pending != null) { done("unavailable"); return; }
            view.Focus();
            if (!ContainsFocus) { done("focus-failed"); return; }
            pending = done;
            view.CoreWebView2.PostWebMessageAsString(action);
        }

        private void Receive(CoreWebView2 core, string json)
        {
            if (core.Source != OfflineSite.Entry || !ReferenceEquals(view.CoreWebView2, core)) return;
            if (json == "\"ready\"" || json == "\"read\"" || json == "\"replaced\"" || json == "\"rejected\"" ||
                json == "\"unknown\"" || json == "\"focused\"" || json == "\"focus-failed\"")
            {
                Finish(json.Trim('"'));
                return;
            }
            var response = Dispatch(json);
            if (response != null && view != null && ReferenceEquals(view.CoreWebView2, core))
                core.PostWebMessageAsJson(response);
        }
    }
}
