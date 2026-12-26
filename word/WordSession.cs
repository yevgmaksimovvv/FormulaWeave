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
        internal readonly int SelectionStart, SelectionEnd, Start, End, Length;
        internal readonly string Kind, Value, Stamp, Appearance;
        internal readonly bool Saved;
        internal readonly string Token = Guid.NewGuid().ToString("N");

        internal Target(object document, object window, int selectionStart, int selectionEnd,
            int start, int end, int length, string kind, string value, string stamp, string appearance, bool saved)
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
                Stamp == other.Stamp && Appearance == other.Appearance && Saved == other.Saved && Value == other.Value;
        }
    }

    internal interface IWordSession
    {
        Target Capture();
        Target Insert(Target target, string package);
    }

    internal sealed class WordSession : IWordSession
    {
        private readonly dynamic app;

        internal WordSession(object application) { app = application; }

        private static string Digest(string text)
        {
            using (var hash = SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(Encoding.Unicode.GetBytes(text ?? "")));
        }

        private static string Appearance(dynamic range, string kind)
        {
            if (kind == "equation") return null; // Captured OMML includes run properties.
            dynamic font = range.Font;
            string value = String.Join("\u001F", new object[] { font.Name, font.Size, font.Color, font.Bold,
                font.Italic, font.Underline, range.HighlightColorIndex });
            if (kind == "text") value += "\u001E" + EquationXml.SelectionFormatting((string)range.WordOpenXML);
            return Digest(value);
        }

        private static bool SafeRange(dynamic range)
        {
            // wdInFieldCode, wdInFieldResult, wdInContentControl
            return !(bool)range.Information[44] && !(bool)range.Information[45] && !(bool)range.Information[46] &&
                (int)range.Fields.Count == 0 && (int)range.ContentControls.Count == 0 &&
                (int)range.Revisions.Count == 0 && (int)range.InlineShapes.Count == 0 &&
                (int)range.Hyperlinks.Count == 0 && (int)range.Comments.Count == 0 &&
                (int)range.Bookmarks.Count == 0;
        }

        public Target Capture()
        {
            if ((int)app.Documents.Count == 0) return Target.Unsupported("Откройте редактируемый документ в Word.");
            dynamic doc = app.ActiveDocument;
            dynamic window = app.ActiveWindow;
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
            if (count == 1)
            {
                range = maths[1].Range;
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
            return new Target(doc, window, start, end, from, to, length, kind, value, Digest((string)doc.Content.Text),
                Appearance((object)range, kind), (bool)doc.Saved);
        }

        public Target Insert(Target target, string package)
        {
            dynamic undo = app.UndoRecord;
            if ((bool)undo.IsRecordingCustomRecord)
                throw new UserError("Word уже записывает другое действие. Повторите вставку позже.");
            if (!target.Matches(Capture())) throw new UserError(Bridge.Changed);
            dynamic doc = target.Document;
            dynamic range = doc.Range(target.Start, target.End);
            undo.StartCustomRecord("FormulaWeave");
            try
            {
                Target result;
                try
                {
                    range.InsertXML(package);
                    // InsertXML collapses its range. Recompute the inserted span,
                    // without selecting a neighbouring formula in the paragraph.
                    int end = target.End + (int)doc.Content.End - target.Length;
                    if (end <= target.Start) throw new InvalidOperationException();
                    dynamic inserted = doc.Range(target.Start, end);
                    if ((int)inserted.OMaths.Count != 1) throw new InvalidOperationException();
                    inserted.OMaths[1].Range.Select();
                    result = Capture();
                    if (result.Kind != "equation" || result.Start != target.Start || result.End != end ||
                        !Object.ReferenceEquals(target.Document, result.Document) ||
                        !Object.ReferenceEquals(target.Window, result.Window))
                        throw new InvalidOperationException();
                }
                finally { undo.EndCustomRecord(); }
                return result;
            }
            catch (Exception cause)
            {
                // A failed no-op has no record to undo. Never undo somebody else's
                // previous edit or act on a different document.
                if (Object.ReferenceEquals((object)app.ActiveDocument, target.Document) &&
                    !(bool)undo.IsRecordingCustomRecord &&
                    ((int)doc.Content.End != target.Length || Digest((string)doc.Content.Text) != target.Stamp))
                {
                    if (!(bool)doc.Undo(1))
                        throw new UserError("Word не смог отменить вставку. Проверьте документ.");
                }
                throw new UserError("Word не подтвердил вставку формулы. Проверьте выделение и повторите.", cause);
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

        internal Bridge(IWordSession session) { this.session = session; }

        private static string Field(Dictionary<string, object> request, string name)
        {
            object value;
            if (!request.TryGetValue(name, out value) || !(value is string))
                throw new UserError(Invalid);
            return (string)value;
        }

        private string Success(string id, Target target)
        {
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
                    if (request.Count != 2) throw new UserError(Invalid);
                    return Success(id, session.Capture());
                }
                if (action != "insert") throw new UserError("Команда не поддерживается надстройкой Word.");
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
