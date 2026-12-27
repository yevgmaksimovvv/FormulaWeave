using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Xml.Linq;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    // Only run on explicit --live. Never attach to a running instance, use an
    // existing document, save to disk, read the clipboard or install an add-in.
    internal static class LiveWord
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        private static void Check(bool success, string title)
        {
            if (!success) throw new InvalidOperationException(title);
            Console.WriteLine("OK: " + title);
        }

        private sealed class Observed : IWordSession
        {
            internal readonly WordSession Session;
            internal Observed(object app) { Session = new WordSession(app); }
            public Target Capture()
            {
                try { return Session.Capture(); }
                catch (Exception error) { Report(error); throw; }
            }
            public Target Insert(Target target, string package)
            {
                try { return Session.Insert(target, package); }
                catch (Exception error) { Report(error); throw; }
            }
            private static void Report(Exception error)
            {
                for (; error != null; error = error.InnerException)
                    Console.WriteLine("Word session: {0} 0x{1:X8}, {2}",
                        error.GetType().Name, error.HResult, error.TargetSite == null ? "" : error.TargetSite.Name);
            }
        }

        private static Dictionary<string, object> Send(Bridge bridge, object payload, bool expected)
        {
            var response = (Dictionary<string, object>)Json.DeserializeObject(DocumentClient.Send(bridge, payload));
            if ((bool)response["ok"] != expected)
                throw new InvalidOperationException(expected ? (string)response["error"] : "Unexpected success");
            return response;
        }

        private static string Select(Bridge bridge, string kind)
        {
            var result = Send(bridge, new { id = "select", action = "selection" }, true);
            Check((string)result["kind"] == kind, "selection " + kind + ", actual " + result["kind"]);
            return (string)result["token"];
        }

        private static string Insert(Bridge bridge, string token, string letter, bool consent, bool expected)
        {
            string xml = "<m:oMath xmlns:m=\"" + EquationXml.M + "\"><m:f><m:num><m:rad><m:radPr>" +
                "<m:degHide m:val=\"1\"/></m:radPr><m:deg/><m:e><m:r><m:t>" + letter + "+1</m:t></m:r></m:e>" +
                "</m:rad></m:num><m:den><m:r><m:t>5</m:t></m:r></m:den></m:f></m:oMath>";
            var result = Send(bridge, new { id = "apply", action = "insert", token = token,
                omml = xml, replaceText = consent }, expected);
            if (!expected) return null;
            var math = XElement.Parse((string)result["omml"]);
            string text = String.Concat(math.Descendants(EquationXml.M + "t").Select(t => t.Value));
            Check(math.Descendants(EquationXml.M + "f").Count() == 1 &&
                  math.Descendants(EquationXml.M + "rad").Count() == 1 &&
                  text.Normalize(NormalizationForm.FormKC).Contains(letter + "+1"), "equation " + letter);
            return (string)result["token"];
        }

        private static void Exercise(object application, object document)
        {
            dynamic doc = document;
            var bridge = new Bridge(new Observed(application));
            doc.Content.Text = "Head | Tail";
            string initial = (string)doc.Content.Text;
            doc.Range(5, 6).Select();
            string originalStyle = Select(bridge, "text");
            doc.Range(5, 6).Font.Bold = -1;
            Insert(bridge, originalStyle, "x", true, false);
            Check((string)doc.Content.Text == initial, "style change blocks text replacement");
            doc.Range(5, 6).Font.Bold = 0;
            doc.Range(5, 6).Select();
            string token = Select(bridge, "text");
            Insert(bridge, token, "x", false, false);
            Check((string)doc.Content.Text == initial, "unconfirmed text untouched");
            token = Insert(bridge, Select(bridge, "text"), "x", true, true);
            Check((int)doc.OMaths.Count == 1, "one Word OMath after text replacement");
            Insert(bridge, token, "z", false, true);
            Check((int)doc.OMaths.Count == 1, "one Word OMath after edit");
            Check((bool)doc.Undo(1) && (int)doc.OMaths.Count == 1, "undo edit");
            Check((bool)doc.Undo(1) && (string)doc.Content.Text == initial && (int)doc.OMaths.Count == 0,
                "undo insertion and retain surrounding text");
            doc.Range(5, 5).Select();
            token = Select(bridge, "caret");
            doc.Range(4, 4).Select();
            Insert(bridge, token, "x", false, false);
            Check((string)doc.Content.Text == initial, "stale target untouched");
            token = Select(bridge, "caret");
            Insert(bridge, token, "x", false, true);
            Check((int)doc.OMaths.Count == 1 && ((string)doc.Content.Text).Contains("| Tail"),
                "caret insertion retains following text");
            dynamic range = doc.OMaths[1].Range;
            int start = (int)range.Start;
            foreach (int edge in new[] { start, (int)range.End })
            {
                doc.Range(edge, edge).Select();
                string outside = Select(bridge, "unsupported");
                Insert(bridge, outside, "z", false, false);
                Check((int)doc.OMaths.Count == 1, "boundary insertion rejected");
            }
            doc.Range(start + 1, start + 1).Select();
            token = Select(bridge, "equation");
            Insert(bridge, token, "v", false, true);
            Check((int)doc.OMaths.Count == 1, "edit at inner caret");
        }

        internal static void Run()
        {
            Check(Process.GetProcessesByName("WINWORD").Length == 0, "Word closed before test");
            dynamic app = Activator.CreateInstance(Type.GetTypeFromProgID("Word.Application", true));
            dynamic doc = null;
            try
            {
                Check(!(bool)app.Visible && (int)app.Documents.Count == 0 &&
                    Process.GetProcessesByName("WINWORD").Length == 1, "one isolated Word instance");
                doc = app.Documents.Add();
                Check(!(bool)app.Visible && (int)app.Documents.Count == 1, "one synthetic document");
                Exercise((object)app, (object)doc);
            }
            finally
            {
                if (!(bool)app.Visible)
                {
                    if (doc != null) doc.Close(0);
                    if ((int)app.Documents.Count == 0) app.Quit(0);
                }
            }
            for (int i = 0; i < 50 && Process.GetProcessesByName("WINWORD").Length != 0; i++) Thread.Sleep(100);
            Check(Process.GetProcessesByName("WINWORD").Length == 0, "Word closed after test");
        }
    }
}
