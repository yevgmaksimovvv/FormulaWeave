using System;
using System.Diagnostics;
using System.Linq;
using System.Web.Script.Serialization;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    // На STA Word жива только последняя команда. Она привязана к окну,
    // снимку выделения и версии буфера. У клиента нет команды начать операцию.
    internal sealed class DocsExchange
    {
        internal const string Loading = "Подключение к редактору…";
        internal const string Connected = "Готов к Ctrl+C и Ctrl+V";
        internal const string NotCopied = "Не скопировано. В буфере прежние данные.";
        internal const string NotPasted = "Формула не вставлена.";
        private const string Stale = "Документ, выделение или буфер изменились. Повторите команду с нужным выделением.";
        private const string NoLink = "Нет связи с редактором. Включите обмен заново и повторите вставку.";
        private const string Risk = "При обычной вставке Word может потерять структуру. " +
            "Вставьте исходник LaTeX в редактор или откройте оригинал DOCX в Word. Для обычной вставки выключите «Обмен формулами».";

        private const int CommandMs = 8000;
        private static readonly Stopwatch Clock = Stopwatch.StartNew();
        internal static long Milliseconds() { return Clock.ElapsedMilliseconds; }

        private sealed class Command
        {
            internal readonly string Id = Guid.NewGuid().ToString("N");
            internal Target Target;
            internal string Token;
            internal bool Paste, Formula;
            internal string Reconstruction;
            internal uint Sequence;
            internal int Generation;
        }

        private readonly IDocsSession session;
        private readonly IDocsClipboard clipboard;
        private readonly Action<string> post;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { RecursionLimit = 6, MaxJsonLength = 2 * 1024 * 1024 };
        private readonly Func<long> now;
        private readonly Func<bool> active;
        private string hello;
        private Command pending;
        private Command applying;
        // null — защиты нет. Ноль — замена не подтверждена, исходный номер неизвестен.
        private uint? guardedSequence;
        private Func<bool> focus;
        private bool stopped;
        private bool busy;
        private int generation;

        internal long CommandDeadline { get; private set; }
        internal bool Ready { get; private set; }
        internal string Status { get; private set; }
        internal string Advice { get; private set; }
        internal bool Waiting { get { return !stopped && (!Ready || pending != null); } }
        internal bool Focused { get { return focus == null || focus(); } }
        internal uint? ProtectedSequence { get { return guardedSequence; } }
        internal bool GuardingCopy { get { return guardedSequence.HasValue; } }
        internal int Generation { get { return generation; } }

        internal DocsExchange(IDocsSession session, IDocsClipboard clipboard, Action<string> post,
            Func<long> clock = null, Func<bool> active = null)
        {
            now = clock ?? Milliseconds;
            this.active = active ?? (() => true);
            this.session = session;
            this.clipboard = clipboard;
            this.post = post;
            Status = Loading;
        }

        internal void Hello()
        {
            if (Ready || stopped || hello != null) return;
            hello = Guid.NewGuid().ToString("N");
            post(json.Serialize(new { id = hello, kind = "hello" }));
        }

        internal void Stop()
        {
            stopped = true;
            Ready = false;
            pending = null;
            applying = null;
            guardedSequence = null;
            hello = null;
            generation++;
        }

        private void Reject(bool paste, string reason, bool original = true)
        {
            Status = paste ? NotPasted : original ? NotCopied : "Не скопировано. Проверьте буфер.";
            Advice = reason;
        }

        internal void Disconnect(string reason)
        {
            if (pending == null) { Status = reason; Advice = null; }
            else Reject(pending.Paste, reason);
            StopChannel();
        }

        private void StopChannel()
        {
            uint? previous = guardedSequence;
            Stop();
            // При техническом разрыве не даём немедленно вставить предыдущую
            // копию. Явное выключение режима через Stop снимает эту защиту.
            guardedSequence = previous;
        }

        private static bool Whole(Target target)
        {
            return target.Kind == "equation" && target.SelectionStart == target.Start &&
                target.SelectionEnd == target.End && target.Start < target.End;
        }

        internal bool RejectPrevious()
        {
            return GuardingCopy && (busy || PreviousClipboard());
        }

        private bool PreviousClipboard()
        {
            if (!GuardingCopy) return false;
            uint now;
            try { now = clipboard.Sequence; }
            catch (Exception) { now = 0; }
            // Первый доступный номер после нуля даёт точку отсчёта.
            // Само восстановление доступа не подтверждает смену данных.
            if (guardedSequence == 0) guardedSequence = now;
            if (now != 0 && now != guardedSequence)
            {
                guardedSequence = null;
                return false;
            }
            return true;
        }

        private bool Active(int order)
        {
            return Ready && active() && generation == order && now() < CommandDeadline &&
                (focus == null || focus());
        }

        private bool Current(int order, uint sequence)
        {
            return Active(order) && clipboard.Sequence == sequence && Active(order);
        }

        private bool StillSelected(Target target, bool paste, int order, uint sequence)
        {
            try
            {
                return Current(order, sequence) && target.Matches(session.CaptureDocs(paste, target)) &&
                    Current(order, sequence);
            }
            catch (Exception) { return false; }
        }

        private bool CancelStale(bool paste, int order)
        {
            if (order == generation) Reject(paste, Stale, false);
            return true;
        }

        internal void CancelCommand()
        {
            if (!Ready || !busy && pending == null) return;
            generation++;
            pending = null;
            Status = Connected;
            Advice = null;
        }

        internal bool Begin(bool paste, bool automatic = false, Func<bool> focused = null)
        {
            if (!active()) return false;
            // При повторном входе запись ещё может держать буфер открытым.
            // Не снимаем защиту по промежуточному номеру после очистки.
            if (busy && (Ready || GuardingCopy))
            {
                generation++;
                pending = null;
                if (!paste && !GuardingCopy) guardedSequence = 0;
                Reject(paste, "Word выполняет другую команду. Проверьте выделение.", false);
                return true;
            }
            long deadline = now() + CommandMs;
            // Сначала проверяем только номер буфера. Ранний Ctrl+V не должен
            // отменить незавершённое копирование или прочитать старый объект.
            // Повторный Ctrl+C разрешён, но сама команда ещё не означает,
            // что Word смог записать новые данные в буфер.
            if (PreviousClipboard() && paste)
            {
                bool copying = pending != null && !pending.Paste || applying != null && !applying.Paste;
                Reject(true, copying ?
                    "Копирование ещё идёт. Дождитесь сообщения «Скопировано для Google Docs» и повторите Ctrl+V." :
                    "Новая копия не подтверждена. Скопируйте нужную формулу заново или выключите «Обмен формулами».");
                return true;
            }
            if (!Ready)
            {
                if (stopped)
                {
                    Status = GuardingCopy ? "Нет связи. Включите обмен заново." : "Обмен выключен";
                    Advice = null;
                }
                return false;
            }
            focus = focused;
            int order = ++generation;
            pending = null; // и обычная команда отменяет прошлый незавершённый запрос
            CommandDeadline = deadline;
            busy = true;
            Status = Connected;
            Advice = null;
            bool sending = false;
            uint sequence = 0;
            Target target = null;
            // Word может отключить канал ещё в CaptureDocs, до отправки запроса.
            uint? previousGuard = guardedSequence;
            if (!paste) guardedSequence = 0;
            try
            {
                if (!Active(order)) return CancelStale(paste, order);
                sequence = clipboard.Sequence;
                if (!paste && GuardingCopy) guardedSequence = sequence;
                if (!paste && automatic)
                {
                    // Word сохраняет собственные форматы. Пока номер не изменился,
                    // быстрый Ctrl+V после неудачи не должен вставить старое.
                    bool whole;
                    try { whole = session.WholeSelection(); }
                    catch (Exception) { whole = true; }
                    if (!Current(order, sequence)) return CancelStale(false, order);
                    if (!whole) guardedSequence = previousGuard;
                    return false;
                }
                if (paste)
                {
                    bool browser = clipboard.HasBrowserData();
                    if (!Current(order, sequence)) return CancelStale(true, order);
                    if (!browser) return false;
                }
                // Получение отложенных данных может пропустить события Word.
                // Запоминаем цель до чтения и никогда не привязываемся к новой.
                target = session.CaptureDocs(paste, null);
                if (!Current(order, sequence)) return CancelStale(paste, order);
                if (!Whole(target) && !(paste && target.Kind == "caret") ||
                    !paste && (String.IsNullOrEmpty(target.Value) || target.Value.Length > 131072))
                {
                    guardedSequence = previousGuard;
                    return false;
                }
                if (sequence == 0) return CancelStale(paste, order);

                string formula = null;
                DocsSlice slice = null;
                if (paste)
                {
                    string value = null;
                    DocsReadResult read;
                    try { read = clipboard.Read(sequence, () => Active(order), out value); }
                    catch (Exception) { read = DocsReadResult.Pass; }
                    if (read == DocsReadResult.Stale) return CancelStale(true, order);
                    bool structured = false;
                    if (read == DocsReadResult.Payload)
                    {
                        try { slice = DocsSlice.Read(value, out structured); }
                        catch (Exception) { /* Сохраняем признак распознанной структуры. */ }
                    }
                    // Даже отказ чтения мог пропустить смену выделения. Только
                    // прежней цели разрешаем штатную вставку или запрос клиенту.
                    if (!StillSelected(target, true, order, sequence)) return CancelStale(true, order);
                    if (read == DocsReadResult.Refused || read == DocsReadResult.Formula &&
                        (String.IsNullOrEmpty(value) || value.Length > 1024 * 1024))
                    {
                        Reject(true, Risk);
                        return true;
                    }
                    if (read == DocsReadResult.Formula) formula = value;
                    else if (slice == null)
                    {
                        if (!structured) return false;
                        Reject(true, Risk);
                        return true;
                    }
                }
                var command = new Command { Target = target, Token = target.Token, Paste = paste,
                    Formula = formula != null, Sequence = sequence, Generation = order };
                if (slice != null) command.Reconstruction = slice.Reconstruction;
                var id = command.Id;
                var token = command.Token;
                string message = formula != null ?
                    json.Serialize(new { id, token, kind = "paste", formula }) : paste ?
                    json.Serialize(new { id, token, kind = "paste", spacers = slice.Spacers, commands = slice.Commands }) :
                    json.Serialize(new { id, token, kind = "copy", omml = target.Value });
                if (!Current(order, sequence)) return CancelStale(paste, order);
                pending = command;
                sending = true;
                post(message);
                if (order != generation) return true;
                Status = command.Formula ? "Проверка формулы из FormulaWeave…" : paste ? "Проверка формулы из Docs…" : "Подготовка. Не вставляйте до «Скопировано».";
                return true;
            }
            catch (Exception)
            {
                pending = null;
                if (order != generation) return true;
                if (!sending) return CancelStale(paste, order);
                bool nativeCopy = !paste && StillSelected(target, false, order, sequence);
                StopChannel();
                if (nativeCopy)
                {
                    Status = "Нет связи. Штатное копирование Word.";
                    return false;
                }
                Reject(paste, paste ? NoLink : Stale, false);
                return true;
            }
            finally { busy = false; }
        }

        private bool Current(Command command)
        {
            return Object.ReferenceEquals(applying, command) && command.Token == command.Target.Token &&
                Current(command.Generation, command.Sequence);
        }

        private static string Text(XElement element, string key)
        {
            return ClipJson.Field(element, key, "string").Value;
        }

        internal void Receive(string message)
        {
            if (stopped || busy || !Waiting) return;
            busy = true;
            Command command = null;
            try
            {
                var response = ClipJson.Parse(message, true);
                string id = Text(response, "id"), kind = Text(response, "kind");
                int fields = response.Elements().Count();
                if (!Ready)
                {
                    if (hello != null && id == hello && kind == "ready" && fields == 2)
                    {
                        hello = null;
                        Ready = true;
                        Status = Connected;
                    }
                    return;
                }
                if (pending == null || fields != 4 || id != pending.Id || Text(response, "token") != pending.Token) return;
                command = applying = pending;
                pending = null; // исключает повтор и вложенную обработку ответа в COM
                Advice = null;
                string value = Text(response, "value");
                if (!Current(command)) { Reject(command.Paste, Stale, false); return; }
                string scope = command.Paste ? null : EquationXml.DocsArgumentAdvice(command.Target.Value);
                if (kind == "decline")
                {
                    string risk = value == "matrix" ? "Матрица может потерять сетку при конвертации DOCX в Google Документы." :
                        value == "style" ? "Google Документы могут потерять жирное начертание или цвет." :
                        value == "binomial" ? "При экспорте из Google Документов биномиальный коэффициент может стать обычной дробью." :
                        "Проверьте границы аргументов и скобки в редакторе.";
                    Reject(command.Paste, command.Paste ? Risk : risk + (scope == null ? "" : " " + scope) +
                        " В редакторе выберите LaTeX для вставки текстом или передайте оригинал DOCX без преобразования.");
                    return;
                }
                if (command.Paste && kind == "paste")
                {
                    string package = EquationXml.Package(value);
                    scope = EquationXml.DocsArgumentAdvice(value);
                    bool normalized = session.InsertDocs(command.Target, package, () => Current(command));
                    // Итоговое чтение WordOpenXML может пропустить другую команду.
                    // Запись уже выполнена. При утрате подтверждения не повторяем её.
                    if (!Current(command)) throw new UserError(WordRecord.Unknown);
                    Status = command.Formula ? "Формула из FormulaWeave вставлена" : "Формула из Docs вставлена";
                    Advice = command.Reconstruction;
                    if (normalized) Advice = "Word сохранил математический знак ∗ как *. Сверьте запись при обратном переносе." +
                        (Advice == null ? "" : " " + Advice);
                    if (scope != null) Advice = "Формулу можно править. " + scope +
                        (Advice == null ? "" : " " + Advice);
                }
                else if (!command.Paste && kind == "copy")
                {
                    var copy = DocsCopy.Prepare(value);
                    if (copy == null) { Reject(false, "Проверьте формулу в редакторе."); return; }
                    // Вызовы Word выполняем до открытия буфера, после подготовки
                    // всех данных. Под блокировкой остаётся только быстрая проверка.
                    Action verifyTarget = delegate
                    {
                        if (!Current(command) || !command.Target.Matches(session.CaptureDocs(false, command.Target)))
                            throw new UserError(Bridge.Changed);
                    };
                    uint cleared;
                    var result = clipboard.Write(command.Sequence, copy, verifyTarget, () => Current(command), out cleared);
                    // Цель уведомления могла смениться, но очищенная версия
                    // остаётся защищённой вплоть до новой копии или явного Stop.
                    if (result == DocsWrite.Unconfirmed && GuardingCopy) guardedSequence = cleared;
                    if (!Ready || !active() || generation != command.Generation) return;
                    if (result == DocsWrite.Refused)
                        Reject(false, "Запись не началась. Проверьте выделение и повторите копирование.",
                            clipboard.Sequence == command.Sequence);
                    else if (result == DocsWrite.Written && !PreviousClipboard())
                    {
                        Status = "Скопировано для Google Docs";
                        if (scope != null) Advice = scope + " После вставки проверьте, что формула редактируется.";
                    }
                    else Reject(false, "Windows не подтвердила запись. Повторите копирование.", false);
                }
                else Reject(command.Paste, command.Paste ? Risk : "Проверьте формулу в редакторе.");
            }
            catch (Exception error)
            {
                // Поздний отказ не должен заменить сообщение следующей команды.
                // Не выводим текст сообщений парсера или COM.
                if (command != null && command.Generation == generation)
                {
                    if (error is UserError && error.Message == Bridge.Changed) Reject(command.Paste, Stale);
                    else if (command.Paste)
                    {
                        Status = "Вставка не подтверждена.";
                        Advice = error is UserError && error.Message == WordRecord.Unchanged ?
                            WordRecord.Unchanged : WordRecord.Unknown;
                    }
                    else Reject(false, "Проверьте выделение и повторите копирование.", false);
                }
            }
            finally { applying = null; busy = false; }
        }

    }
}
