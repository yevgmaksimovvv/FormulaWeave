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
        internal const string Page = "https://formulaweave.invalid/index.html";
        private const string Check = "Word не подтвердил результат. Часть изменений могла сохраниться. Проверьте документ и историю отмены перед повтором.";
        private readonly object application, owner, document, window;
        private readonly Func<bool> active;
        private readonly Action invalidateEditor;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer {
            MaxJsonLength = 12 * 1024 * 1024, RecursionLimit = 12
        };
        private BatchState snapshot;
        private BatchPlan prepared;
        private string token;
        private bool busy;
        private long generation, invocation;
#if TOOL_TESTS
        internal static bool Diagnostics { get; set; }
#endif

        internal WordTools(object application, object owningWebViewCore, object document, object window,
            Func<bool> active, Action invalidateEditor)
        {
            BatchRules.Require(application != null && owningWebViewCore != null && document != null &&
                window != null && active != null && invalidateEditor != null, BatchRules.WrongWindow);
            this.application = application;
            owner = owningWebViewCore;
            this.document = document;
            this.window = window;
            this.active = active;
            this.invalidateEditor = invalidateEditor;
        }

        private void Consume()
        {
            token = null;
            snapshot = null;
            prepared = null;
        }

        // External invalidation can re-enter on the Word STA, including from
        // inside StartCustomRecord. It also cancels the in-flight operation.
        internal void Reset()
        {
            generation++;
            Consume();
        }

        private void CheckWindow()
        {
            dynamic app = application;
            BatchRules.Require(invocation == generation && active() && (int)app.Documents.Count > 0 &&
                Object.ReferenceEquals((object)app.ActiveWindow, window) &&
                Object.ReferenceEquals((object)app.ActiveDocument, document) &&
                Object.ReferenceEquals((object)((dynamic)window).Document, document) &&
                invocation == generation && active(), BatchRules.WrongWindow);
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

        private static bool Own(object record, string title)
        {
            dynamic current = record;
            return (bool)current.IsRecordingCustomRecord && (int)current.CustomRecordLevel == 1 &&
                (string)current.CustomRecordName == title;
        }

        private string MainState()
        {
            dynamic content = ((dynamic)document).Content;
            return ((int)content.End) + "/" + BatchRules.Hash((string)content.Text);
        }

        private void Record(BatchState before, BatchProof proof, string title,
            Action<Action> run, Action<BatchState> verify)
        {
            CheckWindow();
            object record = ((dynamic)application).UndoRecord;
            dynamic undo = record;
            bool attempted = false, completed = false, ended = false;
            string written = null, failureState = null;
            BatchRules.Require(!(bool)undo.IsRecordingCustomRecord, "Завершите другое действие в Word и повторите.");
            Action current = delegate {
                CheckWindow();
                BatchState.Writable(document, window);
                BatchRules.Require(Own(record, title) && invocation == generation && active(), BatchRules.Stale);
            };
            // Only the call immediately preceding a native setter may mark a
            // write as attempted. A rejected preflight must never consume Undo.
            Action beginWrite = delegate {
                current();
                if (attempted) return;
                proof.Check();
                current();
                invalidateEditor();
                attempted = true;
            };
            try
            {
                try
                {
                    undo.StartCustomRecord(title);
                    current();
                    run(beginWrite);
                    current();
                    BatchRules.Require(attempted, BatchRules.Stale);
                    completed = true;
                }
                finally
                {
                    if (Own(record, title))
                    {
                        try
                        {
                            if (attempted)
                            {
                                current();
                                written = MainState();
                                if (!completed) failureState = proof.AtFailure();
                                current();
                            }
                        }
                        finally
                        {
                            // Close only our own record, including a rejected
                            // empty one. Leave a replaced or nested record alone.
                            if (Own(record, title))
                            {
                                undo.EndCustomRecord();
                                ended = true;
                            }
                        }
                    }
                }
                BatchRules.Require(ended && written != null, Check);
                // On Word 16, reading WordOpenXML itself ends the active
                // custom record. Never scan between native writes.
                var result = Read(null, false);
                BatchRules.Require(written == result.Length + "/" + result.TextHash, Check);
                verify(result);
            }
            catch (Exception failure)
            {
#if TOOL_TESTS
                if (Diagnostics) Console.Error.WriteLine("Проверка записи: " + failure.GetType().Name);
#endif
                if (!attempted) throw;
                // Word offers no reliable handle to the top of the Undo
                // stack once the record is closed. A failure detected only
                // during post-verification might be a newer user operation.
                if (completed || !ended || written == null || failureState == null) throw new ToolError(Check);
                if (written == before.Length + "/" + before.TextHash)
                    throw new ToolError(failure is ToolError ? failure.Message :
                        "Word не подтвердил изменение. Проверьте выбранное место перед повтором.");
                // The native setter failed inside the record. Require more
                // than the text checksum before touching the undo stack.
                try
                {
                    CheckWindow();
                    BatchState.Writable(document, window);
                    BatchRules.Require(proof.AtFailure() == failureState && MainState() == written &&
                        !(bool)undo.IsRecordingCustomRecord, Check);
                    CheckWindow();
                    BatchRules.Require((bool)((dynamic)document).Undo(1), Check);
                    var restored = Read(null, false);
                    BatchRules.Require(restored.Length == before.Length && restored.TextHash == before.TextHash &&
                        restored.Source.Stamp == before.Source.Stamp, Check);
                }
                catch (Exception) { throw new ToolError(Check); }
                throw new ToolError("Word изменил результат иначе, чем в предпросмотре. Правка отменена.");
            }
        }

        private BatchProof Prove(BatchState before, BatchPlan plan, BatchRange[] ranges)
        {
            return new BatchProof(document, window, before, "tools.apply", plan.Picks.Select(p => p.Ordinal), ranges);
        }

        private void Apply(BatchState before, BatchPlan plan)
        {
            var ranges = BatchRange.Resolve(document, before, plan);
            var proof = Prove(before, plan, ranges);
            BatchRules.Require(proof.Signature == plan.NativeSignature, BatchRules.Stale);
            Record(before, proof, "FormulaWeave — замена обозначений", delegate(Action beginWrite) {
                foreach (var range in ranges) range.Replace(document, plan.Text, beginWrite);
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
            var equations = before.Numbers.Equations.Select(n => n.Ordinal).ToList();
            if (action == "tools.number")
            {
                BatchRules.Require(before.AddError == "", before.AddError);
                BatchRange.Equation(document, before.Selected);
                equations.Add(before.Selected.Ordinal);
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

            string foreign = NumberBook.FieldStamp(document, before.Numbers);
            string expected = before.Numbers.Predict(document, position, display, reference);
            string added = position < 0 ? null : (reference == null ? "FWEqu" : "FWRef") + BatchRules.Ticket();
            string bookmark = reference == null ? null : reference.Name;
            var proof = new BatchProof(document, window, before, action, equations);
            Record(before, proof, "FormulaWeave — номера и ссылки", delegate(Action beginWrite) {
                if (added != null) NumberBook.Add(document, position, display, added, bookmark, beginWrite);
                before.Numbers.Update(document, position, added != null && bookmark == null, beginWrite,
                    reference == null ? null : added, bookmark);
                BatchRules.Require(BatchRules.Hash((string)((dynamic)document).Content.Text) == expected, NumberBook.Invalid);
            }, delegate(BatchState result) {
                BatchRules.Require(result.Numbers != null && result.Numbers.Stale == 0 &&
                    result.TextHash == expected && NumberBook.FieldStamp(document, result.Numbers) == foreign &&
                    before.Source.SameLayout(result.Source, display ? before.Selected.Paragraph : 0), NumberBook.Invalid);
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
            if (action == "tools.reset" || action == "tools.scan")
            {
                Consume();
                BatchRules.Require(request.Count == 2, BatchRules.Invalid);
                if (action == "tools.reset") return new { id = id, ok = true };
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
                Consume(); // consume before COM can run nested message loops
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
                var ranges = BatchRange.Resolve(document, checkedState, next);
                next.NativeSignature = Prove(checkedState, next, ranges).Signature;
                prepared = next;
                return new {
                    id = id, ok = true, plan = next.Key, count = next.Picks.Length, changes = next.Preview(original.Source)
                };
            }

            Consume();
            string target = null;
            if (action == "tools.goto" || action == "tools.reference") target = StringField(request, "target");
            BatchRules.Require(request.Count == (target == null ? 3 : 4), BatchRules.Invalid);
            if (action == "tools.goto")
            {
                var state = Fresh(original);
                var entry = state.Source.Items.SingleOrDefault(i => i.Id == target);
                dynamic math = BatchRange.Equation(document, entry);
                CheckWindow();
                state.CheckSelection(document, window);
                CheckWindow();
                invalidateEditor();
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
            invocation = ++generation;
            try
            {
                BatchRules.Require(message != null && message.Length <= 2 * 1024 * 1024, BatchRules.Invalid);
                var request = json.DeserializeObject(message) as Dictionary<string, object>;
                BatchRules.Require(request != null, BatchRules.Invalid);
                string action = StringField(request, "action");
                if (!action.StartsWith("tools.", StringComparison.Ordinal)) return null;
                id = StringField(request, "id");
                BatchRules.Require(message.Length <= 16384, BatchRules.Invalid);
                if (action != "tools.reset") CheckWindow();
                var result = Execute(request, id, action);
                if (action != "tools.reset") CheckWindow();
                return json.Serialize(result);
            }
            catch (Exception error)
            {
#if TOOL_TESTS
                if (Diagnostics && !(error is ToolError)) Console.Error.WriteLine(error.GetType().Name + " " + error.StackTrace);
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
