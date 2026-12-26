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
        internal readonly string Token = Guid.NewGuid().ToString("N");

        internal Target(object document, object window, int selectionStart, int selectionEnd,
            int start, int end, int length, string kind, string value, string stamp, string appearance, bool saved,
            int selectionType = 0, string formatting = null)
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
            Saved = saved;
        }

        internal static Target Unsupported(string reason = null)
        {
            return new Target(null, null, 0, 0, 0, 0, 0, "unsupported", reason, null, null, false);
        }

        internal bool Matches(Target other)
        {
            return other != null && Kind != "unsupported" && Kind == other.Kind &&
                Object.ReferenceEquals(Document, other.Document) && Object.ReferenceEquals(Window, other.Window) &&
                SelectionStart == other.SelectionStart && SelectionEnd == other.SelectionEnd &&
                Start == other.Start && End == other.End && Length == other.Length &&
                SelectionType == other.SelectionType && Stamp == other.Stamp && Appearance == other.Appearance &&
                Formatting == other.Formatting && Saved == other.Saved && Value == other.Value;
        }
    }

    internal interface IDocsSession
    {
        Target CaptureDocs(bool paste, Target expected);
        bool InsertDocs(Target target, string package, Func<bool> current);
    }

    internal interface IWordSession
    {
        Target Capture();
        Target Insert(Target target, string package);
    }

    internal sealed class WordSession : IWordSession, IDocsSession
    {
        private const string UndoName = "FormulaWeave";
        private readonly dynamic app;
        private readonly Func<bool> editorActive;

        internal WordSession(object application, Func<bool> editorActive = null)
        {
            app = application;
            this.editorActive = editorActive;
        }

        private static string Digest(string text)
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

        public Target CaptureDocs(bool paste, Target expected)
        {
            if ((bool)app.UndoRecord.IsRecordingCustomRecord) return Target.Unsupported();
            return Capture(true, paste, expected);
        }

        private Target Capture(bool docs, bool paste, Target expected, Action<object, int, int> readStructure = null)
        {
            if (editorActive != null && !editorActive()) throw new UserError(Bridge.Changed);
            if ((int)app.Documents.Count == 0) return Target.Unsupported("Откройте редактируемый документ в Word.");
            dynamic doc = app.ActiveDocument;
            dynamic window = app.ActiveWindow;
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
                value = EquationXml.Extract((string)range.WordOpenXML);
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
            // Never retain or transmit the main story. Keep its digest separate
            // from Saved so a dirty flag alone cannot trigger an unrelated Undo.
            var snapshot = new Target(doc, window, start, end, from, to, length, kind, value, Digest((string)doc.Content.Text),
                Appearance((object)range), (bool)doc.Saved, type,
                kind == "text" ? Digest(EquationXml.SelectionFormatting((string)range.WordOpenXML)) : null);
            // Сериализация WordOpenXML может допустить повторный вход в Word.
            // Старый Range остаётся живым и сам по себе не подтверждает выбор.
            if (!SelectionCurrent(snapshot)) throw new UserError(Bridge.Changed);
            return snapshot;
        }

        private bool Active(Target target)
        {
            return (editorActive == null || editorActive()) && (int)app.Documents.Count != 0 &&
                Object.ReferenceEquals((object)app.ActiveDocument, target.Document) &&
                Object.ReferenceEquals((object)app.ActiveWindow, target.Window);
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

        private static bool OwnRecord(dynamic record)
        {
            return (bool)record.IsRecordingCustomRecord && (int)record.CustomRecordLevel == 1 &&
                (string)record.CustomRecordName == UndoName;
        }

        // Между StartCustomRecord и InsertXML Word может обработать другое
        // событие. Не читаем здесь WordOpenXML, поскольку его получение
        // в Word способно закрыть только что открытую запись.
        private bool ReadyToInsert(Target target, object destination, object record, string expectedStructure)
        {
            if (!Active(target)) return false;
            dynamic doc = target.Document, window = target.Window, writeRange = destination;
            dynamic selection = window.Selection;
            if ((int)selection.Type != target.SelectionType || (int)selection.StoryType != 1 ||
                (bool)doc.ReadOnly || (int)doc.ProtectionType != -1 || (bool)doc.TrackRevisions ||
                (bool)doc.Saved != target.Saved || (int)doc.Content.End != target.Length) return false;
            dynamic current = selection.Range;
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
            return SelectionCurrent(target) && OwnRecord(record);
        }

        // Check the original coordinates without relying on selection, which
        // can fail immediately after a successful InsertXML. A style-only edit
        // leaves both main-story text and length unchanged.
        private static bool OriginalIntact(Target target)
        {
            dynamic doc = target.Document;
            if ((int)doc.Content.End != target.Length || Digest((string)doc.Content.Text) != target.Stamp) return false;
            dynamic range = doc.Range(target.Start, target.End);
            int count = (int)range.OMaths.Count;
            if (target.Kind != "equation") return count == 0;
            if (count != 1) return false;
            dynamic math = range.OMaths[1].Range;
            return (int)math.Start == target.Start && (int)math.End == target.End &&
                EquationXml.Extract((string)math.WordOpenXML) == target.Value;
        }

        private UserError AfterFailure(Target target, object record, Exception cause)
        {
            const string unknown = "Не удалось подтвердить вставку или восстановление исходного содержимого. Проверьте документ в Word.";
            try
            {
                if (!Active(target) || (bool)((dynamic)record).IsRecordingCustomRecord)
                    return new UserError(unknown, cause);
                // No change means no record of our own. Do not consume the
                // user's preceding Undo, even if Word changed its Saved flag.
                if (OriginalIntact(target))
                    return new UserError("Word не подтвердил вставку. Исходное содержимое осталось на месте.", cause);
                if (!(bool)((dynamic)target.Document).Undo(1) || !OriginalIntact(target))
                    return new UserError(unknown, cause);
                return new UserError("Word не подтвердил вставку. Изменение отменено, исходное содержимое восстановлено.", cause);
            }
            catch (Exception error) { return new UserError(unknown, error); }
        }

        public Target Insert(Target target, string package)
        {
            bool normalized;
            return Insert(target, package, null, out normalized);
        }

        public bool InsertDocs(Target target, string package, Func<bool> current)
        {
            bool normalized;
            Insert(target, package, current, out normalized);
            return normalized;
        }

        private Target Insert(Target target, string package, Func<bool> current, out bool normalized)
        {
            normalized = false;
            string requested = EquationXml.Extract(package);
            string expected = EquationXml.ContentKey(requested);
            dynamic undo = app.UndoRecord;
            if ((bool)undo.IsRecordingCustomRecord)
                throw new UserError("Word уже записывает другое действие. Повторите вставку позже.");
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
            bool attempted = false;
            undo.StartCustomRecord(UndoName);
            try
            {
                Target result;
                try
                {
                    if (!ReadyToInsert(target, (object)range, (object)undo, structure) || current != null && !current())
                        throw new UserError(Bridge.Changed);
                    attempted = true;
                    range.InsertXML(package);
                    // InsertXML collapses its range. Recompute the inserted span,
                    // without selecting a neighbouring formula in the paragraph.
                    int end = target.End + (int)doc.Content.End - target.Length;
                    if (end <= target.Start) throw new InvalidOperationException();
                    dynamic inserted = doc.Range(target.Start, end);
                    if ((int)inserted.OMaths.Count != 1) throw new InvalidOperationException();
                    inserted.OMaths[1].Range.Select();
                    result = Capture(current != null, true, target);
                    if (result.Kind != "equation" || result.Start != target.Start || result.End != end ||
                        !Object.ReferenceEquals(target.Document, result.Document) ||
                        !Object.ReferenceEquals(target.Window, result.Window))
                        throw new InvalidOperationException();
                    string actual = EquationXml.ContentKey(result.Value);
                    if (actual != expected)
                    {
                        if (!expected.Contains("∗") || EquationXml.ContentKey(requested, true) != actual)
                            throw new InvalidOperationException();
                        normalized = true;
                    }
                }
                finally
                {
                    if (OwnRecord((object)undo)) undo.EndCustomRecord();
                }
                return result;
            }
            catch (Exception cause)
            {
                if (!attempted) throw;
                throw AfterFailure(target, (object)undo, cause);
            }
        }
    }

    internal sealed class Bridge
    {
        internal const string Changed = "Документ или выделение изменилось. Заново получите выделение из Word.";
        private const string Invalid = "Некорректная команда редактора.";
        private readonly IWordSession session;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { RecursionLimit = 4, MaxJsonLength = 2 * 1024 * 1024 };
        private Target current;

        private readonly Action beforeInsert, rebind;
        private readonly Func<bool> active;

        internal Bridge(IWordSession session, Action beforeInsert = null, Action rebind = null, Func<bool> active = null)
        {
            this.session = session;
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

        private string Success(string id, Target target)
        {
            RequireActive();
            var response = new Dictionary<string, object> {
                {"id", id}, {"ok", true}, {"token", target.Token}, {"kind", target.Kind}
            };
            if (target.Kind == "text") response.Add("text", target.Value);
            if (target.Kind == "equation") response.Add("omml", target.Value);
            if (target.Kind == "unsupported" && target.Value != null) response.Add("reason", target.Value);
            current = target;
            return json.Serialize(response);
        }

        internal string Dispatch(string message)
        {
            string id = "";
            try
            {
                var request = json.DeserializeObject(message) as Dictionary<string, object>;
                if (request == null) throw new UserError(Invalid);
                string key = Field(request, "id");
                if (key.Length == 0 || key.Length > 128 || key.Any(Char.IsControl)) throw new UserError(Invalid);
                id = key;
                string action = Field(request, "action");
                if (action == "selection")
                {
                    current = null;
                    object explicitRequest;
                    bool refresh = request.TryGetValue("refresh", out explicitRequest);
                    if (request.Count != (refresh ? 3 : 2) || refresh && !Object.Equals(explicitRequest, true))
                        throw new UserError(Invalid);
                    if (refresh && rebind != null) rebind();
                    RequireActive();
                    return Success(id, session.Capture());
                }
                if (action != "insert") throw new UserError("Команда не поддерживается надстройкой Word.");
                RequireActive();
                object flag;
                bool hasFlag = request.TryGetValue("replaceText", out flag);
                if (request.Count != (hasFlag ? 5 : 4) || (hasFlag && !(flag is bool))) throw new UserError(Invalid);
                Target target = current;
                if (target == null || target.Token != Field(request, "token")) throw new UserError(Changed);
                if (target.Kind == "unsupported")
                    throw new UserError("Выберите одно уравнение, короткий текст или точку вставки в основном тексте.");
                if (target.Kind == "text" && !(hasFlag && (bool)flag))
                    throw new UserError("Подтвердите замену выделенного текста формулой.");
                string package = EquationXml.Package(Field(request, "omml"));
                current = null; // consume before COM can re-enter the message pump
                RequireActive();
                if (beforeInsert != null) beforeInsert();
                return Success(id, session.Insert(target, package));
            }
            catch (UserError e) { return json.Serialize(new { id = id, ok = false, error = e.Message }); }
            catch (Exception)
            {
                // COM and parser diagnostics can contain paths or document text.
                current = null;
                return json.Serialize(new { id = id, ok = false, error = "Не удалось выполнить команду. Проверьте выделение в Word." });
            }
        }
    }
}
