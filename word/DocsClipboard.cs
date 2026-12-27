using System;
using System.Runtime.InteropServices;
using System.Text;

namespace FormulaWeave.Word
{
    // Представление CF_UNICODETEXT. Подготовка не открывает буфер и не
    // зависит от Word. Недопустимая строка не доходит до адаптера Windows.
    internal sealed class DocsCopy
    {
        internal readonly byte[] UnicodeText;

        private DocsCopy(string formula)
        {
            UnicodeText = new UnicodeEncoding(false, false, true).GetBytes(formula + "\0");
        }

        internal static DocsCopy Prepare(string formula)
        {
            return DocsVocabulary.SafeLatex(formula) ? new DocsCopy(formula) : null;
        }
    }

    // До очистки допустим отказ. После неё результат может оказаться
    // неопределённым. Не обещаем, что Windows сохранила прежнюю копию.
    internal enum DocsWrite { Refused, Unconfirmed, Written }

    internal enum DocsReadResult { Pass, Stale, Payload }

    internal interface IDocsClipboard
    {
        uint Sequence { get; }
        bool HasBrowserData();
        DocsReadResult Read(uint expected, Func<bool> current, out string payload);
        DocsWrite Write(uint sequence, DocsCopy copy, Action verifyTarget, Func<bool> current, out uint cleared);
    }

    // Эти вызовы доступны только обработчику команд Word. У страницы нет API
    // чтения или записи буфера, а у надстройки нет подписки на его изменения.
    internal sealed class DocsClipboard : IDocsClipboard
    {
        private const uint Moveable = 2, UnicodeText = 13, FileDrop = 15;
        private readonly IntPtr owner;
        private uint firefox, chromium;

        internal DocsClipboard(IntPtr owner) { this.owner = owner; }
        public uint Sequence { get { return GetClipboardSequenceNumber(); } }

        public bool HasBrowserData()
        {
            if (firefox == 0) firefox = RegisterClipboardFormat(ClipPayload.FirefoxFormat);
            if (chromium == 0) chromium = RegisterClipboardFormat(ClipPayload.ChromiumFormat);
            return firefox != 0 && chromium != 0 && !IsClipboardFormatAvailable(FileDrop) &&
                IsClipboardFormatAvailable(firefox) != IsClipboardFormatAvailable(chromium);
        }

        public DocsReadResult Read(uint expected, Func<bool> current, out string payload)
        {
            payload = null;
            if (expected == 0 || !current()) return DocsReadResult.Stale;
            if (!OpenClipboard(owner)) return DocsReadResult.Pass;
            try
            {
                if (Sequence != expected || !current()) return DocsReadResult.Stale;
                bool moz = IsClipboardFormatAvailable(firefox);
                if (moz == IsClipboardFormatAvailable(chromium) || IsClipboardFormatAvailable(FileDrop)) return DocsReadResult.Pass;
                // Номер принадлежит исходной команде. Не принимаем новую копию
                // за исходную, даже если изменился только момент открытия буфера.
                if (Sequence != expected || !current()) return DocsReadResult.Stale;
                IntPtr handle = GetClipboardData(moz ? firefox : chromium);
                if (Sequence != expected || !current()) return DocsReadResult.Stale;
                if (handle == IntPtr.Zero) return DocsReadResult.Pass;
                ulong length = GlobalSize(handle).ToUInt64();
                if (length < 8 || length > ClipPayload.MaxBytes) return DocsReadResult.Pass;
                byte[] bytes = new byte[(int)length];
                IntPtr pointer = GlobalLock(handle);
                if (pointer == IntPtr.Zero) return DocsReadResult.Pass;
                try { Marshal.Copy(pointer, bytes, 0, bytes.Length); }
                finally { GlobalUnlock(handle); }
                string format = moz ? ClipPayload.FirefoxFormat : ClipPayload.ChromiumFormat;
                return ClipPayload.TryReadDocs(format, bytes, out payload) ? DocsReadResult.Payload : DocsReadResult.Pass;
            }
            finally { CloseClipboard(); }
        }

        public DocsWrite Write(uint sequence, DocsCopy copy, Action verifyTarget, Func<bool> current, out uint cleared)
        {
            cleared = 0;
            if (sequence == 0 || copy == null) return DocsWrite.Refused;
            byte[] data = copy.UnicodeText;
            IntPtr memory = GlobalAlloc(Moveable, (UIntPtr)data.Length);
            if (memory == IntPtr.Zero) return DocsWrite.Refused;
            try
            {
                IntPtr pointer = GlobalLock(memory);
                if (pointer == IntPtr.Zero) return DocsWrite.Refused;
                try { Marshal.Copy(data, 0, pointer, data.Length); }
                finally { GlobalUnlock(memory); }

                verifyTarget();
                if (!OpenClipboard(owner)) return DocsWrite.Refused;
                try
                {
                    if (!current() || Sequence != sequence || !EmptyClipboard()) return DocsWrite.Refused;
                    if (SetClipboardData(UnicodeText, memory) == IntPtr.Zero)
                    {
                        cleared = Sequence;
                        return DocsWrite.Unconfirmed;
                    }
                    memory = IntPtr.Zero; // теперь память принадлежит Windows
                    return DocsWrite.Written;
                }
                finally { CloseClipboard(); }
            }
            finally { if (memory != IntPtr.Zero) GlobalFree(memory); }
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern uint RegisterClipboardFormat(string name);
        [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
        [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
        [DllImport("user32.dll")] private static extern bool OpenClipboard(IntPtr window);
        [DllImport("user32.dll")] private static extern bool CloseClipboard();
        [DllImport("user32.dll")] private static extern bool EmptyClipboard();
        [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint format);
        [DllImport("user32.dll")] private static extern IntPtr SetClipboardData(uint format, IntPtr value);
        [DllImport("kernel32.dll")] private static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
        [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr memory);
        [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr memory);
        [DllImport("kernel32.dll")] private static extern UIntPtr GlobalSize(IntPtr memory);
        [DllImport("kernel32.dll")] private static extern IntPtr GlobalFree(IntPtr memory);
    }
}
