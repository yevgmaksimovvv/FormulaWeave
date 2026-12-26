using System;
using System.Collections.Generic;
using System.Linq;
using System.Web.Script.Serialization;

namespace FormulaWeave.Word
{
    // One instance per visible WebView, created against its initial Word
    // window. Neither the background clipboard client nor another window
    // shares tickets. All methods run synchronously on Word's main STA.
    internal sealed class WordTools
    {
        private const string Page = "https://formulaweave.invalid/index.html";
        private const string Check = "Word не подтвердил результат. Проверьте документ и воспользуйтесь отменой Word, если нужно.";
        private readonly object application, owner, document, window;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer {
            MaxJsonLength = 12 * 1024 * 1024, RecursionLimit = 12
        };
        private BatchState snapshot;
        private BatchPlan prepared;
        private string token;
        private bool busy;
#if TOOL_TESTS
        internal static bool Diagnostics { get; set; }
#endif

        internal WordTools(object application, object owningWebViewCore)
        {
            BatchRules.Require(application != null && owningWebViewCore != null, BatchRules.WrongWindow);
            this.application = application;
            owner = owningWebViewCore;
            dynamic app = application;
            window = app.ActiveWindow;
            document = app.ActiveDocument;
            CheckWindow();
        }

        internal void Reset()
        {
            token = null;
            snapshot = null;
            prepared = null;
        }

        private void CheckWindow()
        {
            dynamic app = application;
            BatchRules.Require((int)app.Documents.Count > 0 &&
                Object.ReferenceEquals((object)app.ActiveWindow, window) &&
                Object.ReferenceEquals((object)app.ActiveDocument, document) &&
                Object.ReferenceEquals((object)((dynamic)window).Document, document), BatchRules.WrongWindow);
        }

        private BatchState Read(BatchPlan plan = null, bool selection = true)
        {
            CheckWindow();
            BatchRules.Require(!(bool)((dynamic)application).UndoRecord.IsRecordingCustomRecord,
                "Завершите другое действие в Word и обновите список.");
            var state = new BatchState(document, window, plan, selection);
            CheckWindow();
            return state;
        }

        private BatchState Fresh(BatchState original, BatchPlan plan = null)
        {
            var current = Read(plan);
            BatchRules.Require(original.Same(current), BatchRules.Stale);
            return current;
        }

        private void CheckRecording()
        {
            CheckWindow();
            BatchRules.Require((bool)((dynamic)application).UndoRecord.IsRecordingCustomRecord, Check);
        }

        private void Record(BatchState before, string title, Action run, Action<BatchState> verify)
        {
            CheckWindow();
            dynamic undo = ((dynamic)application).UndoRecord;
            dynamic doc = document;
            BatchRules.Require(!(bool)undo.IsRecordingCustomRecord, "Завершите другое действие в Word и повторите.");
            undo.StartCustomRecord(title);
            try
            {
                try
                {
                    CheckRecording();
                    run();
                    CheckRecording();
                }
                finally
                {
                    if ((bool)undo.IsRecordingCustomRecord) undo.EndCustomRecord();
                }
                // On Word 16, reading WordOpenXML itself ends the active
                // custom record. Never scan between native writes.
                verify(Read(null, false));
            }
            catch (Exception failure)
            {
#if TOOL_TESTS
                if (Diagnostics) Console.Error.WriteLine("Проверка внутри UndoRecord: " + failure);
#endif
                // The first write of every operation changes main-story text
                // or length. A rejected write has no record to undo. Saved
                // alone is never evidence that our edit actually ran.
                try
                {
                    CheckWindow();
                    BatchRules.Require(!(bool)undo.IsRecordingCustomRecord, Check);
                    if ((int)doc.Content.End != before.Length || BatchRules.Hash((string)doc.Content.Text) != before.TextHash)
                    {
                        BatchRules.Require((bool)doc.Undo(1), Check);
                        var restored = Read(null, false);
                        BatchRules.Require(restored.Length == before.Length && restored.TextHash == before.TextHash &&
                            restored.Source.Stamp == before.Source.Stamp, Check);
                        throw new ToolError("Word изменил результат иначе, чем в предпросмотре. Правка отменена.");
                    }
                }
                catch (ToolError) { throw; }
                catch (Exception) { throw new ToolError(Check); }
                throw new ToolError(failure is ToolError ? failure.Message : "Word не выполнил правку. Проверьте выбранное место.");
            }
        }

        private void Apply(BatchState before, BatchPlan plan)
        {
            var ranges = BatchRange.Resolve(document, before, plan);
            Record(before, "FormulaWeave — замена обозначений", delegate {
                foreach (var range in ranges)
                {
                    CheckRecording();
                    range.Replace(plan.Text);
                }
            }, delegate(BatchState result) {
                BatchRules.Require(result.Source.Stamp == before.Source.Expected, BatchRules.Inconsistent);
            });
        }

