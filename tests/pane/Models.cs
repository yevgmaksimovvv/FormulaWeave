using System;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using FormulaWeave.Word;

internal static class Models
{
    private static void Check(bool success, string message)
    {
        if (!success) throw new InvalidOperationException(message);
        Console.WriteLine("OK " + message);
    }

    private sealed class Pane : IWindowPane
    {
        internal Pane(int hwnd, object doc) { Hwnd = hwnd; Document = doc; Window = new object(); Alive = true; }
        public int Hwnd { get; private set; }
        public object Document { get; private set; }
        public object Window { get; private set; }
        public bool Alive { get; set; }
        public bool Eligible { get; set; }
        public int Resets, Disposals;
        public void InvalidateTarget() { Resets++; }
        public void Dispose() { Disposals++; }
    }

    private static void Lifecycle()
    {
        var set = new PaneSet<Pane>();
        var doc = new object();
        var a = new Pane(10, doc) { Eligible = true };
        var b = new Pane(20, doc);
        set.Add(a);
        set.Add(b);
        set.Refresh();
        Check(set.Count == 2 && set.Find(10, a.Window, doc) == a, "same document, independent windows");
        a.Eligible = false;
        b.Eligible = true;
        set.Refresh();
        Check(a.Resets == 1 && b.Resets == 0, "activation invalidates old token");
        b.Eligible = false;
        set.Refresh();
        set.Refresh();
        Check(b.Resets == 1, "minimize or hide invalidates once");
        Check(set.Find(10, new object(), doc) == null && a.Disposals == 1, "HWND reuse");
        b.Alive = false;
        set.Refresh();
        Check(set.Count == 0 && b.Disposals == 1, "close document");
        var c = new Pane(10, doc);
        set.Add(c);
        set.Dispose();
        set.Dispose();
        Check(c.Disposals == 1 && set.Count == 0, "idempotent disconnect");
        var late = new Pane(30, doc);
        try { set.Add(late); }
        catch (InvalidOperationException) { }
        Check(late.Disposals == 1 && set.Count == 0, "late callback rejected");
    }

    private sealed class Session : IWordSession
    {
        internal int Writes;
        internal int Value = 1;
        public Target Capture()
        {
            return new Target(this, this, 0, 3, 0, 3, 4, "equation", FixtureSession.Formula(Value), "", "", true);
        }
        public Target Insert(Target target, string package) { Writes++; Value = 2; return Capture(); }
    }

    private static void Messages()
    {
        var json = new JavaScriptSerializer();
        using (var script = new System.IO.StreamReader(typeof(PaneAddIn).Assembly.GetManifestResourceStream("FormulaWeave.Pane.probe.js")))
            Check(script.ReadToEnd().Contains(WordRecord.Unknown), "page recognizes the v1 unconfirmed write warning");
        var a = new Session();
        var b = new Session();
        var first = new Bridge(new FixtureSession(a));
        var second = new Bridge(new FixtureSession(b));
        var read = json.Serialize(new { id = Bridge.IdPrefix + "1", version = 1, action = "selection", refresh = true });
        var result = json.Deserialize<Dictionary<string, object>>(first.Dispatch(read));
        second.Dispatch(read);
        var write = json.Serialize(new {
            id = Bridge.IdPrefix + "2", version = 1, action = "replace", token = result["token"],
            documentId = result["documentId"], windowId = result["windowId"], omml = FixtureSession.Formula(2)
        });
        second.Dispatch(write);
        first.Dispatch(write);
        first.Dispatch(write);
        Check(b.Writes == 0 && a.Writes == 1, "v1 target binding and replay");
        first.Reset();
        a.Value = 1;
        var restarted = new Bridge(new FixtureSession(a));
        var fresh = json.Deserialize<Dictionary<string, object>>(restarted.Dispatch(read));
        Check((bool)fresh["ok"] && !Equals(result["windowId"], fresh["windowId"]) &&
            !Equals(result["documentId"], fresh["documentId"]) && !Equals(result["token"], fresh["token"]),
            "new WebView2 page starts at sequence 1 with fresh v1 address");
        var stale = json.Deserialize<Dictionary<string, object>>(restarted.Dispatch(write));
        Check(!(bool)stale["ok"] && a.Writes == 1, "old page cannot write after restart");
        var restricted = new FixtureSession(b);
        try { restricted.Insert(b.Capture(), EquationXml.Package(FixtureSession.Formula(3))); }
        catch (UserError) { }
        Check(b.Writes == 0, "reject arbitrary replacements");
    }

