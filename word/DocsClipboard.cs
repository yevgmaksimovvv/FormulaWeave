using System;
using System.Runtime.InteropServices;
using System.Text;

namespace FormulaWeave.Word
{
    internal interface IDocsClipboard
    {
        uint Sequence { get; }
        bool Read(out string payload, out uint sequence);
        bool Write(uint sequence, string formula, Func<bool> current);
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

        public bool Read(out string payload, out uint sequence)
        {
            payload = null;
            sequence = 0;
            if (firefox == 0) firefox = RegisterClipboardFormat(ClipPayload.FirefoxFormat);
            if (chromium == 0) chromium = RegisterClipboardFormat(ClipPayload.ChromiumFormat);
            if (firefox == 0 || chromium == 0 ||
                (!IsClipboardFormatAvailable(firefox) && !IsClipboardFormatAvailable(chromium))) return false;
            uint initial = Sequence;
            if (initial == 0 || !OpenClipboard(owner)) return false;
            try
            {
                if (Sequence != initial) return false;
                bool moz = IsClipboardFormatAvailable(firefox);
                if (moz == IsClipboardFormatAvailable(chromium) || IsClipboardFormatAvailable(FileDrop)) return false;
                IntPtr handle = GetClipboardData(moz ? firefox : chromium);
                if (handle == IntPtr.Zero) return false;
                ulong length = GlobalSize(handle).ToUInt64();
                if (length < 8 || length > ClipPayload.MaxBytes) return false;
                byte[] bytes = new byte[(int)length];
                IntPtr pointer = GlobalLock(handle);
                if (pointer == IntPtr.Zero) return false;
                try { Marshal.Copy(pointer, bytes, 0, bytes.Length); }
                finally { GlobalUnlock(handle); }
                sequence = Sequence;
                string format = moz ? ClipPayload.FirefoxFormat : ClipPayload.ChromiumFormat;
                return sequence != 0 && ClipPayload.TryReadDocs(format, bytes, out payload);
            }
            finally { CloseClipboard(); }
        }

        public bool Write(uint sequence, string formula, Func<bool> current)
        {
            if (sequence == 0 || !DocsVocabulary.SafeLatex(formula)) return false;
            byte[] data = new UnicodeEncoding(false, false, true).GetBytes(formula + "\0");
            IntPtr memory = GlobalAlloc(Moveable, (UIntPtr)data.Length);
            if (memory == IntPtr.Zero) return false;
            try
            {
                IntPtr pointer = GlobalLock(memory);
                if (pointer == IntPtr.Zero) return false;
                try { Marshal.Copy(data, 0, pointer, data.Length); }
                finally { GlobalUnlock(memory); }

                // Подготовить память заранее. После открытия буфера ещё раз
                // сверить версию под блокировкой, до замены его содержимого.
                if (!OpenClipboard(owner)) return false;
                try
                {
                    if (!current() || Sequence != sequence || !EmptyClipboard()) return false;
                    if (SetClipboardData(UnicodeText, memory) == IntPtr.Zero) return false;
                    memory = IntPtr.Zero; // теперь память принадлежит Windows
                    return true;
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