        private bool Number(BatchState before, string action, string target)
        {
            BatchRules.Require(before.Numbers != null, before.NumberError);
            int position = -1;
            bool display = false;
            NumberMark reference = null;
            if (action == "tools.number")
            {
                BatchRules.Require(before.AddError == "", before.AddError);
                BatchRange.Equation(document, before.Selected);
                position = before.Selected.End;
                display = before.Selected.Display;
            }
            else if (action == "tools.reference")
            {
                BatchRules.Require(before.LinkError == "", before.LinkError);
                reference = before.Numbers.Find(before.Source, target);
                position = before.Start;
            }
            else if (before.Numbers.Stale == 0) return false;

            string expected = before.Numbers.Predict(document, position, display, reference);
            string added = position < 0 ? null : (reference == null ? "FWEqu" : "FWRef") + BatchRules.Ticket();
            string bookmark = reference == null ? null : reference.Name;
            Record(before, "FormulaWeave — номера и ссылки", delegate {
                if (added != null) NumberBook.Add(document, position, display, added, bookmark);
                before.Numbers.Update(document, position, added != null && bookmark == null, CheckRecording);
            }, delegate(BatchState result) {
                BatchRules.Require(result.Numbers != null && result.Numbers.Stale == 0 &&
                    result.TextHash == expected && result.Source.Items.Count == before.Source.Items.Count &&
                    result.Source.Items.Zip(before.Source.Items, (a, b) => a.Omml == b.Omml &&
                        a.Display == b.Display && a.Section == b.Section).All(same => same), NumberBook.Invalid);
                before.Numbers.CheckSuccessor(result.Numbers, added, bookmark);
            });
            return true;
        }

        private static string StringField(Dictionary<string, object> request, string key)
        {
            object obj;
            BatchRules.Require(request.TryGetValue(key, out obj) && obj is string, BatchRules.Invalid);
            string value = (string)obj;
            BatchRules.Require(value.Length > 0 && value.Length <= 128 && !value.Any(Char.IsControl), BatchRules.Invalid);
            return value;
        }

        private object Execute(Dictionary<string, object> request, string id, string action)
        {
            if (action == "tools.scan")
            {
                Reset();
                BatchRules.Require(request.Count == 2, BatchRules.Invalid);
                snapshot = Read();
                token = BatchRules.Ticket();
                return snapshot.Response(id, token);
            }
            var original = snapshot;
            var plan = prepared;
            prepared = null;
            BatchRules.Require(original != null, BatchRules.Stale);
            if (action == "tools.apply")
            {
                Reset(); // consume before COM can run nested message loops
                BatchRules.Require(request.Count == 3 && plan != null && StringField(request, "plan") == plan.Key,
                    BatchRules.Stale);
                Apply(Fresh(original, plan), plan);
                return new { id = id, ok = true, count = plan.Picks.Length };
            }
            BatchRules.Require(StringField(request, "token") == token, BatchRules.Stale);
            if (action == "tools.prepare")
            {
                object raw;
                BatchRules.Require(request.Count == 5 && request.ContainsKey("picks"), BatchRules.Invalid);
                raw = request["picks"];
                var array = raw as object[];
                BatchRules.Require(array != null && array.Length <= 128 &&
                    array.All(k => k is string && ((string)k).Length <= 64), BatchRules.Invalid);
                var next = new BatchPlan(original.Source, array.Cast<string>().ToArray(), StringField(request, "text"));
                var checkedState = Fresh(original);
                BatchRange.Resolve(document, checkedState, next);
                prepared = next;
                return new {
                    id = id, ok = true, plan = next.Key, count = next.Picks.Length, changes = next.Preview(original.Source)
                };
            }

            Reset();
            string target = null;
            if (action == "tools.goto" || action == "tools.reference") target = StringField(request, "target");
            BatchRules.Require(request.Count == (target == null ? 3 : 4), BatchRules.Invalid);
            if (action == "tools.goto")
            {
                var state = Fresh(original);
                var entry = state.Source.Items.SingleOrDefault(i => i.Id == target);
                dynamic math = BatchRange.Equation(document, entry);
                CheckWindow();
                math.Range.Select();
                CheckWindow();
                dynamic selection = ((dynamic)window).Selection.Range;
                BatchRules.Require((int)selection.Start == entry.Start && (int)selection.End == entry.End, BatchRules.Stale);
                return new { id = id, ok = true, target = target };
            }
            BatchRules.Require(action == "tools.number" || action == "tools.reference" || action == "tools.update",
                BatchRules.Invalid);
            bool changed = Number(Fresh(original), action, target);
            return new { id = id, ok = true, changed = changed };
        }

        // A null reply is an unrelated message for the existing editor bridge.
        // Origin and WebView identity are separate checks, including on errors.
        internal string Dispatch(object sender, string source, string activeSource, string message)
        {
            if (!Object.ReferenceEquals(owner, sender) || source != Page || activeSource != Page || busy)
                return json.Serialize(new { id = "", ok = false, error = BatchRules.WrongWindow });
            string id = "";
            busy = true;
            try
            {
                BatchRules.Require(message != null && message.Length <= 2 * 1024 * 1024, BatchRules.Invalid);
                var request = json.DeserializeObject(message) as Dictionary<string, object>;
                BatchRules.Require(request != null, BatchRules.Invalid);
                string action = StringField(request, "action");
                if (!action.StartsWith("tools.", StringComparison.Ordinal)) return null;
                id = StringField(request, "id");
                BatchRules.Require(message.Length <= 16384, BatchRules.Invalid);
                return json.Serialize(Execute(request, id, action));
            }
            catch (Exception error)
            {
#if TOOL_TESTS
                if (Diagnostics && !(error is ToolError)) Console.Error.WriteLine(error);
#endif
                Reset();
                return json.Serialize(new {
                    id = id, ok = false, error = error is ToolError ? error.Message :
                        "Не удалось сверить диапазоны Word. Обновите список или откройте копию DOCX."
                });
            }
            finally { busy = false; }
        }
    }
}
