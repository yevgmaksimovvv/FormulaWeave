using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace FormulaWeave.Word
{
    internal sealed class OfflineSite
    {
        internal const string Origin = "https://formulaweave.invalid/";
        internal const string Entry = Origin + "index.html";
        internal const string Policy =
            "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
            "font-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; " +
            "form-action 'none'; frame-src 'none'; frame-ancestors 'none'; worker-src 'none'\r\n" +
            "X-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer";

        private static readonly Dictionary<string, string> Types = new Dictionary<string, string>
        {
            {".html", "text/html; charset=utf-8"}, {".css", "text/css; charset=utf-8"},
            {".js", "text/javascript; charset=utf-8"}, {".woff2", "font/woff2"},
            {".svg", "image/svg+xml"}, {".png", "image/png"}, {".ico", "image/x-icon"}
        };
        private readonly Dictionary<string, byte[]> files = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        private long remaining = 32 * 1024 * 1024;

        internal OfflineSite(string root)
        {
            Read(new DirectoryInfo(root), "", 0);
            if (!files.ContainsKey(Entry)) throw new InvalidDataException();
        }

        // Snapshot the allowed files once. Never resolve a path supplied by a web request.
        private void Read(DirectoryInfo directory, string prefix, int depth)
        {
            if (depth > 8 || (directory.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException();
            foreach (var item in directory.EnumerateFileSystemInfos())
            {
                if ((item.Attributes & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
                string path = prefix + Uri.EscapeDataString(item.Name);
                if (item is DirectoryInfo)
                {
                    Read((DirectoryInfo)item, path + "/", depth + 1);
                    continue;
                }
                if (!Types.ContainsKey(item.Extension) || (item.Extension == ".html" && path != "index.html")) continue;
                if (files.Count >= 512 || ((FileInfo)item).Length > remaining) throw new InvalidDataException();
                byte[] contents = File.ReadAllBytes(item.FullName);
                remaining -= contents.Length;
                if (remaining < 0) throw new InvalidDataException();
                files.Add(Origin + path, contents);
            }
        }

        internal Stream Open(string method, string uri, out string type)
        {
            type = "text/plain";
            byte[] data;
            if (method != "GET" || uri == null || !files.TryGetValue(uri, out data)) return null;
            type = Types[Path.GetExtension(uri)];
            return new MemoryStream(data, false);
        }
    }

    internal static class WebViewRuntime
    {
        private static bool configuredLoader;

        internal static string PrepareLoader()
        {
            string folder = Path.GetDirectoryName(typeof(AddIn).Assembly.Location);
            if (!configuredLoader)
            {
                CoreWebView2Environment.SetLoaderDllFolderPath(folder);
                configuredLoader = true;
            }
            return folder;
        }

        internal static string BrowserData
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "FormulaWeave", "WebView2"); }
        }
    }

    internal sealed class EditorForm : Form
    {
        private readonly EditorSurface surface;
        private bool focused;

        internal EditorForm(object application, object window, Func<bool> active = null)
        {
            Text = "FormulaWeave";
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Dpi;
            MinimumSize = new Size(640, 480);
            Size work = Screen.FromPoint(Cursor.Position).WorkingArea.Size;
            Size = new Size(Math.Min(1180, work.Width - 48), Math.Min(840, work.Height - 48));
            ShowIcon = false;
            ShowInTaskbar = false;
            surface = new EditorSurface(application, window,
                () => focused && WindowState != FormWindowState.Minimized && (active == null || active()),
                active != null);
            surface.TextChanged += delegate { Text = surface.Text; };
            Controls.Add(surface);
            Shown += delegate { surface.Start(); };
            Activated += delegate { focused = true; };
            Deactivate += delegate { focused = false; InvalidateTarget(); };
            Resize += delegate { if (WindowState == FormWindowState.Minimized) InvalidateTarget(); };
        }

        internal void InvalidateTarget() { surface.ResetTools(); }

        internal void PollSelection()
        {
            if (focused && Visible && WindowState != FormWindowState.Minimized)
                surface.PollSelection();
        }
    }

    // One offline editor per lifetime. Never recycle a browser across Word targets.
    internal sealed class EditorSurface : UserControl
    {
        private readonly WebView2 view;
        private readonly object application, wordWindow, document;
        private EditorBridge bridge;
        private readonly Func<bool> active;
        private readonly bool fixedTarget;
        internal bool Failed { get; private set; }
        private bool started;
        private readonly OfflineSite site;
        private readonly bool docked;
        private bool pageLoaded, quickPending;
        private bool navigated;
        private ulong initialNavigation;

        internal EditorSurface(object application, object window, Func<bool> active, bool fixedTarget, object expectedDocument = null)
        {
            Dock = DockStyle.Fill;
            this.active = active;
            this.fixedTarget = fixedTarget;
            docked = expectedDocument != null;
            // Bind before the asynchronous WebView startup. Another Word
            // window may become active while its controller is starting.
            this.application = application;
            wordWindow = window;
            document = expectedDocument ?? (object)((dynamic)window).Document;
            site = new OfflineSite(Path.Combine(WebViewRuntime.PrepareLoader(), "web"));
            view = new WebView2 { Dock = DockStyle.Fill };
            view.CreationProperties = new CoreWebView2CreationProperties
            {
                UserDataFolder = WebViewRuntime.BrowserData
            };
            Controls.Add(view);
            view.Leave += delegate { quickPending = false; };
            VisibleChanged += delegate { if (!Visible) ResetTools(); };
        }

        internal bool Matches(object app, object window, object expectedDocument)
        {
            return Object.ReferenceEquals(application, app) && Object.ReferenceEquals(wordWindow, window) &&
                Object.ReferenceEquals(document, expectedDocument);
        }

        private bool CurrentPage(CoreWebView2 core)
        {
            return !IsDisposed && !Disposing && Visible && !Failed &&
                !view.IsDisposed && Object.ReferenceEquals(view.CoreWebView2, core) && core.Source == OfflineSite.Entry;
        }

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        // Focus the control only on the explicit request. A late page
        // load may initialise the field only if we still own that focus.
        internal void QuickEdit()
        {
            if (!docked || !active() || IsDisposed || view.IsDisposed || !Visible) return;
            int hwnd = (int)((dynamic)wordWindow).Hwnd;
            if (hwnd == 0 || !active() || GetForegroundWindow() != new IntPtr(hwnd)) return;
            if (!view.Focus()) return;
            quickPending = true;
            if (pageLoaded) DeliverQuick(view.CoreWebView2);
        }

        private void DeliverQuick(CoreWebView2 core)
        {
            if (!quickPending) return;
            quickPending = false;
            if (core != null && active() && PanelFocused() && CurrentPage(core))
                core.PostWebMessageAsJson("{\"action\":\"editor.quick\"}");
        }

        private bool PanelFocused()
        {
            int hwnd = (int)((dynamic)wordWindow).Hwnd;
            return !IsDisposed && !view.IsDisposed && view.ContainsFocus &&
                hwnd != 0 && GetForegroundWindow() == new IntPtr(hwnd);
        }

        private long invalidation;

        private bool NotifyAddress(EditorBridge dispatcher, CoreWebView2 core)
        {
            if (bridge != dispatcher || !CurrentPage(core)) return false;
            bool posted = dispatcher.NotifyAddress(delegate {
                core.PostWebMessageAsJson("{\"action\":\"address.changed\"}");
            });
            if (posted && bridge == dispatcher && Text != dispatcher.Caption)
                Text = dispatcher.Caption;
            return posted;
        }

        internal void PollSelection()
        {
            var dispatcher = bridge;
            if (dispatcher == null || !fixedTarget || IsDisposed || Disposing || !Visible || view.IsDisposed) return;
            var core = view.CoreWebView2;
            if (core == null || !CurrentPage(core)) return;
            dispatcher.PollSelection(delegate {
                if (bridge == dispatcher && CurrentPage(core))
                    core.PostWebMessageAsJson("{\"action\":\"selection.changed\"}");
            });
            NotifyAddress(dispatcher, core);
        }

        internal void ResetTools()
        {
            quickPending = false;
            invalidation++;
            if (bridge == null) return;
            bridge.ResetTools();
            try
            {
                if (!Disposing && !IsDisposed && !view.IsDisposed && view.CoreWebView2 != null &&
                    view.CoreWebView2.Source == OfflineSite.Entry)
                    view.CoreWebView2.PostWebMessageAsJson("{\"action\":\"tools.invalidated\"}");
            }
            catch (Exception error) { HostTrace.Record("tools-reset", error); }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && bridge != null)
            {
                bridge.Dispose();
                bridge = null;
            }
            base.Dispose(disposing);
        }

        internal async void Start()
        {
            if (started || IsDisposed || Disposing) return;
            started = true;
            try
            {
                HostTrace.Record("webview-starting");
                await view.EnsureCoreWebView2Async();
                HostTrace.Record("webview-ready");
                if (IsDisposed || Disposing) return;
                view.AllowExternalDrop = false;
                var core = view.CoreWebView2;
                var settings = core.Settings;
                settings.AreHostObjectsAllowed = false;
                settings.IsWebMessageEnabled = true;
                settings.AreDefaultContextMenusEnabled = false;
                settings.AreBrowserAcceleratorKeysEnabled = false;
                settings.AreDevToolsEnabled = false;
                settings.IsStatusBarEnabled = false;
                settings.AreDefaultScriptDialogsEnabled = false;
                core.Profile.IsGeneralAutofillEnabled = false;
                core.Profile.IsPasswordAutosaveEnabled = false;
                core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
                core.WebResourceRequested += Resource;
                core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e)
                {
                    if (navigated || e.Uri != OfflineSite.Entry) e.Cancel = true;
                    else { navigated = true; initialNavigation = e.NavigationId; }
                };
                core.FrameNavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) { e.Cancel = true; };
                core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
                core.LaunchingExternalUriScheme += delegate(object s, CoreWebView2LaunchingExternalUriSchemeEventArgs e) { e.Cancel = true; };
                core.DownloadStarting += delegate(object s, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; e.Handled = true; };
                core.PermissionRequested += delegate(object s, CoreWebView2PermissionRequestedEventArgs e)
                {
                    e.State = CoreWebView2PermissionState.Deny;
                };
                var dispatcher = new EditorBridge(application, core, document, wordWindow,
                    delegate { return CurrentPage(core) && active(); }, fixedTarget: fixedTarget, foreground: PanelFocused);
                if (IsDisposed || Disposing) { dispatcher.Dispose(); return; }
                bridge = dispatcher;
                Text = bridge.Caption;
                core.ProcessFailed += delegate { Fail(); };
                core.NavigationCompleted += (s, e) => {
                    if (e.NavigationId != initialNavigation) return;
                    if (!e.IsSuccess) { Fail(); return; }
                    if (!docked || bridge != dispatcher || IsDisposed || Disposing || Failed) return;
                    try
                    {
                        if (core.Source != OfflineSite.Entry) return;
                        pageLoaded = true;
                        core.PostWebMessageAsJson("{\"action\":\"navigation.available\"}");
                        DeliverQuick(core);
                    }
                    catch (Exception error) { HostTrace.Record("quick-ready", error); }
                };
                core.WebMessageReceived += Message;
                core.Navigate(OfflineSite.Entry);
                HostTrace.Record("navigation-started");
            }
            catch (Exception error)
            {
                HostTrace.Record("webview-failed", error);
                Fail();
            }
        }

        private void Fail()
        {
            if (Failed || IsDisposed || Disposing) return;
            Failed = true;
            if (bridge != null) { bridge.Dispose(); bridge = null; }
            // Leave the WebView callback before destroying its controller.
            if (!IsHandleCreated) { ShowFailure(); return; }
            try { BeginInvoke((MethodInvoker)ShowFailure); }
            catch (InvalidOperationException error) { HostTrace.Record("webview-closed", error); }
        }

        private void ShowFailure()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                view.Dispose();
                Controls.Add(new Label {
                    AutoSize = false, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
                    Text = "Не удалось запустить локальный редактор.\r\nПроверьте установку Microsoft Edge WebView2 Runtime и комплект файлов FormulaWeave."
                });
            }
            catch (Exception error) { HostTrace.Record("webview-closed", error); }
        }

        private void Resource(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            var environment = ((CoreWebView2)sender).Environment;
            string type;
            Stream body = site.Open(e.Request.Method, e.Request.Uri, out type);
            e.Response = environment.CreateWebResourceResponse(body, body == null ? 403 : 200,
                body == null ? "Forbidden" : "OK", "Content-Type: " + type + "\r\n" + OfflineSite.Policy);
        }

        private void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (IsDisposed || Disposing) return;
            HostTrace.Record("web-message");
            try
            {
                var core = view.CoreWebView2;
                if (bridge == null || core == null || !Object.ReferenceEquals(sender, core) ||
                    e.Source != OfflineSite.Entry || !CurrentPage(core)) return;
                long before = invalidation;
                var dispatcher = bridge;
                string result = dispatcher.Dispatch(sender, e.Source, core.Source, e.WebMessageAsJson);
                // Suppress a reply tied to the revoked address. The notice
                // cancels pending requests, including an uncertain write.
                if (fixedTarget && NotifyAddress(dispatcher, core)) return;
                if (result != null && bridge == dispatcher && before == invalidation && CurrentPage(core))
                {
                    core.PostWebMessageAsJson(result);
                    if (bridge != null && Text != bridge.Caption) Text = bridge.Caption;
                }
            }
            // A close or a renderer failure can race with the Word call. Do not
            // retry the write or propagate a dead WebView exception into Office.
            catch (InvalidOperationException error) { HostTrace.Record("webview-closed", error); }
            catch (System.Runtime.InteropServices.COMException error) { HostTrace.Record("webview-unavailable", error); }
        }
    }
}
