using System;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Collections.Generic;
using System.Web.Script.Serialization;

namespace FormulaWeave.Word
{
    internal sealed class UserError : Exception
    {
        internal UserError(string message, Exception cause = null) : base(message, cause) { }
    }

    // Only the most recent snapshot is live. A Word.Range would follow edits
    // and would therefore be the wrong thing to hold across WebView callbacks.
    internal sealed class Target
    {
        internal readonly object Document, Window;
        internal readonly int SelectionStart, SelectionEnd, Start, End, Length, SelectionType;
        internal readonly string Kind, Value, Stamp, Appearance, Formatting;
        internal readonly bool Saved;
        internal readonly string ExchangeLocation;
        internal readonly string Token = Guid.NewGuid().ToString("N");

        internal Target(object document, object window, int selectionStart, int selectionEnd,
            int start, int end, int length, string kind, string value, string stamp, string appearance, bool saved,
            int selectionType = 0, string formatting = null, string exchangeLocation = null)
        {
            Document = document;
            Window = window;
            SelectionStart = selectionStart;
            SelectionEnd = selectionEnd;
            Start = start;
            End = end;
            Length = length;
            Kind = kind;
            Value = value;
            Stamp = stamp;
            Appearance = appearance;
            SelectionType = selectionType;
            Formatting = formatting;
            ExchangeLocation = exchangeLocation;
            Saved = saved;
        }

        internal static Target Unsupported(string reason = null)
        {
            return new Target(null, null, 0, 0, 0, 0, 0, "unsupported", reason, null, null, false);
        }

        internal bool Writable { get { return Kind == "caret" || Kind == "text" || Kind == "equation"; } }

        internal bool Matches(Target other)
        {
            return other != null && Writable && Kind == other.Kind && ExchangeLocation == other.ExchangeLocation &&
                Object.ReferenceEquals(Document, other.Document) && Object.ReferenceEquals(Window, other.Window) &&
                SelectionStart == other.SelectionStart && SelectionEnd == other.SelectionEnd &&
                Start == other.Start && End == other.End && Length == other.Length &&
                SelectionType == other.SelectionType && Stamp == other.Stamp && Appearance == other.Appearance &&
                Formatting == other.Formatting && Saved == other.Saved && Value == other.Value;
        }
    }

    internal interface IDocsSession
    {
        bool WholeSelection();
        Target CaptureDocs(bool paste, Target expected);
        bool InsertDocs(Target target, string package, Func<bool> current);
    }

    internal interface IWordSession
    {
        Target Capture();
        Target Insert(Target target, string package);
    }

    internal interface IWordNavigation
    {
        Target Navigate(Target target, string action, out bool boundary);
    }

    internal sealed class WordSession : IWordSession, IDocsSession, IWordNavigation
    {
        private const string UndoName = "FormulaWeave";
        private readonly dynamic app;
        private readonly Func<bool> editorActive, panelFocused;

        private readonly Func<object, bool> foreground;

        internal WordSession(object application, Func<bool> editorActive = null, Func<bool> panelFocused = null,
            Func<object, bool> foreground = null)
        {
            app = application;
            this.foreground = foreground;
            this.editorActive = editorActive;
            this.panelFocused = panelFocused;
        }

        internal static string Digest(string text)
        {
            using (var hash = SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(Encoding.Unicode.GetBytes(text ?? "")));
        }

        private static string Appearance(dynamic range)
        {
            return BatchState.Appearance((object)range);
        }

        private static bool SafeRange(dynamic range)
        {
            // wdInFieldCode, wdInFieldResult, wdInContentControl
            return (int)range.Font.Hidden == 0 &&
                !(bool)range.Information[44] && !(bool)range.Information[45] && !(bool)range.Information[46] &&
                (int)range.Fields.Count == 0 && (int)range.ContentControls.Count == 0 &&
                (int)range.Revisions.Count == 0 && (int)range.InlineShapes.Count == 0 &&
                (int)range.Hyperlinks.Count == 0 && (int)range.Comments.Count == 0 &&
                (int)range.Bookmarks.Count == 0;
        }

        public Target Capture()
        {
            if ((bool)app.UndoRecord.IsRecordingCustomRecord)
                return Target.Unsupported("Word уже записывает другое действие. Повторите после его завершения.");
            return Capture(false, false, null);
        }