    private static string Replacement(Bridge bridge)
    {
        var json = new JavaScriptSerializer();
        var read = json.Serialize(new { id = Bridge.IdPrefix + "1", version = 1, action = "selection" });
        var target = json.Deserialize<Dictionary<string, object>>(bridge.Dispatch(read));
        return json.Serialize(new {
            id = Bridge.IdPrefix + "2", version = 1, action = "replace", token = target["token"],
            documentId = target["documentId"], windowId = target["windowId"], omml = FixtureSession.Formula(2)
        });
    }

    private static void LostConfirmation()
    {
        var slot = new PaneSlot<object>();
        var owner = new object();
        slot.Connect(owner);
        var connected = slot.Bind(owner);
        var session = new Session();
        var bridge = new Bridge(new FixtureSession(session), active: delegate {
            if (session.Writes > 0) slot.Revoke();
            return connected();
        });
        var response = bridge.Dispatch(Replacement(bridge));
        var result = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(response);
        Check(session.Writes == 1 && !(bool)result["ok"] && !result.ContainsKey("token") &&
            (string)result["error"] == WordRecord.Unknown, "pane disconnected during write confirmation");
    }

    private static void DeferredWrite(bool reconnect)
    {
        var slot = new PaneSlot<object>();
        var previous = new object();
        slot.Connect(previous);
        var session = new Session();
        var bridge = new Bridge(new FixtureSession(session), active: slot.Bind(previous));
        var write = Replacement(bridge);
        Func<string> queued = () => bridge.Dispatch(write);
        // The RPC thread revokes access. STA teardown has not yet run, so
        // the old bridge still has a matching target and a usable session.
        var worker = new System.Threading.Thread(() => slot.Revoke());
        worker.Start();
        worker.Join();
        var next = new object();
        if (reconnect) slot.Connect(next);
        var result = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(queued());
        Check(!(bool)result["ok"] && (string)result["error"] != WordRecord.Unknown &&
            session.Writes == 0 && slot.Bind(next)() == reconnect,
            reconnect ? "reconnection cannot revive a queued write" : "queued write blocked before STA disposal");
    }

    private sealed class RetainedProxy : System.Dynamic.DynamicObject
    {
        internal readonly HashSet<string> Commands = new HashSet<string>();
        public override bool TryInvokeMember(System.Dynamic.InvokeMemberBinder binder, object[] args, out object result)
        {
            result = null;
            if (binder.Name == "Status") result = "disconnected";
            else Commands.Add(binder.Name);
            return true;
        }
    }

    private static void Automation()
    {
        var inert = new RetainedProxy();
        Live.VerifyDisconnected(() => inert, 10, "model retained IDispatch", false);
        foreach (var method in typeof(IProofCommands).GetMethods())
            if (method.Name != "Status" && !inert.Commands.Contains(method.Name))
                throw new InvalidOperationException("Missing disconnect check for " + method.Name);
        Live.VerifyDisconnected(() => null, 10, "model empty COMAddIn.Object", true);
        Live.VerifyDisconnected(delegate { throw new COMException("", unchecked((int)0x80010108)); },
            10, "model retained IDispatch", false);
        bool failed = false;
        try
        {
            Live.VerifyDisconnected(delegate { throw new COMException("", unchecked((int)0x80004005)); },
                10, "model broken property", true);
        }
        catch (COMException error) { failed = error.HResult == unchecked((int)0x80004005); }
        Check(failed, "E_FAIL during lookup fails the test");
        failed = false;
        try { Live.VerifyDisconnected(() => new PaneAddIn(), 10, "model starting endpoint", false); }
        catch (InvalidOperationException) { failed = true; }
        Check(failed, "a live or starting endpoint cannot pass as disconnected");
    }

    [STAThread]
    public static int Main(string[] args)
    {
        try
        {
            var production = new Guid("055B0F36-1EF3-4158-810B-11EBECE63B25");
            Check(typeof(PaneAddIn).GUID != production && typeof(PaneControl).GUID != production &&
                  typeof(PaneControl).GUID != typeof(PaneAddIn).GUID &&
                  !Attribute.IsDefined(typeof(AddIn), typeof(ProgIdAttribute)), "separate COM classes");
            Lifecycle();
            Messages();
            DeferredWrite(false);
            DeferredWrite(true);
            LostConfirmation();
            Automation();
            if (args.Length == 1 && args[0] == "--live") Live.Run();
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("{0} 0x{1:X8} {2}", error.GetType().Name, error.HResult,
                error is InvalidOperationException ? error.Message : error.TargetSite == null ? "" : error.TargetSite.Name);
            foreach (var frame in new System.Diagnostics.StackTrace(error, false).GetFrames() ?? new System.Diagnostics.StackFrame[0])
            {
                var method = frame.GetMethod();
                if (method.DeclaringType != null && method.DeclaringType.Assembly == typeof(Models).Assembly)
                    Console.Error.WriteLine("{0}.{1}", method.DeclaringType.Name, method.Name);
            }
            return 1;
        }
    }
}
