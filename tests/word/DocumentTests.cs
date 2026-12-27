using System;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using FormulaWeave.Word;

namespace FormulaWeave.Tests
{
    // Adapt the original session fixtures to the same entry as the WebView.
    internal static class DocumentClient
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        private static int sequence;
        private static readonly Dictionary<string, Dictionary<string, object>> Addresses =
            new Dictionary<string, Dictionary<string, object>>();

        internal static string Send(Bridge bridge, object payload)
        {
            var fields = (Dictionary<string, object>)Json.DeserializeObject(Json.Serialize(payload));
            fields["id"] = "formulaweave.word." + ++sequence;
            if (!fields.ContainsKey("version")) fields.Add("version", 1);
            if ((string)fields["action"] == "selection") fields["refresh"] = true;
            if (fields.ContainsKey("token"))
            {
                var address = Addresses[(string)fields["token"]];
                fields["windowId"] = address["windowId"];
                fields["documentId"] = address["documentId"];
                if ((string)address["kind"] != "caret") fields["action"] = "replace";
                object flag;
                if (fields.TryGetValue("replaceText", out flag) && Object.Equals(flag, false)) fields.Remove("replaceText");
            }
            string text = bridge.Dispatch(Json.Serialize(fields));
            var result = (Dictionary<string, object>)Json.DeserializeObject(text);
            if (!Object.Equals(result["id"], fields["id"]) || !Object.Equals(result["version"], 1))
                throw new InvalidOperationException("Mismatched reply");
            if ((bool)result["ok"])
                Addresses.Add((string)result["token"], new Dictionary<string, object> {
                    {"windowId", result["windowId"]}, {"documentId", result["documentId"]}, {"kind", result["kind"]}
                });
            return text;
        }
    }

    internal static partial class Tests
    {
        private static void WriteConfirmation()
        {
            foreach (bool throws in new[] { false, true })
            {
                var app = new FakeWord();
                var doc = app.ActiveDocument;
                bool active = true;
                // Only Bridge consults this callback. WordSession completes its
                // own write and readback before the next activity check.
                var bridge = new Bridge(new WordSession(app), active: delegate {
                    if (!active && throws) throw new InvalidOperationException("private document information");
                    return active;
                });
                object token = Selection(bridge, "caret")["token"];
                doc.OnWrite = delegate { active = false; };
                var reply = Insert(bridge, token, false);
                Check(doc.Writes == 1 && doc.Undos == 0 && (string)reply["error"] == WordRecord.Unknown &&
                    Equals(reply["previousToken"], token) && !reply.ContainsKey("token"),
                    "lost confirmation after WordSession returned");
                active = true;
                doc.OnWrite = null;
                Check((string)Insert(bridge, token, false)["error"] == Bridge.Changed && doc.Writes == 1,
                    "returning to the editor cannot repeat the write");
                Check(!Equals(token, Selection(bridge, "equation")["token"]), "fresh read after lost confirmation");
            }

            var stale = new FakeWord();
            var editor = new Bridge(new WordSession(stale));
            object selected = Selection(editor, "caret")["token"];
            stale.ActiveDocument.Range(4, 4).Select();
            Check((string)Insert(editor, selected, false)["error"] == Bridge.Changed && stale.ActiveDocument.Writes == 0,
                "rejection inside WordSession before the write retains its reason");
        }

        private static void Protocol()
        {
            WriteConfirmation();
            var app = new FakeWord();
            var bridge = new Bridge(new WordSession(app));
            Func<object, Dictionary<string, object>> send = command =>
                (Dictionary<string, object>)Json.DeserializeObject(bridge.Dispatch(Json.Serialize(command)));
            int n = 0;
            Func<string> next = () => "formulaweave.word." + ++n;
            Func<Dictionary<string, object>> read = () => send(new { version = 1, id = next(), action = "selection", refresh = true });
            Func<Dictionary<string, object>, Dictionary<string, object>> write = selection =>
                new Dictionary<string, object> {
                    {"version", 1}, {"id", next()}, {"action", "insert"}, {"omml", Fraction("x")},
                    {"windowId", selection["windowId"]}, {"documentId", selection["documentId"]}, {"token", selection["token"]}
                };

            Check(!(bool)send(new { id = next(), action = "selection" })["ok"], "old client rejected");
            var initial = send(new { version = 1, id = next(), action = "selection" });
            Check((bool)initial["ok"], "initial binding");
            Check(!(bool)send(new { version = 1, id = next(), action = "selection" })["ok"], "missing address");
            Check(!(bool)send(new { version = 1, id = next(), action = "selection",
                windowId = initial["windowId"], documentId = "other" })["ok"], "wrong selection address");
            Check((bool)send(new { version = 1, id = next(), action = "selection",
                windowId = initial["windowId"], documentId = initial["documentId"] })["ok"], "bound selection");
            foreach (var corrupt in new Action<Dictionary<string, object>>[] {
                c => c.Remove("version"), c => c["version"] = "1", c => c["version"] = 2,
                c => c["action"] = "undo", c => c["action"] = "future", c => c["action"] = "replace",
                c => c["id"] = "foreign", c => c["id"] = "formulaweave.word." + (n - 1),
                c => c["id"] = "formulaweave.word.1", c => c["id"] = "formulaweave.word.0003",
                c => c.Remove("windowId"), c => c["windowId"] = "other", c => c["documentId"] = "other",
                c => c["token"] = "old", c => c["document"] = "private document information"
            })
            {
                var current = read();
                var request = write(current);
                corrupt(request);
                var error = send(request);
                Check(!(bool)error["ok"] && !error.ContainsKey("token") &&
                    !Json.Serialize(error).Contains("private document information"), "reject malformed message");
                Check(!(bool)send(write(current))["ok"], "rejected command revoked target");
            }
            Check(app.ActiveDocument.Writes == 0 && app.UndoRecord.Starts == 0, "no malformed command reached Word");
            var point = read();
            var insert = write(point);
            var accepted = send(insert);
            Check((bool)accepted["ok"] && Equals(accepted["previousToken"], point["token"]) &&
                !Equals(accepted["token"], point["token"]) && Equals(accepted["documentId"], point["documentId"]) &&
                Equals(accepted["windowId"], point["windowId"]), "receipt matches previous and current target");
            Check(!(bool)send(insert)["ok"] && app.ActiveDocument.Writes == 1, "same request cannot write twice");
            var equation = read();
            Check(!(bool)send(write(equation))["ok"] && app.ActiveDocument.Writes == 1, "insert cannot replace");
            var replace = write(read());
            replace["action"] = "replace";
            app.ActiveDocument.Failure = "after";
            var uncertain = send(replace);
            Check(!(bool)uncertain["ok"] && !uncertain.ContainsKey("token") && app.ActiveDocument.Writes == 2,
                "no new token after unconfirmed mutation");
            replace["id"] = next();
            Check(!(bool)send(replace)["ok"] && app.ActiveDocument.Writes == 2, "fresh id cannot repeat an uncertain write");
        }
    }
}
