using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using FormulaWeave.Word;

internal static class Live
{
    private static void Check(bool success, string message)
    {
        if (!success) throw new InvalidOperationException(message);
        Console.WriteLine("OK " + message);
    }

    private static void WaitForExit()
    {
        for (int i = 0; i < 100 && Process.GetProcessesByName("WINWORD").Length != 0; i++) Thread.Sleep(100);
        Check(Process.GetProcessesByName("WINWORD").Length == 0, "Word closed");
    }

    internal static void VerifyDisconnected(Func<object> lookup, int hwnd, string label, bool allowEmpty)
    {
        try
        {
            object value = lookup();
            if (value == null || value == DBNull.Value)
            {
                Check(allowEmpty, label + " is empty");
                return;
            }
            dynamic endpoint = value;
            Action verify = delegate {
                if ((string)endpoint.Status() != "disconnected")
                    throw new InvalidOperationException(label + " still accepts commands");
            };
            // Queue marks a submitted command pending synchronously. Check each
            // operation separately so that a later command cannot hide acceptance.
            verify();
            endpoint.OpenPane(hwnd); verify();
            endpoint.ReadEquation(hwnd); verify();
            endpoint.ReplaceEquation(hwnd); verify();
            endpoint.FocusPane(hwnd); verify();
            endpoint.ReturnFocus(hwnd); verify();
            endpoint.FailView(hwnd); verify();
            endpoint.Inspect(hwnd); verify();
            Console.WriteLine("OK " + label + " rejects all commands");
        }
        catch (COMException error)
        {
            // RPC_E_DISCONNECTED or CO_E_OBJNOTCONNECTED. A generic E_FAIL,
            // member lookup failure or other automation error fails the test.
            if (error.HResult != unchecked((int)0x80010108) &&
                error.HResult != unchecked((int)0x800401FD)) throw;
            Console.WriteLine("OK {0} proxy detached 0x{1:X8}", label, error.HResult);
        }
    }

    private sealed class Trial : IDisposable
    {
        internal dynamic App, AddIn, Api;
        private readonly List<object> docs = new List<object>();
        private bool owned;

        internal void Start()
        {
            WaitForExit();
            App = Activator.CreateInstance(Type.GetTypeFromProgID("Word.Application", true));
            Check(!(bool)App.Visible && (int)App.Documents.Count == 0 &&
                  Process.GetProcessesByName("WINWORD").Length == 1, "isolated Word instance");
            owned = true;
        }

        internal void Bind()
        {
            App.Visible = true;
            App.Activate();
            AddIn = App.COMAddIns.Item("FormulaWeave.PaneProof");
            Check((bool)AddIn.Connect, "proof loaded by Word");
            Console.WriteLine("Get COMAddIn.Object");
            Api = (object)AddIn.Object;
            Check((object)Api != null, "proof automation available");
            Expect("connected");
        }

        private bool Isolated()
        {
            if (!owned || Process.GetProcessesByName("WINWORD").Length != 1 ||
                (int)App.Documents.Count != docs.Count || (int)App.ProtectedViewWindows.Count != 0) return false;
            for (int i = 1; i <= docs.Count; i++)
                if (!docs.Contains((object)App.Documents[i])) return false;
            return true;
        }

        internal object Add(string path = null)
        {
            if (!Isolated()) throw new InvalidOperationException("Unexpected documents");
            dynamic doc = path == null ? App.Documents.Add() :
                App.Documents.Open(FileName: path, ReadOnly: false, AddToRecentFiles: false);
            docs.Add((object)doc);
            if (!Isolated()) throw new InvalidOperationException("Unexpected documents");
            if (path == null)
            {
                doc.Variables.Add("FormulaWeavePaneProof", "synthetic-v1");
                doc.Content.Text = "L | R";
                doc.Range(2, 3).InsertXML(EquationXml.Package(FixtureSession.Formula(1)));
                string text = (string)doc.OMaths[1].Range.Text;
                if (text.Normalize(NormalizationForm.FormKC) == "x+1")
                {
                    for (int i = 0; i < text.Length; i++)
                    {
                        Console.WriteLine("Fixture U+{0:X4}", Char.ConvertToUtf32(text, i));
                        if (Char.IsSurrogatePair(text, i)) i++;
                    }
                }
                Equation((object)doc, 1);
            }
            return doc;
        }

        internal int Select(object document)
        {
            if (!Isolated() || !docs.Contains(document)) throw new InvalidOperationException("Unexpected documents");
            dynamic doc = document;
            doc.Activate();
            doc.OMaths[1].Range.Select();
            Thread.Sleep(400);
            return (int)doc.ActiveWindow.Hwnd;
        }

        internal void Close(object doc)
        {
            if (!Isolated() || !docs.Contains(doc)) throw new InvalidOperationException("Unexpected documents");
            ((dynamic)doc).Close(0);
            docs.Remove(doc);
        }

        internal void Disconnect(int hwnd)
        {
            object retained = Api;
            AddIn.Connect = false;
            Check(!(bool)AddIn.Connect, "disconnected");
            VerifyDisconnected(() => retained, hwnd, "retained IDispatch", false);
            dynamic entry = App.COMAddIns.Item("FormulaWeave.PaneProof");
            VerifyDisconnected(() => (object)entry.Object, hwnd, "COMAddIn.Object after disconnect", true);
            Check(!(bool)entry.Connect && Isolated(), "proof remains disconnected in isolated Word");
        }