        // Do not export XML or copy text to detect a whole Word equation.
        private static string ExchangeLocation(object document)
        {
            // Held only in the pending native operation. Never sent to a
            // page, rendered, logged or used to locate another document.
            string name = (string)((dynamic)document).FullName;
            if (String.IsNullOrEmpty(name)) throw new UserError(Bridge.Changed);
            return name;
        }

        public bool WholeSelection()
        {
            if ((int)app.Documents.Count == 0) return false;
            dynamic window = app.ActiveWindow;
            if (foreground != null && !foreground((object)window)) return false;
            dynamic selection = window.Selection;
            if ((int)selection.Type != 2 || (int)selection.StoryType != 1) return false;
            dynamic range = selection.Range;
            if ((bool)range.Information[12] || (int)range.OMaths.Count != 1) return false;
            dynamic equation = range.OMaths[1].Range;
            return (int)range.Start < (int)range.End && (int)range.Start == (int)equation.Start &&
                (int)range.End == (int)equation.End && Object.ReferenceEquals((object)window, (object)app.ActiveWindow);
        }

        public Target CaptureDocs(bool paste, Target expected)
        {
            if ((bool)app.UndoRecord.IsRecordingCustomRecord) return Target.Unsupported();
            return Capture(true, paste, expected);
        }

        private string ReadXml(object range)
        {
            if (editorActive != null && !editorActive()) throw new UserError(Bridge.Changed);
            return WordRecord.ReadXml((object)app, range);
        }

        private Target Capture(bool docs, bool paste, Target expected, Action<object, int, int> readStructure = null)
        {
            if (editorActive != null && !editorActive()) throw new UserError(Bridge.Changed);
            if ((int)app.Documents.Count == 0) return Target.Unsupported("Откройте редактируемый документ в Word.");
            dynamic doc = app.ActiveDocument;
            dynamic window = app.ActiveWindow;
            if (docs && foreground != null && !foreground((object)window)) return Target.Unsupported();
            string location = docs ? ExchangeLocation((object)doc) : null;
            if (docs && expected != null && expected.ExchangeLocation != location) throw new UserError(Bridge.Changed);
            if (expected != null && (!Object.ReferenceEquals(expected.Document, (object)doc) ||
                !Object.ReferenceEquals(expected.Window, (object)window))) return Target.Unsupported();
            dynamic selection = window.Selection;
            int type = (int)selection.Type;
            if ((bool)doc.ReadOnly || (int)doc.ProtectionType != -1)
                return Target.Unsupported("Документ защищён или доступен только для чтения. Выберите редактируемый документ.");
            if ((bool)doc.TrackRevisions)
                return Target.Unsupported("В документе включена запись исправлений. Вставка через надстройку недоступна.");
            if ((type != 1 && type != 2) || (int)selection.StoryType != 1)
                return Target.Unsupported("Выберите уравнение, текст или точку вставки в основном тексте Word.");

            dynamic range = selection.Range;
            if (docs && (bool)range.Information[12]) return Target.Unsupported();
            int start = (int)range.Start, end = (int)range.End;
            int length = (int)doc.Content.End;
            if (start < 0 || end < start || end >= length || end - start > EquationXml.Limit)
                return Target.Unsupported();

            int from = start, to = end;
            string kind, value = null;
            dynamic maths = range.OMaths;
            int count = (int)maths.Count;
            if (count > 1) return Target.Unsupported("Выделено несколько уравнений. Выберите только одно.");
            // Не читать текст обычного выделения ради Ctrl+C. В режиме обмена
            // курсор внутри или на границе OMath не считается полной формулой.
            if (docs && (start == end ? !paste || count != 0 : count != 1)) return Target.Unsupported();
            if (count == 1)
            {
                dynamic equation = maths[1];
                range = equation.Range;
                from = (int)range.Start;
                to = (int)range.End;
                // Word also reports one OMath at each *outside* boundary.
                // Neither insertion nor replacement is unambiguous there.
                if (start == end && (start == from || start == to))
                    return Target.Unsupported("Курсор стоит на границе формулы. Выделите её целиком или переместите курсор и обновите выделение.");
                if (start < from || end > to || (start != end && (start != from || end != to)))
                    return Target.Unsupported("Выделите только одно уравнение целиком или поставьте курсор внутри него.");
                if (to - from > EquationXml.Limit) return Target.Unsupported("Слишком большое уравнение для редактора.");
                kind = "equation";
                if (readStructure != null) readStructure((object)equation, from, to);
                value = EquationXml.Extract(ReadXml((object)range));
            }
            else if (start == end) kind = "caret";
            else
            {
                if (end - start > 8192) return Target.Unsupported("Выделите не более 8192 символов в одном абзаце.");
                value = (string)range.Text;
                if (String.IsNullOrEmpty(value) || value.Length > 8192 || value.Any(Char.IsControl))
                    return Target.Unsupported();
                kind = "text";
            }
            if (!SafeRange((object)range))
                return Target.Unsupported("В выбранной области есть поля, ссылки или служебные элементы Word. Выберите другой фрагмент.");
            // Never retain or transmit the main story. Compare the digest
            // independently of the Saved flag.
            var snapshot = new Target(doc, window, start, end, from, to, length, kind, value, Digest((string)doc.Content.Text),
                Appearance((object)range), (bool)doc.Saved, type,
                kind == "text" ? Digest(EquationXml.SelectionFormatting(ReadXml((object)range))) : null, location);
            // Сериализация WordOpenXML может допустить повторный вход в Word.
            // Старый Range остаётся живым и сам по себе не подтверждает выбор.
            if (!SelectionCurrent(snapshot)) throw new UserError(Bridge.Changed);
            return snapshot;
        }

