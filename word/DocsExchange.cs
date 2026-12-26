using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Web.Script.Serialization;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    internal interface IDocsSession
    {
        Target CaptureDocs(bool paste, Target expected);
        void InsertDocs(Target target, string package, Func<bool> current);
    }

    // На STA Word жива только последняя команда. Она привязана к окну,
    // снимку выделения и версии буфера. У клиента нет команды начать операцию.
    internal sealed class DocsExchange
    {
        internal const string Loading = "Подключение к редактору…";
        internal const string Connected = "Готов к Ctrl+C и Ctrl+V";
        internal const string NotCopied = "Не скопировано. В буфере прежние данные.";
        internal const string NotPasted = "Формула не вставлена.";
        private const string Stale = "Документ, выделение или буфер изменились. Повторите команду с нужным выделением.";
        private const string Risk = "При обычной вставке Word может потерять структуру формулы. " +
            "Скачайте копию DOCX из Google Документов и откройте её в редакторе. Для обычной вставки отключите «Обмен с Docs».";
        private static readonly HashSet<string> LatexCommands = new HashSet<string> {
            "frac", "sqrt", "alpha", "beta", "gamma", "theta", "leq", "sum", "int", "sin", "log"
        };

        private sealed class Command
        {
            internal readonly string Id = Guid.NewGuid().ToString("N");
            internal readonly Stopwatch Age = Stopwatch.StartNew();
            internal Target Target;
            internal bool Paste;
            internal uint Sequence;
            internal int Generation;
        }

        private readonly IDocsSession session;
        private readonly IDocsClipboard clipboard;
        private readonly Action<string> post;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { RecursionLimit = 6, MaxJsonLength = 2 * 1024 * 1024 };
        private string hello;
        private Command pending;
        private bool stopped;
        private bool busy;
        private int generation;

        internal bool Ready { get; private set; }
        internal string Status { get; private set; }
        internal string Advice { get; private set; }
        internal bool Waiting { get { return !stopped && (!Ready || pending != null); } }

        internal DocsExchange(IDocsSession session, IDocsClipboard clipboard, Action<string> post)
        {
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
            Stop();
        }

        private static bool Whole(Target target)
        {
            return target.Kind == "equation" && target.SelectionStart == target.Start &&
                target.SelectionEnd == target.End && target.Start < target.End;
        }

        internal bool Begin(bool paste)
        {
            if (!Ready) return false;
            int order = ++generation;
            pending = null; // и обычная команда отменяет прошлый незавершённый запрос
            if (busy) return false;
            busy = true;
            Status = Connected;
            Advice = null;
            try
            {
                uint sequence = paste ? 0 : clipboard.Sequence;
                DocsSlice slice = null;
                bool structured = false;
                if (paste)
                {
                    string value;
                    if (!clipboard.Read(out value, out sequence)) return false;
                    try { slice = DocsSlice.Read(value, out structured); }
                    catch (Exception) { if (!structured) return false; }
                    if (slice == null && !structured) return false;
                }
                var target = session.CaptureDocs(paste, null);
                if (!Whole(target) && !(paste && target.Kind == "caret")) return false;
                if (!paste && (String.IsNullOrEmpty(target.Value) || target.Value.Length > 131072)) return false;
                if (!Ready || generation != order || sequence == 0 || clipboard.Sequence != sequence) return false;
                if (paste && slice == null)
                {
                    Reject(true, Risk);
                    return true;
                }
                var command = new Command { Target = target, Paste = paste, Sequence = sequence, Generation = order };
                var id = command.Id;
                var token = target.Token;
                string message = paste ?
                    json.Serialize(new { id, token, kind = "paste", spacers = slice.Spacers, commands = slice.Commands }) :
                    json.Serialize(new { id, token, kind = "copy", omml = target.Value });
                pending = command;
                post(message);
                Status = paste ? "Проверка формулы из Docs…" : "Подготовка для Docs…";
                return true;
            }
            catch (Exception)
            {
                pending = null;
                Status = Connected;
                return false;
            }
            finally { busy = false; }
        }

        private bool Current(Command command)
        {
            return Ready && generation == command.Generation && command.Age.ElapsedMilliseconds < 8000 &&
                command.Sequence == clipboard.Sequence;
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
                if (pending == null || fields != 4 || id != pending.Id ||
                    Text(response, "token") != pending.Target.Token) return;
                command = pending;
                pending = null; // исключает повтор и вложенную обработку ответа в COM
                string value = Text(response, "value");
                if (!Current(command)) { Reject(command.Paste, Stale, false); return; }
                if (kind == "decline")
                {
                    string risk = value == "matrix" ? "Матрица в Google Документах может остаться обычным текстом." :
                        value == "style" ? "Google Документы могут потерять жирное начертание или цвет." :
                        "Не удалось подтвердить точность переноса.";
                    Reject(command.Paste, command.Paste ? Risk : risk + " Откройте редактор и проверьте формулу перед копированием.");
                    return;
                }
                if (command.Paste && kind == "paste")
                {
                    string package = EquationXml.Package(value);
                    session.InsertDocs(command.Target, package, () => Current(command));
                    Status = "Формула из Docs вставлена";
                }
                else if (!command.Paste && kind == "copy" && SafeLatex(value))
                {
                    var current = session.CaptureDocs(false, command.Target);
                    if (!command.Target.Matches(current) || !Current(command))
                    {
                        Reject(false, Stale, clipboard.Sequence == command.Sequence);
                        return;
                    }
                    if (clipboard.Write(command.Sequence, value, () => Current(command)))
                        Status = "Скопировано для Google Docs";
                    else Reject(false, "Windows не подтвердила запись. Повторите копирование.", false);
                }
                else Reject(command.Paste, command.Paste ? Risk : "Проверьте формулу в редакторе.");
            }
            catch (Exception error)
            {
                // Не выводим текст сообщений парсера или COM.
                if (command != null)
                {
                    if (error is UserError && error.Message == Bridge.Changed) Reject(command.Paste, Stale);
                    else if (command.Paste)
                    {
                        Status = "Вставка не подтверждена.";
                        Advice = "Проверьте документ в Word перед повторной попыткой.";
                    }
                    else Reject(false, "Проверьте выделение и повторите копирование.", false);
                }
            }
            finally { busy = false; }
        }

        internal static bool SafeLatex(string value)
        {
            if (String.IsNullOrEmpty(value) || value.Length < 5 || value.Length > 131072 ||
                !value.StartsWith("\\(", StringComparison.Ordinal) || !value.EndsWith("\\)", StringComparison.Ordinal)) return false;
            int braces = 0;
            bool content = false;
            for (int i = 2; i < value.Length - 2; i++)
            {
                char c = value[i];
                if (c == '\\')
                {
                    int start = i + 1;
                    while (i + 1 < value.Length - 2 && value[i + 1] >= 'a' && value[i + 1] <= 'z') i++;
                    if (!LatexCommands.Contains(value.Substring(start, i - start + 1))) return false;
                    content = true;
                }
                else if (c == '{') braces++;
                else if (c == '}') { if (--braces < 0) return false; }
                else if (Char.IsLetterOrDigit(value, i))
                {
                    if (Char.IsSurrogatePair(value, i)) i++;
                    content = true;
                }
                else if (" +-−=*/(),[]._^:<>|".IndexOf(c) < 0) return false;
            }
            return content && braces == 0;
        }
    }
}