        internal void Expect(string expected)
        {
            Console.WriteLine("Await " + expected);
            string value = "";
            for (int i = 0; i < 200; i++)
            {
                Thread.Sleep(100);
                value = (string)Api.Status();
                if (value != "pending" && value != "awaiting-factory") break;
            }
            Check(value == expected, "expected " + expected + ", got " + value);
            if (!Isolated()) throw new InvalidOperationException("Unexpected documents");
        }

        public void Dispose()
        {
            if (!owned) return;
            if (!Isolated()) throw new InvalidOperationException("Word left open, unexpected documents or processes");
            foreach (var doc in docs.ToArray()) Close(doc);
            if (Isolated()) App.Quit(0);
            Api = AddIn = App = null;
        }
    }

    private static void Equation(object document, int digit)
    {
        dynamic doc = document;
        Check((int)doc.OMaths.Count == 1, "one OMath");
        dynamic math = doc.OMaths[1].Range;
        Check(((string)math.Text).Normalize(NormalizationForm.FormKC) == "x+" + digit, "OMath x+" + digit);
        Check((string)doc.Range(0, (int)math.Start).Text == "L " &&
            (string)doc.Range((int)math.End, (int)doc.Content.End - 1).Text == " R", "equation context intact");
    }

    private static void TwoWindows(string path)
    {
        using (var t = new Trial())
        {
            t.Start();
            object a = t.Add();
            t.Bind();
            int first = t.Select(a);
            t.Api.OpenPane(first); t.Expect("ready");
            t.Api.ReadEquation(first); t.Expect("read");
            t.Api.FocusPane(first); t.Expect("focused");
            t.Api.ReturnFocus(first); t.Expect("word");

            object b = t.Add();
            int second = t.Select(b);
            Check(first != second, "two Word windows");
            t.Api.OpenPane(second); t.Expect("ready");
            t.Api.ReadEquation(second); t.Expect("read");
            t.Api.FocusPane(second); t.Expect("focused");
            t.Api.ReturnFocus(second); t.Expect("word");
            t.Api.Inspect(second); t.Expect("2/word");
            t.Api.ReplaceEquation(first); t.Expect("inactive");
            Equation(a, 1);
            Equation(b, 1);

            dynamic window = ((dynamic)b).ActiveWindow;
            int zoom = (int)window.View.Zoom.Percentage;
            window.View.Zoom.Percentage = zoom == 120 ? 100 : 120;
            Check((int)window.View.Zoom.Percentage != zoom, "Word zoom changed");
            int state = (int)window.WindowState;
            window.WindowState = 2;
            Thread.Sleep(600);
            Check((int)window.WindowState == 2, "minimized");
            window.WindowState = state;
            t.Select(b);
            t.Api.ReplaceEquation(second); t.Expect("rejected");
            Equation(b, 1);
            t.Api.ReadEquation(second); t.Expect("read");
            t.Api.FailView(second); t.Expect("webview-failed");
            t.Api.ReplaceEquation(second); t.Expect("unavailable");
            Equation(b, 1);
            t.Api.OpenPane(second); t.Expect("ready");
            t.Api.ReadEquation(second); t.Expect("read");

            t.Select(a);
            t.Api.ReplaceEquation(first); t.Expect("rejected");
            t.Api.ReadEquation(first); t.Expect("read");
            t.Api.ReplaceEquation(first); t.Expect("replaced");
            Equation(a, 2);
            Equation(b, 1);
            t.Close(b);
            t.Select(a);
            t.Api.Inspect(first);
            string stateAfterClose = "";
            for (int i = 0; i < 100; i++)
            {
                Thread.Sleep(100);
                stateAfterClose = (string)t.Api.Status();
                if (stateAfterClose != "pending") break;
            }
            Check(stateAfterClose == "1/word" || stateAfterClose == "1/visible", "second pane released " + stateAfterClose);
            ((dynamic)a).SaveAs2(FileName: path, FileFormat: 12, AddToRecentFiles: false);
        }
    }

    private static void Restart(string path)
    {
        using (var t = new Trial())
        {
            t.Start();
            object reopened = t.Add(path);
            t.Bind();
            int hwnd = t.Select(reopened);
            Equation(reopened, 2);
            t.Api.OpenPane(hwnd); t.Expect("ready");
            t.Api.ReadEquation(hwnd); t.Expect("read");
            int end = (int)((dynamic)reopened).OMaths[1].Range.End;
            ((dynamic)reopened).Range(end - 1, end).Text = "3";
            Equation(reopened, 3);
            t.Disconnect(hwnd);
            Equation(reopened, 3);
        }
    }

    internal static void Run()
    {
        string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "probe-" + Guid.NewGuid().ToString("N") + ".docx");
        try
        {
            TwoWindows(path);
            WaitForExit();
            Restart(path);
            WaitForExit();
        }
        finally
        {
            if (Process.GetProcessesByName("WINWORD").Length == 0 && File.Exists(path)) File.Delete(path);
        }
    }
}