        private static bool Navigable(object value)
        {
            dynamic range = value;
            return (int)range.StoryType == 1 && !(bool)range.Information[12] && SafeRange(value);
        }

        private Target ReadNavigation(Target target)
        {
            if (!Active(target) || (bool)app.UndoRecord.IsRecordingCustomRecord)
                throw new UserError(Bridge.Changed);
            return Capture(false, false, target);
        }

        private Target CheckOrigin(Target target)
        {
            Target fresh = ReadNavigation(target);
            if (!target.Matches(fresh) || (bool)app.UndoRecord.IsRecordingCustomRecord ||
                !SelectionCurrent(target) || panelFocused == null || !panelFocused())
                throw new UserError(Bridge.Changed);
            return fresh;
        }

        public Target Navigate(Target target, string action, out bool boundary)
        {
            boundary = false;
            if (!SelectionCurrent(target) || panelFocused == null || !panelFocused()) throw new UserError(Bridge.Changed);
            if (action == "return")
            {
                dynamic pane = ((dynamic)target.Window).ActivePane;
                CheckOrigin(target);
                pane.Activate();
                Target same = ReadNavigation(target);
                if (!target.Matches(same)) throw new UserError(Bridge.Changed);
                return same;
            }

            // OMaths is ordered and one-based. Never skip a neighbour.
            dynamic maths = ((dynamic)target.Document).Content.OMaths;
            int count = (int)maths.Count, lo = 1, hi = count;
            while (lo <= hi)
            {
                int index = lo + (hi - lo) / 2;
                dynamic origin = maths[index].Range;
                int position = (int)origin.Start;
                if (position < target.Start) { lo = index + 1; continue; }
                if (position > target.Start) { hi = index - 1; continue; }
                if ((int)origin.End != target.End || !Navigable((object)origin))
                    throw new UserError(Bridge.Changed);
                int adjacent = index + (action == "next" ? 1 : -1);
                if (adjacent < 1 || adjacent > count)
                {
                    boundary = true;
                    return CheckOrigin(target);
                }
                dynamic range = maths[adjacent].Range;
                int start = (int)range.Start, end = (int)range.End;
                if (start < 0 || end <= start || end >= target.Length || end - start > EquationXml.Limit ||
                    (action == "next" ? start < target.End : end > target.Start) || !Navigable((object)range))
                    throw new UserError(Bridge.Changed);
                string expected = EquationXml.Extract(ReadXml((object)range));
                if ((int)range.Start != start || (int)range.End != end || (int)maths.Count != count)
                    throw new UserError(Bridge.Changed);
                CheckOrigin(target);
                range.Select();
                Target result = ReadNavigation(target);
                if (result.Kind != "equation" || result.Start != start || result.End != end ||
                    result.SelectionStart != start || result.SelectionEnd != end || result.Value != expected ||
                    result.Length != target.Length || result.Stamp != target.Stamp || result.Saved != target.Saved ||
                    !Navigable((object)range) || !SelectionCurrent(result)) throw new UserError(Bridge.Changed);
                return result;
            }
            throw new UserError(Bridge.Changed);
        }

