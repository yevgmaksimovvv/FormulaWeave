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

    internal enum DocsReadResult { Pass, Stale, Payload, Formula, Refused }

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
        private uint firefox, chromium, html, rtf;

        private bool HtmlAvailable()
        {
            return html != 0 && rtf != 0 && IsClipboardFormatAvailable(html) &&
                IsClipboardFormatAvailable(UnicodeText) && !IsClipboardFormatAvailable(rtf) &&
                !IsClipboardFormatAvailable(FileDrop);
        }

        // Read a bounded HGLOBAL only while the original command owns the
        // open clipboard. Delayed rendering may cause reentry into Word.
        private static byte[] Bytes(uint type)
        {
            IntPtr handle = GetClipboardData(type);
            if (handle == IntPtr.Zero) return null;
            ulong size = GlobalSize(handle).ToUInt64();
            if (size == 0 || size > 1024 * 1024) return null;
            byte[] data = new byte[(int)size];
            IntPtr pointer = GlobalLock(handle);
            if (pointer == IntPtr.Zero) return null;
            try { Marshal.Copy(pointer, data, 0, data.Length); }
            finally { GlobalUnlock(handle); }
            return data;
        }

        private static int Offset(string header, string field)
        {
            int result = -1;
            foreach (string line in header.Split('\r', '\n'))
            {
                if (!line.StartsWith(field, StringComparison.Ordinal)) continue;
                if (result != -1 || !Int32.TryParse(line.Substring(field.Length).Trim(),
                    System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture,
                    out result)) return -1;
            }
            return result;
        }

        internal static DocsReadResult ParseFormula(byte[] data, Func<byte[]> plain, out string payload)
        {
            payload = null;
            if (data == null || data.Length > 1024 * 1024) return DocsReadResult.Pass;
            // CF_HTML uses byte offsets. Never send surrounding content,
            // a SourceURL, or HTML from a mixed selection to the converter.
            int first = Array.IndexOf(data, (byte)'<');
            if (first < 1 || first > 8192) return DocsReadResult.Pass;
            string header = Encoding.ASCII.GetString(data, 0, first);
            int start = Offset(header, "StartFragment:"), end = Offset(header, "EndFragment:");
            if (start < first || end <= start || end > data.Length || end - start > 262144)
                return DocsReadResult.Pass;
            string fragment;
            try { fragment = new UTF8Encoding(false, true).GetString(data, start, end - start).Trim(); }
            catch (DecoderFallbackException) { return DocsReadResult.Pass; }
            if (!fragment.StartsWith("<math ", StringComparison.Ordinal) ||
                !fragment.EndsWith("</math>", StringComparison.Ordinal) ||
                fragment.IndexOf("</math>", StringComparison.Ordinal) != fragment.Length - 7 ||
                fragment.IndexOf("<math", 1, StringComparison.Ordinal) != -1 ||
                !fragment.Contains("display=\"inline\"")) return DocsReadResult.Pass;
            byte[] unicode = plain();
            if (unicode == null || unicode.Length > 262146) return DocsReadResult.Refused;
            int stop = 0;
            while (stop + 1 < unicode.Length && (unicode[stop] != 0 || unicode[stop + 1] != 0)) stop += 2;
            if (stop == 0 || stop + 1 >= unicode.Length) return DocsReadResult.Refused;
            try
            {
                string text = new UnicodeEncoding(false, false, true).GetString(unicode, 0, stop);
                payload = new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new { html = fragment, text });
                return DocsReadResult.Formula;
            }
            catch (DecoderFallbackException) { return DocsReadResult.Refused; }
        }

        internal DocsClipboard(IntPtr owner) { this.owner = owner; }
        public uint Sequence { get { return GetClipboardSequenceNumber(); } }

        public bool HasBrowserData()
        {
            if (firefox == 0) firefox = RegisterClipboardFormat(ClipPayload.FirefoxFormat);
            if (chromium == 0) chromium = RegisterClipboardFormat(ClipPayload.ChromiumFormat);
            if (html == 0) html = RegisterClipboardFormat("HTML Format");
            if (rtf == 0) rtf = RegisterClipboardFormat("Rich Text Format");
            return firefox != 0 && chromium != 0 && !IsClipboardFormatAvailable(FileDrop) &&
                (IsClipboardFormatAvailable(firefox) != IsClipboardFormatAvailable(chromium) ||
                 !IsClipboardFormatAvailable(firefox) && HtmlAvailable());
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
                if (!moz && !IsClipboardFormatAvailable(chromium) && HtmlAvailable())
                {
                    if (Sequence != expected || !current()) return DocsReadResult.Stale;
                    var result = ParseFormula(Bytes(html), () =>
                        Sequence == expected && current() ? Bytes(UnicodeText) : null, out payload);
                    return Sequence == expected && current() ? result : DocsReadResult.Stale;
                }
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
