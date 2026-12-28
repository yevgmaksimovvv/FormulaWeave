using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    internal static partial class Tests
    {
        private sealed class Alarm : IDisposable
        {
            internal Action Tick;
            internal int Delay;
            internal bool Cancelled;
            public void Dispose() { Cancelled = true; }
        }

        // Intentionally keep callbacks callable after Dispose to model queued
        // WebView messages and WM_TIMER delivered after a newer action.
        private sealed class ServiceCase : IDocsConverter
        {
            internal readonly FakeWord App;
            internal readonly MemoryClipboard Clipboard = new MemoryClipboard { Value = "prior" };
            internal readonly DocsService Service;
            internal bool Active = true, ThrowOnStart;
            internal int Starts, Closes, Posts, Notifications;
            internal long Time;
            internal Alarm Timer;
            internal Action Loaded, Fail;
            internal Action<string> Receive;
            private Dictionary<string, object> request;

            internal ServiceCase(FakeWord app, bool realTime = false)
            {
                App = app;
                Func<long> clock = () => Time;
                Service = new DocsService(new WordSession(app, () => Active), Clipboard, this, () => Active,
                    delegate { Notifications++; }, (delay, tick) => Timer = new Alarm { Tick = tick, Delay = delay },
                    realTime ? null : clock);
            }

            public void Start(Action loaded, Action<string> receive, Action fail)
            {
                Starts++;
                if (ThrowOnStart) throw new InvalidOperationException();
                Loaded = loaded;
                Receive = receive;
                Fail = fail;
            }

            public void Post(string json)
            {
                Posts++;
                request = (Dictionary<string, object>)Json.DeserializeObject(json);
            }

            public void Dispose() { Closes++; }

            internal string Ready()
            {
                return Json.Serialize(new { id = request["id"], kind = "ready" });
            }

            internal string Reply(bool paste)
            {
                return Json.Serialize(new { id = request["id"], token = request["token"],
                    kind = paste ? "paste" : "copy", value = paste ? Fraction("x") : Latex });
            }

            internal void Connect()
            {
                Service.Start();
                Loaded();
                Receive(Ready());
                Check(Service.Ready && Posts == 1 && Timer.Cancelled, "one private handshake");
            }

            internal bool Untouched
            {
                get { return Clipboard.Probes + Clipboard.Reads + Clipboard.Attempts + Clipboard.Versions == 0; }
            }

            internal bool Unchanged
            {
                get { return Clipboard.Value == "prior" && Clipboard.Writes == 0 && App.ActiveDocument.Writes == 0; }
            }
        }

        // Compare dispatcher scheduling and a synthetic handshake separately.
        // No real process, document, WebView2 or operating system clipboard.
        private static void CompareStartup()
        {
            var samples = new List<object>();
            for (int pair = -1; pair < 20; pair++)
                foreach (bool withDocument in new[] { false, true })
                    foreach (bool prepare in new[] { pair % 2 == 0, pair % 2 != 0 })
                    {
                        var app = new FakeWord();
                        if (!withDocument)
                        {
                            app.ActiveWindow = null;
                            app.ActiveDocument = null;
                            app.Documents.Count = 0;
                        }
                        var host = new ServiceCase(app);
                        var queue = new Queue<Action>();
                        var clock = Stopwatch.StartNew();
                        var startup = new DocsStartup(queue.Enqueue, host.Service.Start);
                        if (prepare) startup.Queue();
                        var posted = clock.ElapsedTicks;
                        while (queue.Count != 0) queue.Dequeue()();
                        if (prepare)
                        {
                            host.Loaded();
                            host.Receive(host.Ready());
                        }
                        var elapsed = clock.ElapsedTicks;
                        Check(!startup.Requested && host.Service.Ready == prepare && host.Untouched &&
                            host.Starts == (prepare ? 1 : 0), "model startup ownership");
                        if (pair >= 0) samples.Add(new { pair, withDocument, prepare, posted, elapsed });
                        startup.Disable();
                        host.Service.Dispose();
                    }
            Console.WriteLine("Synthetic startup frequency " + Stopwatch.Frequency);
            foreach (var sample in samples) Console.WriteLine("Synthetic startup " + Json.Serialize(sample));
        }

        private static void StartupChecks()
        {
            var queue = new Queue<Action>();
            var cold = new ServiceCase(new FakeWord());
            cold.App.ActiveDocument.OnReadXml = delegate { throw new Exception("document read during startup"); };
            var startup = new DocsStartup(queue.Enqueue, cold.Service.Start);
            Check(startup.Enabled && !startup.Requested && cold.Untouched, "preparation only");
            startup.Queue();
            startup.Queue();
            Check(cold.Starts == 0 && queue.Count == 1 && cold.Untouched, "defer outside connection");
            startup.Disable();
            queue.Dequeue()();
            startup.Queue();
            Check(cold.Starts == 0 && queue.Count == 0 && !startup.Enabled && cold.Untouched,
                "cancel old connection without touching clipboard");
            startup.Enable();
            Check(startup.Requested && startup.Enabled && queue.Count == 1, "explicit preparation");
            queue.Dequeue()();
            Check(cold.Starts == 1 && !cold.Service.Begin(true) && !cold.Service.Begin(false) &&
                cold.Untouched && cold.Posts == 0, "native commands until ready");
            cold.Loaded();
            cold.Receive(cold.Ready());
            Check(cold.Service.Ready && cold.Posts == 1 && cold.Untouched, "no queued paste or copy");
            startup.Disable();
            cold.Service.Dispose();

            int calls = 0;
            var abandoned = new DocsStartup(queue.Enqueue, () => calls++);
            abandoned.Queue();
            abandoned.Disable();
            abandoned.Enable();
            queue.Dequeue()();
            Check(calls == 0, "queued callback from previous generation");
            queue.Dequeue()();
            Check(calls == 1, "new generation starts once");

            var prior = new DocsStartup(queue.Enqueue, delegate { throw new Exception("old callback"); });
            prior.Queue();
            prior.Disable();
            var emptyWord = new FakeWord { ActiveDocument = null, ActiveWindow = null };
            emptyWord.Documents.Count = 0;
            var idle = new ServiceCase(emptyWord);
            var active = new DocsStartup(queue.Enqueue, idle.Service.Start);
            active.Queue();
            while (queue.Count != 0) queue.Dequeue()();
            Check(idle.Starts == 1 && !active.Requested && idle.Untouched, "restart while disabled");
            idle.Loaded();
            idle.Receive(idle.Ready());
            Check(idle.Service.Ready && !active.Requested && idle.Untouched, "ready without command interception");
            active.Enable();
            active.Enable();
            while (queue.Count != 0) queue.Dequeue()();
            Check(active.Requested && idle.Starts == 1 && idle.Untouched, "no duplicate converter on enabling");
            active.Disable();
            idle.Service.Dispose();

            var unavailable = new ServiceCase(new FakeWord()) { ThrowOnStart = true };
            var failed = new DocsStartup(queue.Enqueue, unavailable.Service.Start);
            failed.Queue();
            queue.Dequeue()();
            Check(!unavailable.Service.Enabled && !unavailable.Service.Ready &&
                !unavailable.Service.Begin(false) && !unavailable.Service.Begin(true) && unavailable.Untouched,
                "no access on converter failure");
        }

        private static void ServiceTests()
        {
            StartupChecks();
            CompareStartup();
            Check(DocsCopy.Prepare(null) == null && DocsCopy.Prepare("bad") == null &&
                DocsCopy.Prepare(Latex).UnicodeText.SequenceEqual(System.Text.Encoding.Unicode.GetBytes(Latex + "\0")),
                "prepare a complete CF_UNICODETEXT value without clipboard");
            var idle = new ServiceCase(new FakeWord());
            idle.Service.Start();
            idle.Service.Start();
            Check(idle.Starts == 1 && idle.Timer.Delay == 20000 && !idle.Service.Begin(true) &&
                !idle.Service.Begin(false) && idle.Untouched && idle.Posts == 0, "native commands during slow startup");
            idle.Time = 100;
            idle.Timer.Tick();
            idle.Loaded();
            idle.Loaded();
            Check(idle.Timer.Delay == 19900 && idle.Posts == 1, "early tick and duplicate loaded");
            idle.Time = 20000;
            idle.Receive(idle.Ready());
            Check(!idle.Service.Enabled && idle.Timer.Cancelled && idle.Closes == 1 && idle.Untouched,
                "late ready rejected even before timer callback");
            var broken = new ServiceCase(new FakeWord()) { ThrowOnStart = true };
            broken.Service.Start();
            Check(!broken.Service.Enabled && !broken.Service.Begin(true) && broken.Untouched &&
                broken.Closes == 1 && broken.Timer.Cancelled, "failed startup releases native commands");
            var off = new ServiceCase(new FakeWord());
            off.Service.Dispose();
            off.Service.Start();
            Check(off.Starts == 0 && off.Closes == 1 && off.Untouched, "shutdown before deferred startup");

            foreach (bool paste in new[] { false, true })
            {
                var old = new ServiceCase(Selected());
                old.Connect();
                Check(old.Service.Begin(paste), "first command");
                string obsolete = old.Reply(paste);
                var timer = old.Timer;
                old.Time = 7000;
                Check(old.Service.Begin(paste), "replacement command");
                old.Time = 8000;
                timer.Tick();
                old.Receive(obsolete);
                Check(timer.Cancelled && old.Timer.Delay == 8000 && !old.Timer.Cancelled &&
                    old.Service.Waiting && old.Unchanged, "old timeout and answer cannot complete newer action");
                string reply = old.Reply(paste);
                old.Receive(reply);
                int versions = old.Clipboard.Versions;
                old.Receive(reply);
                old.Timer.Tick();
                Check(old.Timer.Cancelled && old.Clipboard.Versions == versions &&
                    old.Clipboard.Writes == (paste ? 0 : 1) && old.App.ActiveDocument.Writes == (paste ? 1 : 0),
                    "no repeat or background access after success");

                foreach (string why in new[] { "expired", "timer", "failure", "off", "shutdown", "selection" })
                {
                    var test = new ServiceCase(Selected());
                    test.Connect();
                    Check(test.Service.Begin(paste), "command before " + why);
                    reply = test.Reply(paste);
                    versions = test.Clipboard.Versions;
                    switch (why)
                    {
                        case "expired": test.Time = 8000; break;
                        case "timer": test.Time = 8000; test.Timer.Tick(); break;
                        case "failure": test.Fail(); break;
                        case "off": test.Service.Dispose(); break;
                        case "shutdown": test.Active = false; break;
                        case "selection": test.App.ActiveDocument.Range(1, 1).Select(); break;
                    }
                    test.Receive(reply);
                    test.Receive(reply);
                    Check(test.Unchanged && (why == "selection" || versions == test.Clipboard.Versions) &&
                        test.Clipboard.Reads == (paste ? 1 : 0), "unchanged after " + why);
                    if (why == "timer" && !paste)
                        Check(test.Service.Begin(true) && test.Clipboard.Reads == 0, "failed copy still guards old data");
                    test.Service.Dispose();
                    test.Fail();
                    test.Timer.Tick();
                    Check(test.Timer.Cancelled && test.Closes == 1 && !test.Service.Begin(true) &&
                        test.Unchanged, "release once after " + why);
                }
            }

            var early = new ServiceCase(Selected());
            early.Connect();
            Check(early.Service.Begin(false), "pending copy");
            var original = early.Timer;
            early.Time = 7999;
            Check(early.Service.Begin(true) && early.Timer == original && early.Clipboard.Reads == 0,
                "early paste does not extend timeout or read previous data");
            early.Time++;
            original.Tick();
            Check(early.Unchanged && !early.Service.Ready, "original copy deadline stands");

            foreach (string kind in new[] { "text", "table", "image", "partial" })
            {
                var test = new ServiceCase(Selected());
                test.Connect();
                var doc = test.App.ActiveDocument;
                doc.Range(0, 2).Select();
                if (kind == "table") test.App.ActiveWindow.Selection.Type = 5; // wdSelectionRow
                if (kind == "image") test.App.ActiveWindow.Selection.Type = 7; // wdSelectionInlineShape
                if (kind == "partial") doc.Range(doc.EquationStart + 1, doc.EquationEnd).Select();
                Check(!test.Service.Begin(false) && !test.Service.Begin(true) && test.Posts == 1 &&
                    test.Clipboard.Reads == 0 && test.Unchanged, "native copy and paste for " + kind);
            }

            foreach (string why in new[] { "busy", "selection", "timeout", "shutdown" })
            {
                var test = new ServiceCase(Selected());
                test.Connect();
                Check(test.Service.Begin(false), "copy before final checks");
                test.Clipboard.BeforeWrite = delegate {
                    if (why == "busy") test.Clipboard.Blocked = true;
                    if (why == "selection") test.App.ActiveDocument.Range(2, 2).Select();
                    if (why == "timeout") test.Time = 8000;
                    if (why == "shutdown") test.Active = false;
                };
                test.Receive(test.Reply(false));
                Check(test.Clipboard.Attempts == 1 && test.Unchanged && test.Clipboard.Reads == 0,
                    "prior copy retained at commit boundary on " + why);
            }
            var unknown = new ServiceCase(Selected());
            unknown.Connect();
            unknown.Clipboard.Unconfirmed = true;
            uint previous = unknown.Clipboard.Sequence;
            Check(unknown.Service.Begin(false), "pending before uncertain OS handoff");
            string duplicate = unknown.Reply(false);
            unknown.Receive(duplicate);
            unknown.Receive(duplicate);
            Check(unknown.Service.Status == "Не скопировано. Проверьте буфер." &&
                unknown.Clipboard.Attempts == 1 && unknown.Clipboard.Writes == 0 &&
                unknown.Clipboard.Value == null && unknown.Clipboard.Sequence > previous &&
                unknown.Service.Begin(true) && unknown.Clipboard.Reads == 0 &&
                unknown.App.ActiveDocument.Writes == 0, "guard the cleared version after failed OS handoff");
            unknown.Clipboard.Sequence++;
            Check(!unknown.Service.Begin(true), "next external copy releases cleared-version guard");
            CheckReadBoundaries();
            CheckLateConfirmation();
            CheckClearedVersion();
            CheckInitialCopyGuard();
        }

        private static void CheckInitialCopyGuard()
        {
            var early = new EarlyCopy();
            var cold = new ServiceCase(Selected());
            early.Observe(() => new WordSession(cold.App).WholeSelection(), () => cold.Clipboard.Sequence);
            cold.Connect();
            Check(early.Blocks(() => cold.Clipboard.Sequence) && cold.Clipboard.Reads == 0 &&
                cold.App.ActiveDocument.Writes == 0, "native copy failure before converter startup");
            cold.Clipboard.Sequence++;
            Check(!early.Blocks(() => cold.Clipboard.Sequence), "new native data after startup");
            early.Observe(() => false, () => { throw new Exception(); });
            Check(!early.Blocks(() => 1), "ordinary copy during startup");
            early.Observe(() => { throw new Exception(); }, () => 0);
            Check(early.Blocks(() => 15) && early.Blocks(() => 15) && !early.Blocks(() => 16),
                "unknown initial selection and busy clipboard");
            foreach (bool initiallyReady in new[] { false, true })
            {
                var guarded = new EarlyCopy();
                var owner = new ServiceCase(Selected());
                Func<uint> version = () => owner.Clipboard.Sequence;
                if (initiallyReady)
                {
                    owner.Connect();
                    Check(!owner.Service.Begin(false, true, () => true), "native copy before event registration");
                    Check(guarded.RejectPaste(owner.Service, version), "reject before fallible subscription");
                    guarded.End(false, owner.Service);
                    owner.Service.Dispose();
                }
                else
                {
                    guarded.Observe(() => true, version);
                    owner.Service.Start();
                    owner.Fail();
                    Check(!owner.Service.Enabled, "synthetic failed startup");
                    guarded.End(false, owner.Service);
                }
                Check(guarded.Pending && guarded.RejectPaste(null, version) && owner.Unchanged &&
                    owner.Clipboard.Reads == 0, "technical failure does not release a previous copy");
                owner.Clipboard.Sequence++;
                Check(!guarded.RejectPaste(null, version) && !guarded.Pending, "fresh clipboard after outage");
                guarded.Observe(() => true, version);
                guarded.End(true, null);
                Check(!guarded.RejectPaste(null, version), "explicit off releases guard");
            }
            {
                var guarded = new EarlyCopy();
                var owner = new ServiceCase(Selected());
                owner.Connect();
                owner.Clipboard.Sequence = 0;
                Check(!owner.Service.Begin(false, true, () => true), "native copy with unknown sequence");
                owner.Clipboard.Sequence = 15;
                Check(guarded.RejectPaste(owner.Service, () => 15) && guarded.RejectPaste(owner.Service, () => 15),
                    "the first known version after zero is a baseline");
                owner.Clipboard.Sequence = 16;
                Check(!guarded.RejectPaste(owner.Service, () => 16), "new version releases live guard after zero");
            }
            var uncertain = new ExchangeCase(true);
            var active = uncertain.App.ActiveWindow;
            uncertain.App.ActiveWindow = null;
            Check(!uncertain.Exchange.Begin(false, true, () => true), "native copy when selection probe fails");
            uncertain.App.ActiveWindow = active;
            Check(uncertain.Exchange.Begin(true, true, () => true) && uncertain.Clipboard.Reads == 0 &&
                uncertain.App.ActiveDocument.Writes == 0, "invalid probe guards previous version");
            using (var focus = new WordFocus())
            {
                var switched = new ServiceCase(new FakeWord());
                switched.Connect();
                bool front = true;
                Check(switched.Service.Begin(true, true, focus.Capture(() => front)), "paste before round trip");
                string response = switched.Reply(true);
                front = false;
                focus.Deactivate(null, null);
                front = true;
                switched.Receive(response);
                Check(switched.Unchanged && switched.App.ActiveDocument.Writes == 0,
                    "deactivation remains effective after return");
            }
            foreach (bool failed in new[] { false, true })
            foreach (uint initial in new uint[] { 130, 0 })
            {
                var test = new ServiceCase(Selected());
                test.Connect();
                test.Clipboard.Sequence = initial;
                if (failed) test.App.ActiveDocument.OnReadXml = test.Fail;
                Check(test.Service.Begin(false) && test.Service.Enabled &&
                    test.Service.Ready == !failed, "copy guarded through first capture");
                if (!failed && initial != 0)
                {
                    test.Receive(test.Reply(false));
                    Check(test.Clipboard.Writes == 1 && test.Clipboard.Value == Latex,
                        "known version permits a confirmed copy");
                }
                else
                {
                    test.Clipboard.Sequence = 130;
                    Check(test.Service.Begin(true) && test.Service.Begin(true) &&
                        test.Clipboard.Reads == 0 && test.Clipboard.Attempts == 0 &&
                        test.Posts == 1 && test.Unchanged, "no paste on recovered or disconnected clipboard");
                    test.Clipboard.Sequence++;
                    test.Clipboard.Payload = null;
                    Check(!test.Service.Begin(true), "new external data releases initial copy guard");
                }
            }
        }

        private static void CheckClearedVersion()
        {
            foreach (string change in new[] { "failure", "copy", "paste", "off" })
            foreach (bool external in new[] { false, true })
            {
                var test = new ServiceCase(Selected());
                test.Connect();
                test.Clipboard.Sequence = 130;
                test.Clipboard.Unconfirmed = true;
                string status = null;
                test.Clipboard.AfterClear = delegate {
                    if (change == "failure") test.Fail();
                    else if (change == "off") test.Service.Dispose();
                    else test.Service.Begin(change == "paste");
                    status = test.Service.Status;
                    if (external)
                    {
                        test.Clipboard.Value = "external";
                        test.Clipboard.Sequence++;
                    }
                };
                Check(test.Service.Begin(false), "pending copy before reentry on clear");
                test.Receive(test.Reply(false));
                Check(test.Service.Status == status && test.Clipboard.Sequence == (external ? 132 : 131) &&
                    test.Clipboard.Value == (external ? "external" : null), "keep newer status and data: " + change);
                Check(test.Service.Begin(true) == (!external && change != "off") &&
                    test.Clipboard.Attempts == 1 && test.Clipboard.Reads == 0 &&
                    test.Posts == 2 && test.App.ActiveDocument.Writes == 0,
                    "guard only the cleared clipboard while enabled: " + change);
            }
        }

        private static void CheckLateConfirmation()
        {
            foreach (string change in new[] { "copy", "copy-then-error", "deadline", "clipboard" })
            {
                var test = new ServiceCase(new FakeWord());
                var doc = test.App.ActiveDocument;
                test.Connect();
                Check(test.Service.Begin(true), "paste before final XML read");
                string reply = test.Reply(true);
                int notifications = test.Notifications;
                bool called = false;
                string status = null, advice = null;
                doc.OnReadXml = delegate {
                    if (doc.Writes != 1) return;
                    doc.OnReadXml = null;
                    called = true;
                    if (change == "deadline") test.Time = 8000;
                    else if (change == "clipboard") test.Clipboard.Sequence++;
                    else
                    {
                        test.Service.Begin(false);
                        status = test.Service.Status;
                        advice = test.Service.Advice;
                        if (change == "copy-then-error") doc.FailNextCapture = true;
                    }
                };
                test.Receive(reply);
                test.Receive(reply);
                Check(called && doc.Writes == 1 && doc.Undos == 0 && test.Clipboard.Reads == 1 &&
                    test.Clipboard.Attempts == 0 && test.Posts == 2 && !test.Service.Waiting &&
                    test.Timer.Cancelled, "no repeat after final XML read: " + change);
                if (change == "copy" || change == "copy-then-error")
                    Check(advice != null && test.Service.Status == status && test.Service.Advice == advice &&
                        test.Notifications == notifications,
                        "preserve newer action during final XML read: " + change);
                else
                    Check(test.Service.Status == "Вставка не подтверждена." &&
                        test.Service.Advice == WordRecord.Unknown && test.Notifications == notifications + 1,
                        "unconfirmed write during final XML read: " + change);
            }
        }

        private static void CheckReadBoundaries()
        {
            foreach (bool paste in new[] { false, true })
            foreach (string change in new[] { "copy", "deadline" })
            {
                var test = new ServiceCase(Selected());
                test.Connect();
                test.App.ActiveDocument.OnReadXml = delegate {
                    test.App.ActiveDocument.OnReadXml = null;
                    if (change == "deadline") test.Time = 8000;
                    else
                    {
                        test.Clipboard.Value = "newer";
                        test.Clipboard.Sequence++;
                    }
                };
                Check(test.Service.Begin(paste) && !test.Service.Waiting && test.Posts == 1 &&
                    test.Clipboard.Reads == 0 && test.Clipboard.Attempts == 0 &&
                    test.Clipboard.Value == (change == "deadline" ? "prior" : "newer") &&
                    test.Service.Advice != null && test.App.ActiveDocument.Writes == 0,
                    "no stale native command, read or dispatch after WordOpenXML: " + change);
            }

            foreach (string change in new[] { "copy", "deadline", "generation" })
            {
                var test = new ServiceCase(new FakeWord());
                test.Connect();
                test.Clipboard.BeforeRead = delegate {
                    if (change == "copy") test.Clipboard.Sequence++;
                    if (change == "deadline") test.Time = 8000;
                    if (change == "generation") test.Service.Begin(false);
                };
                Check(test.Service.Begin(true) && !test.Service.Waiting && test.Posts == 1 &&
                    test.Clipboard.Reads == 0 && test.Unchanged && test.Service.Advice != null,
                    "invalidated before GetClipboardData: " + change);
            }

            foreach (string source in new[] { "ordinary", "malformed", "busy", "error", "formula" })
            foreach (bool moved in new[] { false, true })
            {
                var test = new ServiceCase(new FakeWord());
                test.Connect();
                test.Clipboard.Blocked = source == "busy";
                if (source == "ordinary") test.Clipboard.Payload = WordText;
                if (source == "malformed") test.Clipboard.Payload = "{";
                test.Clipboard.BeforeRead = delegate {
                    if (moved) test.App.ActiveDocument.Range(1, 1).Select();
                    if (source == "error") throw new InvalidOperationException();
                };
                bool handled = test.Service.Begin(true);
                bool pending = !moved && source == "formula";
                Check(handled == (moved || pending) && test.Service.Waiting == pending &&
                    test.Posts == (pending ? 2 : 1) && test.Unchanged &&
                    (test.Service.Advice != null) == moved, "native fallback requires unchanged target: " + source);
            }
        }

        // Run each variant in a fresh process. Only the converter is delayed.
        // EditorBridge uses the same FakeWord and the real v1 selection protocol.
        private static void MeasureExchange(bool editor)
        {
            var app = new FakeWord();
            var sender = new object();
            using (var panel = editor ? new EditorBridge(app, sender, app.ActiveDocument, app.ActiveWindow, () => true) : null)
            {
                if (editor)
                {
                    var result = panel.Dispatch(sender, OfflineSite.Entry, OfflineSite.Entry,
                        Json.Serialize(new { id = "formulaweave.word.1", action = "selection", version = 1 }));
                    Check((bool)((Dictionary<string, object>)Json.DeserializeObject(result))["ok"], "editor initialized");
                }
                long baseline = GC.GetTotalMemory(true);
                var watch = Stopwatch.StartNew();
                var test = new ServiceCase(app, true);
                test.Service.Start();
                double start = watch.Elapsed.TotalMilliseconds;
                Thread.Sleep(300);
                test.Loaded();
                test.Receive(test.Ready());
                double ready = watch.Elapsed.TotalMilliseconds;
                Check(test.Untouched && test.Service.Ready, "no startup clipboard access");
                long connected = GC.GetTotalMemory(true);
                watch.Restart();
                bool handled = test.Service.Begin(true);
                double dispatch = watch.Elapsed.TotalMilliseconds;
                Check(handled && test.Unchanged && test.Service.Waiting, "nonblocking command");
                Thread.Sleep(300);
                test.Receive(test.Reply(true));
                double done = watch.Elapsed.TotalMilliseconds;
                Check(app.ActiveDocument.Writes == 1 && test.Clipboard.Reads == 1, "one slow paste");
                long after = GC.GetTotalMemory(true);
                Console.WriteLine(Json.Serialize(new { editor, delayMs = 300, startMs = start, readyMs = ready,
                    dispatchMs = dispatch, completedMs = done, baselineBytes = baseline,
                    readyDeltaBytes = connected - baseline, completedDeltaBytes = after - baseline }));
                test.Service.Dispose();
            }
        }
    }
}