        private bool Active(Target target)
        {
            return (editorActive == null || editorActive()) && (int)app.Documents.Count != 0 &&
                Object.ReferenceEquals((object)app.ActiveDocument, target.Document) &&
                Object.ReferenceEquals((object)app.ActiveWindow, target.Window) &&
                (target.ExchangeLocation == null || ExchangeLocation(target.Document) == target.ExchangeLocation);
        }

        private bool SelectionCurrent(Target target)
        {
            if (!Active(target)) return false;
            dynamic doc = target.Document, selection = ((dynamic)target.Window).Selection;
            if ((int)selection.Type != target.SelectionType || (int)selection.StoryType != 1 ||
                (bool)doc.ReadOnly || (int)doc.ProtectionType != -1 || (bool)doc.TrackRevisions ||
                (bool)doc.Saved != target.Saved || (int)doc.Content.End != target.Length) return false;
            dynamic live = selection.Range;
            if ((int)live.Start != target.SelectionStart || (int)live.End != target.SelectionEnd) return false;
            dynamic equations = live.OMaths;
            if (target.Kind == "equation")
            {
                if ((int)equations.Count != 1) return false;
                live = equations[1].Range;
            }
            else if ((int)equations.Count != 0) return false;
            return (int)live.Start == target.Start && (int)live.End == target.End &&
                SafeRange((object)live) && Active(target);
        }

        // Между StartCustomRecord и InsertXML Word может обработать другое
        // событие. Не читаем здесь WordOpenXML, поскольку его получение
        // в Word способно закрыть только что открытую запись.
        private bool ReadyToInsert(Target target, object destination, string expectedStructure)
        {
            if (!Active(target)) return false;
            dynamic doc = target.Document, window = target.Window, writeRange = destination;
            dynamic selection = window.Selection;
            if ((int)selection.Type != target.SelectionType || (int)selection.StoryType != 1 ||
                (bool)doc.ReadOnly || (int)doc.ProtectionType != -1 || (bool)doc.TrackRevisions ||
                (bool)doc.Saved != target.Saved || (int)doc.Content.End != target.Length) return false;
            dynamic current = selection.Range;
            if (foreground != null && (!foreground((object)window) || (bool)current.Information[12])) return false;
            if ((int)current.Start != target.SelectionStart || (int)current.End != target.SelectionEnd) return false;
            dynamic equations = current.OMaths;
            if (target.Kind == "equation")
            {
                if ((int)equations.Count != 1) return false;
                dynamic equation = equations[1];
                current = equation.Range;
                if ((int)current.Start != target.Start || (int)current.End != target.End ||
                    EquationStructure.Read((object)equation, target.Start, target.End) != expectedStructure) return false;
            }
            else if ((int)equations.Count != 0 || target.Kind == "text" && (string)current.Text != target.Value)
                return false;
            if ((int)current.Start != target.Start || (int)current.End != target.End ||
                !SafeRange((object)current) || Appearance((object)current) != target.Appearance ||
                Digest((string)doc.Content.Text) != target.Stamp) return false;
            if (!Active(target) || (int)writeRange.Start != target.Start || (int)writeRange.End != target.End) return false;
            return SelectionCurrent(target);
        }

        // Check the original coordinates without relying on selection, which
        // can fail immediately after a successful InsertXML. A style-only edit
        // leaves both main-story text and length unchanged.
        private bool OriginalIntact(Target target)
        {
            try
            {
                if (!Active(target) || (bool)app.UndoRecord.IsRecordingCustomRecord) return false;
                dynamic doc = target.Document;
                if ((int)doc.Content.End != target.Length || Digest((string)doc.Content.Text) != target.Stamp) return false;
                dynamic range = doc.Range(target.Start, target.End);
                if (!SafeRange((object)range) || Appearance((object)range) != target.Appearance) return false;
                int count = (int)range.OMaths.Count;
                if (target.Kind == "caret") return count == 0;
                if (target.Kind == "text")
                    return count == 0 && (string)range.Text == target.Value &&
                        Digest(EquationXml.SelectionFormatting(ReadXml((object)range))) == target.Formatting && Active(target);
                if (count != 1) return false;
                dynamic math = range.OMaths[1].Range;
                return (int)math.Start == target.Start && (int)math.End == target.End &&
                    EquationXml.Extract(ReadXml((object)math)) == target.Value && Active(target);
            }
            catch (Exception) { return false; }
        }

