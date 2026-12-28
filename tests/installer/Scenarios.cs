using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace FormulaWeave.Setup
{
    // Tests have no adapters for an actual Windows profile. The fake enforces
    // registry ordering and deletion without touching any registry hive.
    internal sealed class Sandbox : IProductRegistry, IPlatform
    {
        internal readonly Dictionary<string, ProductKey> Keys = new Dictionary<string, ProductKey>();
        internal readonly Layout Paths;
        internal readonly string Root;
        internal bool Machine, MissingRuntime;
        internal int WordCheck, BusyAt;
        internal int Write, FailAt;
        internal Action<ProductKey> DuringCreate;
        internal Action<string> DuringShortcut;

        internal Sandbox(string root)
        {
            Root = root;
            Paths = new Layout(Path.Combine(root, "Мой профиль #1"), Path.Combine(root, "Мои программы"));
            Directory.CreateDirectory(Paths.Programs);
            Directory.CreateDirectory(Path.Combine(Paths.Root, "WebView2"));
            File.WriteAllText(Path.Combine(Paths.Root, "WebView2", "library.txt"), "персональная библиотека");
            File.WriteAllText(Path.Combine(Paths.Programs, "other.lnk"), "другой ярлык");
        }

        internal Engine Engine(Action<string> hook = null) { return new Engine(Paths, this, this, hook); }
        public bool MachineConflict() { return Machine; }
        public ProductKey Read(string path)
        {
            ProductKey item;
            return Keys.TryGetValue(path, out item) ? new ProductKey(path, item) : null;
        }
        private void Fault()
        {
            ++Write;
            if (Write == FailAt) throw new IOException("synthetic registry error");
        }
        public void Create(ProductKey key)
        {
            Fault();
            var parent = Path.GetDirectoryName(key.Path);
            if (Registration.Paths.Contains(parent) && !Keys.ContainsKey(parent)) throw new Exception("parent missing");
            if (DuringCreate != null) DuringCreate(key);
            Keys.Add(key.Path, new ProductKey(key.Path, key));
        }
        public void Delete(ProductKey key)
        {
            Fault();
            if (!key.Same(Read(key.Path))) throw new Exception("changed value");
            if (Keys.Any(k => k.Key.StartsWith(key.Path + "\\"))) throw new Exception("parent still in use");
            Keys.Remove(key.Path);
        }
        public void RequireWordClosed()
        {
            if (++WordCheck == BusyAt) throw new Refusal("Word", 2);
        }
        public void RequireRuntime(string staging)
        {
            if (MissingRuntime) throw new Refusal("WebView2", 4);
            SafePath.Require(Path.Combine(staging, @"web\index.html"), false);
        }
        public void WriteShortcut(string destination, string app)
        {
            var target = Path.Combine(app, @"web\index.html");
            SafePath.Require(target, false);
            File.WriteAllText(destination, target);
            if (DuringShortcut != null) DuringShortcut(destination);
        }

        internal string Snapshot()
        {
            var entries = Directory.EnumerateFileSystemEntries(Root, "*", SearchOption.AllDirectories)
                .Select(p => p + ":" + (Directory.Exists(p) ? "dir" : SafePath.HashFile(p))).ToList();
            foreach (var key in Keys)
            {
                entries.Add(key.Key);
                entries.AddRange(key.Value.Select(pair => key.Key + "/" + pair.Key + "=" + pair.Value));
            }
            return String.Join("\n", entries.OrderBy(x => x));
        }
    }

    internal static class Scenarios
    {
        private static string work;
        private static int examples, assertions, checkpoints;
        private static Package initial, next;
        private static readonly string[] Names = {
            "FormulaWeave.Word.dll", "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll",
            "WebView2Loader.dll", "WebView2-LICENSE.txt", "WebView2-NOTICE.txt", "Uninstall.exe",
            "web/index.html", "web/app.js", "web/app.css", "web/mathlive-fonts.css",
            "web/golos-cyrillic.woff2", "web/golos-latin.woff2", "web/licenses/MathLive.txt",
            "web/licenses/KaTeX.txt", "web/licenses/Golos-OFL-1.1.txt", "web/licenses/xmldom.txt",
            "web/licenses/fflate.txt", "web/fonts/Example.woff2"
        };

        private static void Check(bool success, string reason)
        {
            if (!success) throw new Exception(reason);
            assertions++;
        }
        private static void Reject(Action action, int code = 3)
        {
            try { action(); }
            catch (Refusal error) { Check(error.Code == code, "unexpected refusal " + error.Message); return; }
            throw new Exception("expected rejection");
        }

        private static Sandbox Fresh(bool installed)
        {
            var box = new Sandbox(Path.Combine(work, "test " + (++examples)));
            if (installed)
            {
                box.Engine().Apply(initial);
                box.Keys[Registration.Addin]["LoadBehavior"] = 2;
            }
            box.WordCheck = box.Write = 0;
            return box;
        }

        private static Package Example(string version, string extra = null, string skip = null, string change = null,
            bool listExtra = false, Action<byte[]> capture = null, string omit = null)
        {
            var zip = new MemoryStream();
            var lines = new List<string> { "FormulaWeave/1", version, new string('a', 40) };
            using (var output = new ZipArchive(zip, ZipArchiveMode.Create, true))
            {
                foreach (string name in extra == null ? Names : Names.Concat(new[] { extra }))
                {
                    if (name == omit) continue;
                    byte[] data = Encoding.UTF8.GetBytes(version + ":" + name);
                    if (name != extra || listExtra) lines.Add(SafePath.Hash(new MemoryStream(data)) + "\t" + name);
                    if (name == skip) continue;
                    if (name == change) data[0] ^= 0x20;
                    using (var entry = output.CreateEntry(name).Open()) entry.Write(data, 0, data.Length);
                }
            }
            byte[] content = zip.ToArray();
            if (capture != null) capture(content);
            var catalog = new Catalog(Encoding.UTF8.GetBytes(String.Join("\n", lines)));
            return new Package(catalog, () => new MemoryStream(content, false));
        }

        private static void Lifecycle()
        {
            var box = Fresh(false);
            var engine = box.Engine();
            string clean = box.Snapshot();
            Check(engine.Inspect() == null && engine.Apply(null) == "", "fresh profile");
            Check(engine.Apply(initial) == "", "install");
            var installed = engine.Inspect();
            Check(installed.Keys.Length == 15 && installed.Load == 3 && box.Keys.Count == 15, "fifteen product keys");
            string uri = new Uri(Path.Combine(box.Paths.App, "FormulaWeave.Word.dll")).AbsoluteUri;
            Check(uri.Contains("%23") && uri.Contains("%20") && uri.Contains("%D0"), "escaped path");
            foreach (string path in Registration.Roots)
                Check((string)box.Keys[path][Registration.Marker] == uri, "registration marker");
            foreach (string path in new[] { Registration.Server, Registration.Server + @"\1.0.0.0" })
            {
                var key = box.Keys[path];
                Check((string)key["Class"] == "FormulaWeave.Word.AddIn" && (string)key["CodeBase"] == uri &&
                    (string)key["RuntimeVersion"] == "v4.0.30319", "COM values");
            }
            Check(box.Keys.Keys.OrderBy(x => x).SequenceEqual(Registration.Paths.OrderBy(x => x)),
                "all registration paths");
            Check((string)box.Keys[Registration.PaneProg + @"\CLSID"][""] == Registration.PaneId &&
                (string)box.Keys[Registration.PaneCls + @"\ProgID"][""] == "FormulaWeave.EditorPane" &&
                box.Keys[Registration.PaneCls + @"\Control"].Count == 0, "pane control");
            foreach (string path in new[] { Registration.PaneServer, Registration.PaneServer + @"\1.0.0.0" })
            {
                var key = box.Keys[path];
                Check((string)key["Class"] == "FormulaWeave.Word.EditorPaneControl" &&
                    (string)key["Assembly"] == Registration.Identity && (string)key["CodeBase"] == uri,
                    "pane COM identity");
            }
            Check((string)box.Keys[Registration.Arp]["UninstallString"] ==
                "\"" + Path.Combine(box.Paths.App, "Uninstall.exe") + "\" --remove", "quoted command");
            Check(File.ReadAllText(box.Paths.Shortcut) == Path.Combine(box.Paths.App, @"web\index.html"), "shortcut target");
            string installedSnapshot = box.Snapshot();
            Check(engine.Apply(initial) == "" && box.Snapshot() == installedSnapshot, "repeat install");
            box.Keys[Registration.Addin]["LoadBehavior"] = 2;
            box.Write = 0;
            Check(engine.Apply(next) == "" && box.Write == 2, "update only replaces ARP");
            Check(engine.Inspect().Catalog.Digest == next.Catalog.Digest && engine.Inspect().Load == 2, "preserve opt-out");
            Check(File.ReadAllText(Path.Combine(box.Paths.App, @"web\app.js")).StartsWith("0.2.0"), "updated web content");
            Check(engine.Apply(initial) == "" && engine.Inspect().Load == 2, "rollback version");
            File.Delete(box.Paths.Shortcut);
            Check(engine.Apply(initial) == "" && File.Exists(box.Paths.Shortcut), "restore deleted link");
            Check(engine.Apply(null) == "" && box.Snapshot() == clean, "clean removal");
            Check(engine.Apply(null) == "" && box.Snapshot() == clean, "idempotent removal");

            var old = Fresh(true);
            string list = Path.Combine(old.Paths.App, Catalog.Name);
            var entries = File.ReadAllText(list).Split('\n').Where(x => !x.EndsWith("\tweb/licenses/fflate.txt"));
            File.WriteAllText(list, String.Join("\n", entries));
            File.Delete(Path.Combine(old.Paths.App, @"web\licenses\fflate.txt"));
            old.Keys[Registration.Arp]["FormulaWeaveCatalogSHA256"] = SafePath.HashFile(list);
            Check(old.Engine().Apply(next) == "" && File.Exists(Path.Combine(old.Paths.App, @"web\licenses\fflate.txt")),
                "older installed receipt remains upgradable");
        }

        private static void RollbackSweep(bool installed, Package target)
        {
            var reference = Fresh(installed);
            var steps = new List<string>();
            reference.Engine(steps.Add).Apply(target);
            int writes = reference.Write;
            for (int i = 0; i < steps.Count; ++i)
            {
                var box = Fresh(installed);
                string before = box.Snapshot();
                int position = 0;
                bool injected = false;
                try
                {
                    box.Engine(step =>
                    {
                        if (position++ == i) { injected = true; throw new IOException(step); }
                    }).Apply(target);
                    throw new Exception("missed checkpoint " + i);
                }
                catch (IOException) { Check(injected && before == box.Snapshot(), "rollback " + steps[i]); }
                checkpoints++;
            }
            for (int i = 1; i <= writes; ++i)
            {
                var box = Fresh(installed);
                string before = box.Snapshot();
                box.FailAt = i;
                try { box.Engine().Apply(target); throw new Exception("missed registry fault"); }
                catch (IOException) { Check(before == box.Snapshot(), "registry rollback " + i); }
                checkpoints++;
            }
            for (int i = 1; i <= 3; ++i)
            {
                var box = Fresh(installed);
                string before = box.Snapshot();
                box.BusyAt = i;
                Reject(() => box.Engine().Apply(target), 2);
                Check(before == box.Snapshot(), "Word opened mid-operation");
            }
        }

        private static void Unchanged(Sandbox box, int code, Action action)
        {
            string before = box.Snapshot();
            Reject(action, code);
            Check(before == box.Snapshot(), "unchanged on rejection");
        }
        private static void Conflicts()
        {
            var both = Fresh(true);
            both.Machine = true;
            int steps = 0;
            var engine = both.Engine(step => ++steps);
            Unchanged(both, 3, () => engine.Inspect());
            Unchanged(both, 3, () => engine.Apply(next));
            Unchanged(both, 3, () => engine.Apply(null));
            Check(steps == 0 && both.Write == 0, "machine registration blocks all mutations");

            var concurrent = Fresh(true);
            var recheck = concurrent.Engine(step => { if (step == "staged") concurrent.Machine = true; });
            Unchanged(concurrent, 3, () => recheck.Apply(next));
            Check(concurrent.Write == 0, "new machine registration detected before swap");

            var late = Fresh(false);
            var beforeKeys = late.Engine(step => { if (step == "new-link") late.Machine = true; });
            Unchanged(late, 3, () => beforeKeys.Apply(initial));
            Check(late.Write == 0, "new machine registration detected before HKCU writes");

            var empty = Fresh(false);
            empty.MissingRuntime = true;
            Unchanged(empty, 4, () => empty.Engine().Apply(next));
            empty.MissingRuntime = false;
            empty.Machine = true;
            Unchanged(empty, 3, () => empty.Engine().Apply(initial));
            empty.Machine = false;
            empty.Keys.Add(Registration.Prog, new ProductKey(Registration.Prog) { { Registration.Marker, "file:///elsewhere.dll" } });
            Unchanged(empty, 3, () => empty.Engine().Apply(initial));
            empty.Keys.Clear();
            foreach (var root in new[] { Registration.PaneProg, Registration.PaneCls })
            {
                empty.Keys.Add(root, new ProductKey(root));
                Unchanged(empty, 3, () => empty.Engine().Apply(initial));
                empty.Keys.Clear();
            }
            File.WriteAllText(empty.Paths.Shortcut, "another shortcut");
            Unchanged(empty, 3, () => empty.Engine().Apply(initial));
            var folder = Fresh(false);
            Directory.CreateDirectory(folder.Paths.App);
            File.WriteAllText(Path.Combine(folder.Paths.App, "unrelated.txt"), "keep");
            Unchanged(folder, 3, () => folder.Engine().Apply(initial));

            foreach (Action<Sandbox> change in new Action<Sandbox>[] {
                x => x.Keys[Registration.Arp]["DisplayName"] = "changed",
                x => x.Keys[Registration.Addin]["LoadBehavior"] = "3",
                x => x.Keys[Registration.Cls]["unknown"] = "foreign",
                x => x.Keys.Remove(Registration.Server),
                x => x.Keys[Registration.PaneServer]["Class"] = "foreign",
                x => x.Keys[Registration.PaneCls + @"\Control"]["other"] = "foreign",
                x => {
                    x.Keys[Registration.Prog].Remove("FormulaWeavePane");
                    foreach (var path in Registration.Paths.Where(p =>
                        p.StartsWith(Registration.PaneProg) || p.StartsWith(Registration.PaneCls)))
                        x.Keys.Remove(path);
                },
                x => File.WriteAllText(x.Paths.Shortcut, "new shortcut"),
                x => File.WriteAllText(Path.Combine(x.Paths.App, "personal.txt"), "keep"),
                x => File.WriteAllText(Path.Combine(x.Paths.App, "FormulaWeave.Word.dll"), "other"),
                x => File.WriteAllText(Path.Combine(x.Paths.App, Catalog.Name), "not a receipt")
            })
            {
                var box = Fresh(true);
                change(box);
                Unchanged(box, 3, () => box.Engine().Apply(next));
                Unchanged(box, 3, () => box.Engine().Apply(null));
            }

            var failure = Fresh(false);
            failure.FailAt = 2;
            Reject(() => failure.Engine(step =>
            {
                if (step == "add-key") throw new IOException("rollback will be interrupted");
            }).Apply(initial), 6);
            Check(failure.Keys.Count == 1, "failed rollback signaled");
        }

        private static void InterruptedUpdate()
        {
            var box = Fresh(true);
            string before = box.Snapshot();
            var engine = box.Engine(step =>
            {
                if (step == "delete-key") throw new UnauthorizedAccessException("synthetic access denied");
            });
            try { engine.Apply(next); throw new Exception("expected denied registration"); }
            catch (UnauthorizedAccessException error)
            {
                Check(Engine.Explain(error).Contains("Нет доступа"), "access denied explanation");
                Check(box.Snapshot() == before && engine.Inspect().Catalog.Digest == initial.Catalog.Digest,
                    "restore files, registration, shortcut, opt-out and user library");
                checkpoints++;
            }

            // An unrecognized file arrived in the replacement folder. Restore
            // the old version, preserve that file and report incomplete cleanup.
            var changed = Fresh(true);
            var interrupted = changed.Engine(step =>
            {
                if (step != "new-folder") return;
                File.WriteAllText(Path.Combine(changed.Paths.App, "personal.txt"), "keep");
                throw new OperationCanceledException("synthetic interruption");
            });
            Reject(() => interrupted.Apply(next), 6);
            var recovered = interrupted.Inspect();
            string stage = Directory.GetDirectories(changed.Paths.Root, "new-*").Single();
            Check(File.ReadAllText(Path.Combine(stage, "personal.txt")) == "keep", "preserve unexpected file");
            Check(recovered.Catalog.Digest == initial.Catalog.Digest && recovered.Load == 2 &&
                File.ReadAllText(Path.Combine(changed.Paths.Root, "WebView2", "library.txt")) == "персональная библиотека",
                "old version remains usable after interrupted update");
            checkpoints++;
        }

        private static void PartialFailures()
        {
            foreach (bool foreign in new[] { false, true })
            {
                var box = Fresh(false);
                box.DuringCreate = key =>
                {
                    var partial = new ProductKey(key.Path);
                    if (foreign) partial.Add("foreign", "do not remove");
                    box.Keys.Add(key.Path, partial);
                    throw new IOException("incomplete key write and cleanup");
                };
                Reject(() => box.Engine().Apply(initial), 6);
                Check(box.Write == 1 && box.Keys.Count == 1 &&
                    box.Keys[Registration.Prog].Count == (foreign ? 1 : 0), "unconfirmed key preserved");
                Check(!Directory.Exists(box.Paths.App) && !File.Exists(box.Paths.Shortcut), "other operations reversed");
                checkpoints++;
            }

            foreach (bool changed in new[] { false, true })
            {
                var box = Fresh(false);
                string path = null;
                string content = changed ? "another file" : "partial link";
                box.DuringShortcut = destination =>
                {
                    path = destination;
                    if (changed) return;
                    File.WriteAllText(destination, content);
                    throw new IOException("incomplete save");
                };
                var engine = box.Engine(step =>
                {
                    if (step != "link-staged") return;
                    File.WriteAllText(path, content);
                    throw new IOException("different contents");
                });
                Reject(() => engine.Apply(initial), 6);
                Check(File.ReadAllText(path) == content && box.Write == 0, "unknown link preserved, recovery incomplete");
                Check(!Directory.Exists(box.Paths.App) && !File.Exists(box.Paths.Shortcut), "no live installation");
                checkpoints++;
            }

            var missing = Fresh(false);
            var paths = new Layout(missing.Paths.Local, Path.Combine(missing.Root, @"Пуск\Программы"));
            string before = missing.Snapshot();
            missing.FailAt = 1;
            try { new Engine(paths, missing, missing).Apply(initial); throw new Exception("expected registry error"); }
            catch (IOException) { Check(before == missing.Snapshot(), "remove only newly created empty directories"); }
            checkpoints++;

            var keep = Fresh(false);
            var other = new Layout(keep.Paths.Local, Path.Combine(keep.Root, "Пуск"));
            string document = Path.Combine(other.Programs, "other.txt");
            var preserve = new Engine(other, keep, keep, step =>
            {
                if (step != "new-link") return;
                File.WriteAllText(document, "other");
                throw new IOException("new file in newly created directory");
            });
            Reject(() => preserve.Apply(initial), 6);
            Check(File.ReadAllText(document) == "other" && !File.Exists(other.Shortcut), "no recursive cleanup");
            checkpoints++;
        }

        private static void Packages()
        {
            foreach (string name in new[] { "../bad", @"web\bad.js", "/absolute.txt", "C:/bad.txt",
                "web/file.js:other", "web/CON.css", "web/../bad.js", "web/APP.JS", "web/trailing./file.js" })
            {
                Reject(() => Example("0.1.0", name).Verify());
                Reject(() => Example("0.1.0", name, listExtra: true));
            }
            Reject(() => Example("0.1.0-preview"));
            var installed = Fresh(true);
            string saved = installed.Snapshot();
            var broken = new Package(next.Catalog, () => new MemoryStream(new byte[] { 80, 75, 3, 4 }));
            try { installed.Engine().Apply(broken); throw new Exception("expected invalid ZIP"); }
            catch (InvalidDataException) { Check(installed.Snapshot() == saved, "truncated archive preserves installed version"); }
            Reject(() => Example("0.1.0", skip: "WebView2-NOTICE.txt").Verify());
            Reject(() => Example("0.1.0", omit: "web/licenses/fflate.txt").Verify());
            foreach (bool existing in new[] { false, true })
            {
                var target = Fresh(existing);
                string original = target.Snapshot();
                try
                {
                    target.Engine().Apply(Example("0.2.0", change: "web/app.js"));
                    throw new Exception("changed package accepted");
                }
                catch (Refusal error)
                {
                    string message = Engine.Explain(error);
                    Check(error.Code == 3 && message.Contains("изменён") && message.Contains("доверенного") &&
                        !message.Contains("SHA") && target.Write == 0 && target.Snapshot() == original,
                        "changed package rejected before registration");
                }
            }

            var blocked = Fresh(false);
            string clean = blocked.Snapshot();
            blocked.DuringCreate = key => {
                if (key.Path == Registration.Addin) throw new System.ComponentModel.Win32Exception(1260);
            };
            try { blocked.Engine().Apply(initial); throw new Exception("expected policy denial"); }
            catch (System.ComponentModel.Win32Exception error)
            {
                Check(error.NativeErrorCode == 1260 && blocked.Write > 1 && blocked.Snapshot() == clean &&
                    Engine.Explain(error).Contains("Не отключайте защиту"), "policy denial rolls back registration");
            }

            // A read error on the second pass (after verification) leaves no
            // successfully extracted prefix of the archive on disk.
            byte[] goodBytes = null, badBytes = null;
            Example("0.1.0", capture: bytes => goodBytes = bytes);
            Example("0.1.0", change: "web/app.js", capture: bytes => badBytes = bytes);
            var box = Fresh(false);
            string before = box.Snapshot();
            int pass = 0;
            var split = new Package(initial.Catalog, () => new MemoryStream(++pass == 1 ? goodBytes : badBytes));
            Reject(() => box.Engine().Apply(split));
            Check(before == box.Snapshot(), "cleanup after partial extraction");
        }

        private static void Render(SetupView view, string state, int width, int height, int scale)
        {
            var root = view.Panel;
            root.UpdateLayout();
            root.InvalidateMeasure();
            root.Measure(new Size(width, height));
            int h = Math.Min(height, (int)Math.Ceiling(root.DesiredSize.Height));
            root.Arrange(new Rect(0, 0, width, h));
            root.UpdateLayout();
            var notice = (TextBlock)root.FindName("SignatureNotice");
            bool installing = state == "install" || state == "repeat" || state == "update";
            Check((notice.Visibility == Visibility.Visible) == installing, "publisher notice " + state);
            if (installing)
            {
                var point = notice.TranslatePoint(new Point(), root);
                Check(notice.Text.Contains("без подписи издателя") && notice.ActualHeight > 0 &&
                    point.X >= 0 && point.Y >= 0 && point.Y + notice.ActualHeight <= h &&
                    point.X + notice.ActualWidth <= width &&
                    System.Windows.Automation.AutomationProperties.GetHelpText(view.Proceed) == notice.Text,
                    "publisher notice in fixed area " + state);
            }
            foreach (var button in new[] { view.Proceed, view.Cancel })
            {
                if (button.Visibility == Visibility.Collapsed) continue;
                var peer = new System.Windows.Automation.Peers.ButtonAutomationPeer(button);
                Check(!String.IsNullOrWhiteSpace(peer.GetName()) && peer.GetName() == (string)button.Content,
                    "accessible button name " + state);
                Check(button.IsTabStop && button.Focusable, "button in tab order " + state);
                var position = button.TranslatePoint(new Point(), root);
                Check(button.ActualHeight > 30 && button.ActualWidth > 55 &&
                    position.X >= 0 && position.X + button.ActualWidth <= width &&
                    position.Y >= 0 && position.Y + button.ActualHeight <= h, "unclipped button " + state +
                    " (" + width + "x" + h + ") " + position + " / " + button.RenderSize);
            }
            var image = new RenderTargetBitmap(width * scale, h * scale, 96 * scale, 96 * scale, PixelFormats.Pbgra32);
            image.Render(root);
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(image));
            using (var file = File.Create(Path.Combine(work, state + "-" + width + ".png"))) encoder.Save(file);
        }

        private static void ScreenStates()
        {
            var box = Fresh(true);
            var installed = box.Engine().Inspect();
            var before = box.Snapshot();
            var view = new SetupView();
            foreach (int width in new[] { 552, 336 })
            {
                int height = width == 552 ? 650 : 320;
                int scale = width == 552 ? 1 : 2;
                Action<string> render = state => Render(view, state, width, height, scale);
                view.Intro(null, initial);
                Check(view.Cancel.IsCancel && view.Proceed.IsDefault, "cancel before mutation");
                render("install");
                view.Failure(new UnauthorizedAccessException());
                Check(view.Cancel.IsDefault && !view.Proceed.IsEnabled &&
                    ((TextBlock)view.Panel.FindName("Hint")).Text.Contains("FormulaWeave-Portable"), "denied access offers safe exit");
                view.Failure(new UnauthorizedAccessException(), true);
                Check(!((TextBlock)view.Panel.FindName("Hint")).Text.Contains("Portable"), "denied uninstall");
                view.Intro(installed, initial);
                render("repeat");
                view.Intro(installed, next);
                render("update");
                view.Intro(installed, null);
                Check(!view.Proceed.IsDefault && view.Cancel.IsDefault && view.Cancel.IsCancel, "remove requires confirmation");
                render("remove");
                view.Progress(true);
                Check(!view.Cancel.IsEnabled && !view.Proceed.IsEnabled, "prevent concurrent clicks");
                view.Failure(new Refusal("Сохраните документы и полностью закройте Word. Затем нажмите «Повторить».", 2));
                render("retry");
                view.Failure(new Refusal("Не найден Microsoft Edge WebView2 Runtime. Установите его с сайта Microsoft или обратитесь к администратору.", 4));
                render("runtime");
                view.Success(initial, null, "");
                render("ready");
                view.Success(null, null, "");
                render("removed");
            }
            Console.WriteLine("WPF accessible names, tab stops, keyboard defaults and bounds at both scales OK");
            Check(before == box.Snapshot(), "render and leave without confirmation");
        }

        // Use the ordinary engine and the exact verified payload, with the
        // synthetic registration and shortcut adapters used by the fault tests.
        private static void Candidate(string revision)
        {
            string area = AppDomain.CurrentDomain.BaseDirectory;
            var catalog = new Catalog(File.ReadAllBytes(Path.Combine(area, Catalog.Name)));
            Check(catalog.Revision == revision && catalog.Files.Count == 38, "candidate revision and size");
            var bytes = File.ReadAllBytes(Path.Combine(area, "Payload.zip"));
            var package = new Package(catalog, () => new MemoryStream(bytes, false));
            string root = Path.Combine(area, "candidate");
            SafePath.CreateDirectory(root);
            var box = new Sandbox(root);
            var engine = box.Engine();
            string clean = box.Snapshot();
            Check(engine.Inspect() == null && engine.Apply(package) == "", "install candidate");
            var state = engine.Inspect();
            Check(state != null && state.Catalog.Digest == catalog.Digest &&
                state.Load == 3 && box.Keys.Count == 15, "catalog and registration");
            catalog.Check(box.Paths.App);
            Check(File.ReadAllText(box.Paths.Shortcut) ==
                Path.Combine(box.Paths.App, @"web\index.html"), "shortcut");
            var keys = Registration.Describe(box.Paths.App, catalog, SafePath.HashFile(box.Paths.Shortcut), 3);
            Check(keys.Length == 15 && keys.All(k => k.Same(box.Read(k.Path))), "registry");
            string installed = box.Snapshot();
            Check(engine.Apply(package) == "" && box.Snapshot() == installed, "repeat");
            Check(engine.Apply(null) == "" && engine.Inspect() == null &&
                box.Keys.Count == 0 && box.Snapshot() == clean, "restore");
            Console.WriteLine("Candidate engine OK {0}, {1} files, 15 simulated keys, shortcut, repeat, restore",
                catalog.Revision, catalog.Files.Count);
        }

        [STAThread]
        public static int Main(string[] args)
        {
            try
            {
                if (args.Length == 3 && args[0] == "--combined")
                {
                    Check(Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT") == "github-hosted" &&
                        Environment.GetEnvironmentVariable("GITHUB_SHA") == args[1], "combined runner only");
                    Candidate(args[1]);
                    // Use the installer implementation with a test-only destination.
                    new WindowsPlatform().WriteShortcut(
                        Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "entry.lnk"), args[2]);
                    return 0;
                }
                work = args[0];
                initial = Example("0.1.0");
                next = Example("0.2.0");
                Lifecycle();
                RollbackSweep(false, initial);
                RollbackSweep(true, next);
                RollbackSweep(true, null);
                Conflicts();
                InterruptedUpdate();
                PartialFailures();
                Packages();
                Reject(() => SafePath.Exists(Path.Combine(work, @"junction\child"), true));
                var fake = Fresh(false);
                Reject(() => new Engine(new Layout(Path.Combine(work, "junction"), work), fake, fake).Apply(initial));
                ScreenStates();
                Console.WriteLine("OK: {0} checks, {1} independent profiles, {2} injected failures and 16 offline UI renders.",
                    assertions, examples, checkpoints);
                return 0;
            }
            catch (Exception error) { Console.Error.WriteLine(error); return 1; }
        }
    }
}
