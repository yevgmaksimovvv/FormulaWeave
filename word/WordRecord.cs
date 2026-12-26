using System;

namespace FormulaWeave.Word
{
    // Word exposes the current custom record, but no stable handle to the
    // top of its undo stack after EndCustomRecord. Product code groups writes
    // and checks results. Only the user decides whether to undo in Word.
    internal sealed class WordRecord
    {
        internal const string Unknown = "Word не подтвердил результат. Часть изменений могла сохраниться. " +
            "Проверьте документ и историю отмены Word. Нажмите Ctrl+Z в Word, только если верхняя команда в списке — эта правка FormulaWeave.";
        internal const string Unchanged = "Word не подтвердил запись. При сверке исходного содержимого изменений не обнаружено.";
        internal const string Busy = "Word уже записывает другое действие. Дождитесь его завершения.";

        private readonly dynamic record;
        private readonly string title;
        internal bool Attempted { get; private set; }
        internal bool Ended { get; private set; }

        internal WordRecord(object undoRecord, string name)
        {
            record = undoRecord;
            title = name;
            EnsureIdle();
        }

        private void EnsureIdle()
        {
            if ((bool)record.IsRecordingCustomRecord) throw new UserError(Busy);
        }

        private bool Owned
        {
            get
            {
                return (bool)record.IsRecordingCustomRecord && (int)record.CustomRecordLevel == 1 &&
                    (string)record.CustomRecordName == title;
            }
        }

        internal void RequireOwned()
        {
            if (!Owned) throw new UserError(Attempted ? Unknown : Bridge.Changed);
        }

        internal void BeforeWrite()
        {
            RequireOwned();
            Attempted = true;
        }

        internal void Execute(Action change)
        {
            EnsureIdle();
            try
            {
                record.StartCustomRecord(title);
                RequireOwned();
                change();
                RequireOwned();
                if (!Attempted) throw new UserError(Bridge.Changed);
            }
            finally
            {
                // A competing or nested record belongs to someone else.
                if (Owned)
                {
                    record.EndCustomRecord();
                    Ended = !(bool)record.IsRecordingCustomRecord;
                }
            }
            if (!Ended) throw new UserError(Unknown);
        }
    }
}