        public Target Insert(Target target, string package)
        {
            bool normalized;
            return Insert(target, package, null, out normalized);
        }

        // A paste may replace a whole equation without changing selection,
        // length or Saved. A weak counter is shared by views of that document.
        private sealed class PasteCounter { internal long Value; }
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<object, PasteCounter> pastes =
            new System.Runtime.CompilerServices.ConditionalWeakTable<object, PasteCounter>();

        internal static long PasteVersion(object document)
        {
            PasteCounter counter;
            return pastes.TryGetValue(document, out counter) ? counter.Value : 0;
        }

        public bool InsertDocs(Target target, string package, Func<bool> current)
        {
            var counter = pastes.GetValue(target.Document, _ => new PasteCounter());
            try
            {
                bool normalized;
                Insert(target, package, current, out normalized);
                return normalized;
            }
            finally
            {
                // Invalidate even after an uncertain write, never repeat it.
                counter.Value++;
            }
        }

        private Target Insert(Target target, string package, Func<bool> current, out bool normalized)
        {
            normalized = false;
            string requested = EquationXml.Extract(package);
            string expected = EquationXml.ContentKey(requested);
            var group = new WordRecord((object)app.UndoRecord, UndoName);
            // Снимки структуры нужны только перед заменой существующего
            // уравнения. Чтение выделения, копирование и вставка в пустую
            // точку не обходят коллекции функций.
            string structure = null;
            Action<object, int, int> compare = delegate(object equation, int start, int end)
            {
                structure = EquationStructure.Read(equation, start, end);
            };
            if (!target.Matches(Capture(current != null, true, target, compare)) || current != null && !current())
                throw new UserError(Bridge.Changed);
            dynamic doc = target.Document;
            dynamic range = doc.Range(target.Start, target.End);
            try
            {
                int end = 0;
                string stamp = null;
                group.Execute(delegate {
                    // Recheck the native structure if reading the record name
                    // dispatched an edit with identical visible text. As with all
                    // COM checks these snapshots are not an atomic Word write.
                    // Neither validation callback may access WordOpenXML.
                    group.BeforeWrite(() => (current == null || current()) &&
                        ReadyToInsert(target, (object)range, structure) && (current == null || current()),
                        delegate {
                            if (target.Kind == "equation")
                            {
                                if (current != null && !current() || !ReadyToInsert(target, (object)range, structure))
                                    return false;
                                group.RequireOwned();
                            }
                            return (current == null || current()) && SelectionCurrent(target) &&
                                Digest((string)doc.Content.Text) == target.Stamp &&
                                Appearance((object)range) == target.Appearance && Active(target) &&
                                (current == null || current());
                        });
                    range.InsertXML(package);
                    group.RequireOwned();
                    if (!Active(target)) throw new UserError(WordRecord.Unknown);
                    // The insertion range collapses. Resolve the new span from
                    // the main story and verify it before moving the selection.
                    end = target.End + (int)doc.Content.End - target.Length;
                    if (end <= target.Start) throw new InvalidOperationException();
                    dynamic inserted = doc.Range(target.Start, end);
                    if ((int)inserted.OMaths.Count != 1) throw new InvalidOperationException();
                    dynamic equation = inserted.OMaths[1].Range;
                    if ((int)equation.Start != target.Start || (int)equation.End != end || !Active(target))
                        throw new InvalidOperationException();
                    group.RequireOwned();
                    if (current != null && !current()) throw new UserError(WordRecord.Unknown);
                    equation.Select();
                    stamp = Digest((string)doc.Content.Text);
                });

                if (!Active(target) || current != null && !current()) throw new UserError(WordRecord.Unknown);
                Target result = Capture(current != null, true, target);
                if (result.Kind != "equation" || result.Start != target.Start || result.End != end ||
                    result.Stamp != stamp || !Object.ReferenceEquals(target.Document, result.Document) ||
                    !Object.ReferenceEquals(target.Window, result.Window))
                    throw new InvalidOperationException();
                string actual = EquationXml.ContentKey(result.Value);
                if (actual != expected)
                {
                    if (!expected.Contains("∗") || EquationXml.ContentKey(requested, true) != actual)
                        throw new InvalidOperationException();
                    normalized = true;
                }
                return result;
            }
            catch (Exception cause)
            {
                if (!group.Attempted) throw;
                throw new UserError(group.Ended && OriginalIntact(target) ? WordRecord.Unchanged : WordRecord.Unknown, cause);
            }
        }
    }

