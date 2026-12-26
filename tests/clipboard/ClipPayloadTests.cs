using System;
using System.IO;
using System.Text;
using FormulaWeave.Word;

internal static class ClipPayloadTests
{
    private const string Key = ClipPayload.DocsMime;
    private const string Other = "application/x-test";
    // Только произвольная строка. Разбор JSON относится к браузерному модулю.
    private const string Value = "{\"n\":\"\U0001D443\"}";
    private static int checks;

    private static void Check(bool actual, string label)
    {
        checks++;
        if (!actual) throw new Exception(label);
    }

    private static void Number(BinaryWriter writer, bool chromium, int value)
    {
        byte[] field = BitConverter.GetBytes(value);
        if (BitConverter.IsLittleEndian != chromium) Array.Reverse(field);
        writer.Write(field);
    }

    private static byte[] Packet(bool chromium, params string[] fields)
    {
        using (var stream = new MemoryStream())
        using (var writer = new BinaryWriter(stream))
        {
            if (chromium)
            {
                Number(writer, true, 0);
                Number(writer, true, fields.Length / 2);
            }
            for (int i = 0; i < fields.Length; i++)
            {
                if (!chromium && i % 2 == 0) Number(writer, false, 1);
                byte[] raw = Encoding.Unicode.GetBytes(fields[i]);
                Number(writer, chromium, chromium ? fields[i].Length : raw.Length);
                writer.Write(raw);
                if (chromium && raw.Length % 4 != 0) writer.Write((short)0);
            }
            if (chromium) stream.Position = 0;
            Number(writer, chromium, chromium ? (int)stream.Length - 4 : 0);
            return stream.ToArray();
        }
    }

    private static void Reject(string name, byte[] bytes, string label)
    {
        string payload;
        Check(!ClipPayload.TryReadDocs(name, bytes, out payload) && payload == null, label);
    }

    private static void Accept(string name, byte[] bytes)
    {
        string payload;
        Check(ClipPayload.TryReadDocs(name, bytes, out payload) && payload == Value, "exact payload");
    }

    private static void Both(bool chromium)
    {
        string name = chromium ? ClipPayload.ChromiumFormat : ClipPayload.FirefoxFormat;
        byte[] sample = Packet(chromium, Key, Value, Other, "abc");
        Accept(name, sample);
        Accept(name, Packet(chromium, Other, "", Key, Value));
        Accept(name, Packet(chromium, Key, Value));
        Reject(name, null, "null");
        Reject(name, new byte[ClipPayload.MaxBytes + 1], "container limit");
        Reject(name, Packet(chromium, Other, Value), "unrelated");
        Reject(name, Packet(chromium, Key, " "), "empty");
        Reject(name, Packet(chromium, Key, "a\0b"), "zero in payload");
        Reject(name, Packet(chromium, Key, new string('a', 512 * 1024 + 1)), "payload limit");
        Reject(name, Packet(chromium, Key, Value, Key.ToUpperInvariant(), "xx"), "duplicate target");
        Reject(name, Packet(chromium, Key, Value, Other, "a", Other, "b"), "duplicate name");
        Reject(name, Packet(chromium, Key, Value, "name", "a"), "invalid MIME");
        Reject(name, Packet(chromium, Key, Value, Other + "\0", "a"), "zero in MIME");
        Reject(name, Packet(!chromium, Key, Value), "wrong container");
        Reject("unknown", sample, "ignored format");

        for (int i = 0; i < sample.Length; i++)
        {
            var partial = new byte[i];
            Array.Copy(sample, partial, i);
            Reject(name, partial, "truncated");
        }
        byte[] extra = new byte[sample.Length + 4];
        Array.Copy(sample, extra, sample.Length);
        Reject(name, extra, "trailing bytes");

        var many = new string[2 * 33];
        for (int j = 0; j < many.Length; j += 2)
        {
            many[j] = j == 0 ? Key : Other + j;
            many[j + 1] = Value;
        }
        Reject(name, Packet(chromium, many), "pair limit");

        int keyStart = chromium ? 12 : 8;
        int targetStart = keyStart + 2 * Key.Length + (chromium ? 2 : 0) + 4;
        foreach (int index in new[] { 0, keyStart - 4, targetStart - 4 })
        {
            byte[] huge = (byte[])sample.Clone();
            for (int i = 0; i < 4; i++) huge[index + i] = 255;
            Reject(name, huge, "unsigned overflow");
        }
        byte[] malformed = (byte[])sample.Clone();
        malformed[targetStart + 1] = 0xd8;
        Reject(name, malformed, "invalid target UTF-16");
        malformed = (byte[])sample.Clone();
        malformed[keyStart + 1] = 0xdc;
        Reject(name, malformed, "invalid key UTF-16");

        // Значения других типов пропускаются по длине без декодирования.
        byte[] skipped = Packet(chromium, Other, "abc", Key, Value);
        skipped[keyStart + 2 * Other.Length + 5] = 0xdc;
        Accept(name, skipped);

        if (chromium)
        {
            byte[] bad = (byte[])sample.Clone();
            bad[4] = 1;
            Reject(name, bad, "pair count");
            bad = (byte[])sample.Clone();
            bad[targetStart - 5] = 1;
            Reject(name, bad, "padding");
        }
        else
        {
            byte[] bad = (byte[])sample.Clone();
            bad[3] = 2;
            Reject(name, bad, "invalid marker");
            bad = (byte[])sample.Clone();
            bad[targetStart - 1]--;
            Reject(name, bad, "odd byte length");
            bad = (byte[])sample.Clone();
            bad[bad.Length - 1] = 1;
            Reject(name, bad, "missing terminator");
        }
    }

    private static void Main()
    {
        Both(false);
        Both(true);
        Console.WriteLine("OK " + checks);
    }
}
