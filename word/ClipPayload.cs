using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace FormulaWeave.Word
{
    // Только разбор ограниченной копии данных. За доступ к буферу отвечает хост.
    internal static class ClipPayload
    {
        internal const string FirefoxFormat = "application/x-moz-custom-clipdata";
        internal const string ChromiumFormat = "Chromium Web Custom MIME Data Format";
        internal const string DocsMime = "application/x-vnd.google-docs-document-slice-clip+wrapped";
        internal const int MaxBytes = 2 * 1024 * 1024;
        private const int MaxPairs = 32;
        private const int MaxJsonChars = 512 * 1024;
        private static readonly Encoding Utf16 = new UnicodeEncoding(false, false, true);

        internal static bool TryReadDocs(string format, byte[] bytes, out string payload)
        {
            payload = null;
            if (format != FirefoxFormat && format != ChromiumFormat) return false;
            if (bytes == null || bytes.Length < 8 || bytes.Length > MaxBytes) return false;
            try
            {
                payload = new Reader(bytes, format == ChromiumFormat).Read();
                return payload != null;
            }
            catch (InvalidDataException) { return false; }
            catch (DecoderFallbackException) { return false; }
        }

        private sealed class Reader
        {
            private readonly byte[] bytes;
            private readonly bool chromium;
            private readonly HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            private int position;
            private int jsonStart = -1;
            private int jsonLength;

            internal Reader(byte[] bytes, bool chromium)
            {
                this.bytes = bytes;
                this.chromium = chromium;
            }

            private static void Require(bool condition)
            {
                if (!condition) throw new InvalidDataException();
            }

            private uint Number()
            {
                Require(bytes.Length - position >= 4);
                uint number = 0;
                for (int i = 0; i < 4; i++)
                {
                    number = (number << 8) | bytes[position + (chromium ? 3 - i : i)];
                }
                position += 4;
                return number;
            }

            // Firefox хранит длину в байтах. Chromium считает кодовые единицы
            // UTF-16 и выравнивает следующую запись до границы четырёх байтов.
            private int ReadBlock(int limit, out int size)
            {
                uint units = Number();
                Require(units <= (uint)(chromium ? limit / 2 : limit));
                size = (int)units * (chromium ? 2 : 1);
                Require((size & 1) == 0 && size <= bytes.Length - position);
                int start = position;
                position += size;
                if (chromium && (size & 2) != 0)
                {
                    Require(bytes.Length - position >= 2 && bytes[position] == 0 && bytes[position + 1] == 0);
                    position += 2;
                }
                return start;
            }

            private static bool IsMime(string name)
            {
                int slash = name.IndexOf('/');
                if (slash < 1 || slash == name.Length - 1 || name.LastIndexOf('/') != slash) return false;
                foreach (char c in name)
                {
                    if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9') continue;
                    if ("!#$%&'*+-.^_~|/".IndexOf(c) < 0) return false;
                }
                return true;
            }

            private void Pair()
            {
                Require(names.Count < MaxPairs);
                int size;
                int start = ReadBlock(2 * 255, out size);
                string name = Utf16.GetString(bytes, start, size);
                Require(IsMime(name) && names.Add(name));
                bool target = string.Equals(name, DocsMime, StringComparison.OrdinalIgnoreCase);
                start = ReadBlock(target ? 2 * MaxJsonChars : MaxBytes, out size);
                if (target)
                {
                    Require(size != 0);
                    jsonStart = start;
                    jsonLength = size;
                }
            }

            internal string Read()
            {
                if (chromium)
                {
                    Require(Number() == bytes.Length - 4);
                    uint pairs = Number();
                    Require(pairs > 0 && pairs <= MaxPairs);
                    for (int i = 0; i < pairs; i++) Pair();
                }
                else
                {
                    uint marker;
                    while ((marker = Number()) != 0)
                    {
                        Require(marker == 1);
                        Pair();
                    }
                }
                Require(position == bytes.Length);
                if (jsonStart < 0) return null;

                // Декодируем только искомое значение после проверки всего контейнера.
                string value = Utf16.GetString(bytes, jsonStart, jsonLength);
                Require(value.IndexOf('\0') < 0 && !string.IsNullOrWhiteSpace(value));
                return value;
            }
        }
    }
}