    internal sealed class Bridge
    {
        internal const string IdPrefix = "formulaweave.word.";
        internal const string Changed = "Документ или выделение изменилось. Заново получите выделение из Word.";
        private const string Invalid = "Некорректная команда редактора.";
        private readonly IWordSession session;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { RecursionLimit = 4, MaxJsonLength = 2 * 1024 * 1024 };
        private Target current;
        internal Target Latest { get { return current; } }
        // Opaque local identities let the panel recognize a return to the
        // same equation. A fresh single-use token is still required to write.
        private readonly bool trackEquations;
        private readonly Dictionary<Tuple<int, int, string, string, string>, string> addresses =
            new Dictionary<Tuple<int, int, string, string, string>, string>();
        internal string EquationId(Target target)
        {
            var key = Tuple.Create(target.Start, target.End, target.Stamp, target.Appearance, WordSession.Digest(target.Value));
            string id;
            if (addresses.TryGetValue(key, out id)) return id;
            if (addresses.Count >= 128) addresses.Clear();
            id = Guid.NewGuid().ToString("N");
            addresses.Add(key, id);
            return id;
        }

        private long lastRequest;
        private bool addressIssued;
        private string documentId = Guid.NewGuid().ToString("N"), windowId = Guid.NewGuid().ToString("N");

        private readonly Action beforeInsert, rebind;
        private readonly Func<bool> active;

        internal Bridge(IWordSession session, Action beforeInsert = null, Action rebind = null, Func<bool> active = null, bool trackEquations = false)
        {
            this.session = session;
            this.trackEquations = trackEquations;
            this.beforeInsert = beforeInsert;
            this.rebind = rebind;
            this.active = active;
        }

        private void RequireActive()
        {
            if (active == null || active()) return;
            Reset();
            throw new UserError("Активируйте редактор и нажмите «Получить из Word» для текущего документа.");
        }

        internal void Reset() { current = null; }

        private static string Field(Dictionary<string, object> request, string name)
        {
            object value;
            if (!request.TryGetValue(name, out value) || !(value is string))
                throw new UserError(Invalid);
            return (string)value;
        }

        internal void ChangeAddress(string mark)
        {
            Reset();
            addresses.Clear();
            documentId = Guid.NewGuid().ToString("N") + "." + mark;
            windowId = Guid.NewGuid().ToString("N") + "." + mark;
        }

        private void ValidateEnvelope(Dictionary<string, object> request, string id, string action)
        {
            object version;
            long sequence;
            if (!request.TryGetValue("version", out version) || !Object.Equals(version, 1) ||
                !id.StartsWith(IdPrefix, StringComparison.Ordinal) ||
                !Int64.TryParse(id.Substring(IdPrefix.Length), System.Globalization.NumberStyles.None,
                    System.Globalization.CultureInfo.InvariantCulture, out sequence) ||
                sequence <= lastRequest || sequence > 9007199254740991L ||
                id != IdPrefix + sequence.ToString(System.Globalization.CultureInfo.InvariantCulture))
                throw new UserError(Invalid);
            lastRequest = sequence;
            request.Remove("version");
            if (action == "selection" && !request.ContainsKey("windowId") && !request.ContainsKey("documentId"))
            {
                if (addressIssued && !request.ContainsKey("refresh")) throw new UserError(Changed);
                return;
            }
            if (Field(request, "windowId") != windowId || Field(request, "documentId") != documentId)
                throw new UserError(Changed);
            request.Remove("windowId");
            request.Remove("documentId");
            if (action == "selection" && request.ContainsKey("refresh")) throw new UserError(Invalid);
        }

