using System;

namespace FormulaWeave.Word
{
    // Один экземпляр на подключение. Все переходы выполняются на STA.
    internal sealed class DocsStartup
    {
        private readonly Action<Action> post;
        private readonly Action prepare;
        private bool scheduled;
        private int generation;

        internal bool Enabled { get; private set; }
        internal bool Requested { get; private set; }

        internal DocsStartup(Action<Action> post, Action prepare)
        {
            this.post = post;
            this.prepare = prepare;
            Enabled = true;
        }

        internal void Queue()
        {
            if (!Enabled || scheduled) return;
            scheduled = true;
            int ticket = ++generation;
            try
            {
                post(delegate
                {
                    if (Enabled && ticket == generation) prepare();
                });
            }
            catch
            {
                if (ticket == generation) Disable();
                throw;
            }
        }

        internal void Disable()
        {
            generation++;
            scheduled = false;
            Requested = false;
            Enabled = false;
        }

        internal void Enable(bool docsCopy = true)
        {
            Enabled = true;
            Requested = docsCopy;
            Queue();
        }
    }

    internal interface IDocsConverter : IDisposable
    {
        void Start(Action loaded, Action<string> received, Action failed);
        void Post(string json);
    }

    // Один экземпляр на включение режима. Все входы, включая таймер и
    // отложенный запуск преобразователя, выполняются на STA Word.
    internal sealed class DocsService : IDisposable
    {
        internal const string Failed = "Нет связи. Включите обмен заново.";
        private const string Timeout = "Нет ответа. Включите обмен заново.";
        private const int StartupMs = 20000;
        private readonly IDocsConverter converter;
        private readonly Func<bool> active;
        private readonly Action<DocsService> changed;
        private readonly Func<int, Action, IDisposable> schedule;
        private readonly Func<long> now;
        private readonly long startupDeadline;
        private IDisposable timer;
        private bool started, closed, disposed;

        private readonly DocsExchange session;

        internal bool Ready { get { return session.Ready; } }
        internal bool Waiting { get { return session.Waiting; } }
        internal bool RejectPrevious() { return session.RejectPrevious(); }
        internal uint? ProtectedSequence { get { return session.ProtectedSequence; } }
        internal bool Focused { get { return session.Focused; } }
        internal string Status { get { return session.Status; } }
        internal string Advice { get { return session.Advice; } }
        internal int Generation { get { return session.Generation; } }
        internal bool Enabled { get { return !disposed && (!closed || session.GuardingCopy); } }

        internal DocsService(IDocsSession word, IDocsClipboard clipboard, IDocsConverter converter,
            Func<bool> active, Action<DocsService> changed, Func<int, Action, IDisposable> schedule,
            Func<long> clock = null)
        {
            this.converter = converter;
            this.active = active;
            this.changed = changed;
            this.schedule = schedule;
            now = clock ?? DocsExchange.Milliseconds;
            startupDeadline = now() + StartupMs;
            session = new DocsExchange(word, clipboard, converter.Post, now, active);
        }

        internal void Start()
        {
            if (started || !Live()) return;
            started = true;
            try
            {
                Arm();
                if (!closed) converter.Start(Loaded, Receive, Fail);
            }
            catch (Exception) { Fail(); }
        }

        private long Remaining
        {
            get { return (session.Ready ? session.CommandDeadline : startupDeadline) - now(); }
        }

        private bool Live()
        {
            if (closed || !active()) return false;
            // Word может задержать Tick, пока занят обработкой COM.
            if (!session.Waiting || Remaining > 0) return true;
            Disconnect(Timeout);
            return false;
        }

        private void Loaded()
        {
            if (!Live()) return;
            try { session.Hello(); }
            catch (Exception) { Fail(); }
        }

        private void Receive(string message)
        {
            if (!Live() || !session.Waiting) return;
            int generation = session.Generation;
            session.Receive(message);
            if (closed || !active() || session.Waiting || session.Generation != generation) return;
            Disarm();
            changed(this);
        }

        internal void CancelCommand()
        {
            if (disposed || !session.Ready) return;
            session.CancelCommand();
            Disarm();
        }

        // true означает, что Word должен отменить штатную команду. Никогда
        // не сохраняем команду на время подключения и не воспроизводим её.
        internal bool Begin(bool paste, bool automatic = false, Func<bool> focused = null)
        {
            if (disposed || !active()) return false;
            bool available = Live() && session.Ready;
            if (!available && !session.GuardingCopy) return false;
            int previous = session.Generation;
            bool handled = session.Begin(paste, automatic, focused);
            if (disposed || !active()) return handled;
            if (!session.Ready) CloseChannel();
            else if (session.Generation != previous)
            {
                Disarm();
                if (session.Waiting)
                {
                    try { Arm(); }
                    catch (Exception) { Fail(); }
                }
            }
            return handled;
        }

        private void Arm()
        {
            long left = Remaining;
            if (left <= 0) { Disconnect(Timeout); return; }
            int generation = session.Generation;
            timer = schedule((int)left, delegate
            {
                if (closed || !session.Waiting || generation != session.Generation) return;
                Disarm();
                if (Live()) Arm(); // ранний Tick не сокращает срок действия
            });
        }

        private void Disarm()
        {
            if (timer != null) timer.Dispose();
            timer = null;
        }

        private void Fail() { Disconnect(Failed); }

        private void Disconnect(string reason)
        {
            if (closed || !active()) return;
            session.Disconnect(reason);
            CloseChannel();
            changed(this);
        }

        private void CloseChannel()
        {
            if (closed) return;
            closed = true;
            Disarm();
            converter.Dispose();
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            session.Stop();
            CloseChannel();
        }
    }
}
