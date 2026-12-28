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

        private bool CurrentInvocation()
        {
            return invocation == generation && active() && invocation == generation;
        }

        private void CheckWindow()
        {
            dynamic app = application;
            BatchRules.Require(CurrentInvocation() && (int)app.Documents.Count > 0 &&
                Object.ReferenceEquals((object)app.ActiveWindow, window) &&
                Object.ReferenceEquals((object)app.ActiveDocument, document) &&
                Object.ReferenceEquals((object)((dynamic)window).Document, document) &&
                CurrentInvocation(), BatchRules.WrongWindow);
        }

        private string ReadXml(object range)
        {
            CheckWindow();
            string xml;
            try { xml = WordRecord.ReadXml(application, range); }
            catch (UserError error) { throw new ToolError(error.Message); }
            CheckWindow();
            return xml;
        }

        private BatchState Read(BatchPlan plan = null, bool selection = true)
        {
            CheckWindow();
            BatchRules.Require(!(bool)((dynamic)application).UndoRecord.IsRecordingCustomRecord,
                "Завершите другое действие в Word и обновите список.");
            var state = new BatchState(document, window, ReadXml, plan, selection);
            CheckWindow();
            return state;
        }

        private BatchState Fresh(BatchState original, BatchPlan plan = null)
        {
            var current = Read(plan);
            BatchRules.Require(original.Same(current), BatchRules.Stale);
            return current;
        }

        private bool Unchanged(BatchState before)
        {
            try
            {
                var state = Read(null, false);
                return state.TextHash == before.TextHash && state.Length == before.Length &&
                    state.Name == before.Name && state.Source.Stamp == before.Source.Stamp &&
                    state.Source.Styles == before.Source.Styles;
            }
            catch (Exception) { return false; }
        }

        private void Record(BatchState before, BatchProof proof, string title,
            Action<BatchWrite> run, Action<BatchState> verify)
        {
            CheckWindow();
            var group = new WordRecord((object)((dynamic)application).UndoRecord, title);
            Action current = delegate {
                CheckWindow();
                BatchState.Writable(document, window);
                group.RequireOwned();
                BatchRules.Require(CurrentInvocation(), BatchRules.Stale);
            };
            BatchWrite write = delegate(Action validate, Action change, Action finalCheck) {
                current();
                if (!group.Attempted)
                {
                    proof.Check();
                    current();
                }
                if (!group.Attempted) invalidateEditor();
                Func<bool> fresh = delegate {
                    if (!CurrentInvocation()) return false;
                    CheckWindow();
                    BatchState.Writable(document, window);
                    validate();
                    return CurrentInvocation();
                };
                group.BeforeWrite(fresh, delegate {
                    if (!CurrentInvocation()) return false;
                    CheckWindow();
                    BatchState.Writable(document, window);
                    if (finalCheck != null) finalCheck();
                    return CurrentInvocation();
                });
                change();
                current();
            };
            try
            {
                int length = 0;
                string hash = null;
                group.Execute(delegate {
                    current();
                    run(write);
                    current();
                    dynamic content = ((dynamic)document).Content;
                    length = (int)content.End;
                    hash = BatchRules.Hash((string)content.Text);
                    current();
                });
                // WordOpenXML itself may end a custom record. Only verify the
                // final XML after the explicit close has been confirmed.
                var result = Read(null, false);
                BatchRules.Require(result.Length == length && result.TextHash == hash, BatchRules.Inconsistent);
                verify(result);
            }
            catch (Exception failure)
            {
                if (!group.Attempted)
                {
                    if (failure is UserError) throw new ToolError(failure.Message);
                    throw;
                }
                throw new ToolError(group.Ended && Unchanged(before) ? WordRecord.Unchanged : WordRecord.Unknown);
            }
        }

        private BatchProof Prove(BatchState before, BatchPlan plan, BatchRange[] ranges)
        {
            return new BatchProof(document, window, before, "tools.apply", plan.Picks.Select(p => p.Ordinal), ranges);
        }

        private void Apply(BatchState before, BatchPlan plan)
        {
            var ranges = BatchRange.Resolve(document, before, plan, ReadXml);
            var proof = Prove(before, plan, ranges);
            BatchRules.Require(proof.Signature == plan.NativeSignature, BatchRules.Stale);
            Record(before, proof, "FormulaWeave — замена обозначений", delegate(BatchWrite write) {
                foreach (var range in ranges) range.Replace(document, plan.Text, proof, write);
            }, delegate(BatchState result) {
                BatchRules.Require(result.Source.Stamp == before.Source.Expected, BatchRules.Inconsistent);
            });
        }

        private bool Number(BatchState before, string action, string target, string scheme)
        {
            BatchRules.Require(before.Numbers != null, before.NumberError);
            int position = -1;
            bool display = false;
            NumberMark reference = null;
            var equations = before.Numbers.Equations.Select(n => n.Ordinal).ToList();
            if (action == "tools.number")
            {
                BatchRules.Require(before.AddError == "", before.AddError);
                BatchRange.Equation(document, before.Selected, ReadXml);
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
            var book = before.Numbers;
            var format = scheme == null ? book.Plan.Scheme : NumberScheme.Parse(scheme);
            BatchRules.Require(!book.Conflicts(before.Source, format),
                "Имя последовательности занято другим полем. Выберите другую схему или верните прежнюю.");
            bool switching = format.Key != book.Plan.Scheme.Key;
            BatchRules.Require(!switching || action == "tools.update" || book.Equations.Length == 0,
                "Сначала обновите существующие номера по выбранной схеме.");
            var numbering = new NumberPlan(format, before.Source, book.Equations,
                action == "tools.number" ? before.Selected : null);
            BatchRules.Require(numbering.Error == "", numbering.Error);
            if (action == "tools.update" && (book.Equations.Length == 0 || !switching && book.Stale == 0)) return false;

            string foreign = NumberBook.FieldStamp(document, before.Numbers);
            string expected = before.Numbers.Predict(document, position, display, reference, numbering);
            string added = position < 0 ? null : (reference == null ? "FWEqu" : "FWRef") + BatchRules.Ticket();
            string bookmark = reference == null ? null : reference.Name;
            var proof = new BatchProof(document, window, before, action, equations);
            var mutation = new NumberBook.Mutation(document, before, proof, position, display, added, bookmark, numbering);
            Record(before, proof, "FormulaWeave — номера и ссылки", delegate(BatchWrite write) {
                mutation.Run(write);
                BatchRules.Require(BatchRules.Hash((string)((dynamic)document).Content.Text) == expected, NumberBook.Invalid);
            }, delegate(BatchState result) {
                BatchRules.Require(result.Numbers != null && result.Numbers.Stale == 0 &&
                    result.TextHash == expected && NumberBook.FieldStamp(document, result.Numbers) == foreign &&
                    before.Source.SameLayout(result.Source, display ? before.Selected.Paragraph : 0), NumberBook.Invalid);
                mutation.CheckSuccessor(result.Numbers);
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
                var ranges = BatchRange.Resolve(document, checkedState, next, ReadXml);
                next.NativeSignature = Prove(checkedState, next, ranges).Signature;
                prepared = next;
                return new {
                    id = id, ok = true, plan = next.Key, count = next.Picks.Length, changes = next.Preview(original.Source)
                };
            }

            Consume();
            string target = null;
            if (action == "tools.goto" || action == "tools.reference") target = StringField(request, "target");
            string scheme = (action == "tools.update" || action == "tools.number") && request.ContainsKey("scheme")
                ? StringField(request, "scheme") : null;
            BatchRules.Require(request.Count == (target == null && scheme == null ? 3 : 4), BatchRules.Invalid);
            if (action == "tools.goto")
            {
                var state = Fresh(original);
                var entry = state.Source.Items.SingleOrDefault(i => i.Id == target);
                dynamic math = BatchRange.Equation(document, entry, ReadXml);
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
            bool changed = Number(Fresh(original), action, target, scheme);
            return new { id = id, ok = true, changed = changed };
        }

        // A null reply is an unrelated message for the existing editor bridge.
        // Origin and WebView identity are separate checks, including on errors.
        internal string Dispatch(object sender, string source, string activeSource, string message,
            Func<WordTools> rebind = null)
        {
            if (!Object.ReferenceEquals(owner, sender) || source != Page || activeSource != Page || busy)
                return json.Serialize(new { id = "", ok = false, error = BatchRules.WrongWindow });
            string id = "";
            bool toolsCommand = false;
            busy = true;
            invocation = ++generation;
            try
            {
                BatchRules.Require(message != null && message.Length <= 2 * 1024 * 1024, BatchRules.Invalid);
                var request = json.DeserializeObject(message) as Dictionary<string, object>;
                BatchRules.Require(request != null, BatchRules.Invalid);
                // Route the editor envelope before reading its possibly malformed
                // action. Only Bridge can reject it with the original id and revoke
                // the selection. A tools.* action cannot override that envelope.
                object key;
                if (request.ContainsKey("version") || (request.TryGetValue("id", out key) && key is string &&
                    ((string)key).StartsWith(Bridge.IdPrefix, StringComparison.Ordinal))) return null;
                string action = StringField(request, "action");
                if (!action.StartsWith("tools.", StringComparison.Ordinal)) return null;
                toolsCommand = true;
                id = StringField(request, "id");
                BatchRules.Require(message.Length <= 16384, BatchRules.Invalid);
                // Only an explicit refresh may switch this visible editor to
                // the active Word window. Replay a plain read on the new
                // binding without carrying any previous token or selection.
                if (action == "tools.scan" && request.ContainsKey("refresh"))
                {
                    BatchRules.Require(request.Count == 3 && Object.Equals(request["refresh"], true), BatchRules.Invalid);
                    BatchRules.Require(CurrentInvocation() && rebind != null, BatchRules.WrongWindow);
                    var current = rebind();
                    request.Remove("refresh");
                    if (!Object.ReferenceEquals(current, this))
                        return current.Dispatch(sender, source, activeSource, json.Serialize(request));
                }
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
                // Unparseable messages cannot be attributed to either channel.
                if (!toolsCommand) invalidateEditor();
                return json.Serialize(new {
                    id = id, ok = false, error = error is ToolError ? error.Message :
                        "Не удалось сверить диапазоны Word. Обновите список или откройте копию DOCX."
                });
            }
            finally { busy = false; }
        }
    }
}