        private Dictionary<string, object> Success(Target target)
        {
            RequireActive();
            if (!target.Writable && target.Kind != "unsupported") throw new UserError(Invalid);
            var response = new Dictionary<string, object> {
                {"ok", true}, {"token", target.Token}, {"kind", target.Kind}
            };
            if (target.Kind == "text") response.Add("text", target.Value);
            if (target.Kind == "equation")
            {
                response.Add("omml", target.Value);
                if (trackEquations) response.Add("equationId", EquationId(target));
            }
            if (target.Kind == "unsupported" && target.Value != null) response.Add("reason", target.Value);
            current = target;
            addressIssued = true;
            return response;
        }

        private Dictionary<string, object> Execute(Dictionary<string, object> request, string action)
        {
            if (action == "selection")
            {
                current = null;
                object explicitRequest;
                bool refresh = request.TryGetValue("refresh", out explicitRequest);
                if (request.Count != (refresh ? 3 : 2) || refresh && !Object.Equals(explicitRequest, true))
                    throw new UserError(Invalid);
                if (refresh && rebind != null) rebind();
                RequireActive();
                return Success(session.Capture());
            }
            RequireActive();
            if (action == "previous" || action == "next" || action == "return")
            {
                var navigator = session as IWordNavigation;
                if (!trackEquations || navigator == null || request.Count != 3) throw new UserError(Invalid);
                Target origin = current;
                if (origin == null || origin.Token != Field(request, "token") || !origin.Writable ||
                    (action != "return" && origin.Kind != "equation")) throw new UserError(Changed);
                current = null;
                if (beforeInsert != null) beforeInsert();
                RequireActive();
                bool boundary;
                var result = Success(navigator.Navigate(origin, action, out boundary));
                if (boundary) result.Add("boundary", true);
                return result;
            }
            object flag;
            bool hasFlag = request.TryGetValue("replaceText", out flag);
            if (request.Count != (hasFlag ? 5 : 4) || (hasFlag && !(flag is bool))) throw new UserError(Invalid);
            Target target = current;
            if (target == null || target.Token != Field(request, "token")) throw new UserError(Changed);
            if (!target.Writable)
                throw new UserError("Выберите одно уравнение, короткий текст или точку вставки в основном тексте.");
            if ((action == "insert") != (target.Kind == "caret") || hasFlag && target.Kind != "text")
                throw new UserError(Invalid);
            if (target.Kind == "text" && !(hasFlag && (bool)flag))
                throw new UserError("Подтвердите замену выделенного текста формулой.");
            string package = EquationXml.Package(Field(request, "omml"));
            current = null; // consume before COM can re-enter the message pump
            RequireActive();
            if (beforeInsert != null) beforeInsert();
            // Preserve WordSession's own failure classification. Once Insert
            // returns, losing the final confirmation cannot rule out a write.
            Target inserted = session.Insert(target, package);
            try { return Success(inserted); }
            catch (Exception error) { throw new UserError(WordRecord.Unknown, error); }
        }

        internal string Dispatch(string message)
        {
            string id = "", action = "", previous = null;
            Dictionary<string, object> response;
            try
            {
                var request = json.DeserializeObject(message) as Dictionary<string, object>;
                if (request == null) throw new UserError(Invalid);
                string key = Field(request, "id");
                if (key.Length == 0 || key.Length > 128 || key.Any(Char.IsControl)) throw new UserError(Invalid);
                id = key;
                string verb = Field(request, "action");
                if (verb != "selection" && verb != "insert" && verb != "replace" &&
                    verb != "previous" && verb != "next" && verb != "return")
                    throw new UserError("Команда не поддерживается надстройкой Word.");
                action = verb;
                ValidateEnvelope(request, id, action);
                if (action != "selection" && current != null && Field(request, "token") == current.Token)
                    previous = current.Token;
                response = Execute(request, action);
            }
            catch (Exception error)
            {
                // COM and parser diagnostics can contain paths or document text.
                Reset();
                response = new Dictionary<string, object> {
                    {"ok", false}, {"error", error is UserError ? error.Message :
                        "Не удалось выполнить команду. Проверьте выделение в Word."}
                };
            }
            response.Add("id", id);
            response.Add("version", 1);
            response.Add("action", action);
            response.Add("windowId", windowId);
            response.Add("documentId", documentId);
            if (previous != null) response.Add("previousToken", previous);
            return json.Serialize(response);
        }
    }
}
