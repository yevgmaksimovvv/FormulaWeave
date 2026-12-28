using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace FormulaWeave.Setup
{
    internal sealed class Refusal : Exception
    {
        internal readonly int Code;
        internal Refusal(string message, int code = 3) : base(message) { Code = code; }
    }

    internal static class SafePath
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern bool CreateDirectoryW(string path, IntPtr security);

        // Unlike Directory.CreateDirectory, this never silently adopts an
        // existing folder. Only successful calls are eligible for rollback.
        internal static void CreateDirectory(string path)
        {
            Fresh(path, true);
            if (!CreateDirectoryW(path, IntPtr.Zero))
                throw new IOException("Не удалось создать папку.", new Win32Exception(Marshal.GetLastWin32Error()));
        }

        // Check every component, including missing/broken links. File.Exists alone
        // would treat access errors, a wrong kind and a missing path alike.
        internal static bool Exists(string path, bool directory)
        {
            if (string.IsNullOrEmpty(path) || path.Length > 245 || path.Length < 3 ||
                path[1] != ':' || path[2] != '\\' ||
                !String.Equals(Path.GetFullPath(path), path, StringComparison.OrdinalIgnoreCase))
                throw new Refusal("Нужен короткий путь на локальном диске Windows.");
            string current = path.Substring(0, 3);
            string[] parts = path.Substring(3).Split('\\');
            for (int i = 0; i < parts.Length; ++i)
            {
                if (parts[i].Length == 0) throw new Refusal("Не удалось проверить путь к файлам.");
                current = Path.Combine(current, parts[i]);
                FileAttributes attributes;
                try { attributes = File.GetAttributes(current); }
                catch (FileNotFoundException) { return false; }
                catch (DirectoryNotFoundException) { return false; }
                if ((attributes & FileAttributes.ReparsePoint) != 0 ||
                    ((attributes & FileAttributes.Directory) != 0) != (directory || i < parts.Length - 1))
                    throw new Refusal("Проверьте папку «" + parts[i] + "». Установка через ссылки недоступна.");
            }
            return true;
        }

        internal static void Require(string path, bool directory)
        {
            if (!Exists(path, directory)) throw new Refusal("Не найден файл или каталог «" + Path.GetFileName(path) + "».");
        }

        internal static void Fresh(string path, bool directory)
        {
            if (Exists(path, directory)) throw new Refusal("Путь «" + Path.GetFileName(path) + "» уже занят.");
        }

        internal static string Hash(Stream stream)
        {
            using (var algorithm = SHA256.Create())
                return BitConverter.ToString(algorithm.ComputeHash(stream)).Replace("-", "");
        }

        internal static string HashFile(string path)
        {
            Require(path, false);
            using (var stream = File.OpenRead(path))
            {
                if (stream.Length > Catalog.Limit) throw new Refusal("Размер файла превышает размер пакета.");
                return Hash(stream);
            }
        }

        internal static void Remove(string path, string digest)
        {
            if (String.IsNullOrEmpty(digest) || HashFile(path) != digest)
                throw new Refusal("Файл «" + Path.GetFileName(path) + "» изменён. Удаление остановлено.");
            File.Delete(path);
        }
    }

    internal sealed class Catalog
    {
        internal const string Name = "FormulaWeave.files";
        internal const int Limit = 48 * 1024 * 1024;
        private const int ListLimit = 128 * 1024;
        internal const string Invalid = "Пакет FormulaWeave повреждён или изменён. Не используйте эту копию. " +
            "Запросите новую у доверенного отправителя.";
        internal readonly string Digest;
        internal readonly Version Version;
        internal readonly string Revision;
        internal readonly Dictionary<string, string> Files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly byte[] contents;
        private readonly HashSet<string> directories = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        private static bool ValidName(string name)
        {
            string[] parts = name.Split('/');
            if (name.Length > 130 || parts.Length > 10 || parts.Length == 0) return false;
            foreach (string part in parts)
            {
                if (!Regex.IsMatch(part, @"\A[A-Za-z0-9_][A-Za-z0-9_.-]*\z") || part.EndsWith(".") ||
                    Regex.IsMatch(part, @"\A(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|\z)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                    return false;
            }
            if (parts.Length > 1)
                return parts[0] == "web" && (name == "web/index.html" ||
                    Regex.IsMatch(name, @"\.(?:css|js|woff2|svg|ico|png|txt)\z"));
            return new[] { "FormulaWeave.Word.dll", "Microsoft.Web.WebView2.Core.dll",
                "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll", "WebView2-LICENSE.txt",
                "WebView2-NOTICE.txt", "Uninstall.exe" }.Contains(name);
        }

        internal Catalog(byte[] data)
        {
            if (data.Length > ListLimit) throw new Refusal(Invalid);
            contents = data;
            Digest = SafePath.Hash(new MemoryStream(data));
            string[] lines = Encoding.UTF8.GetString(data).Split('\n');
            if (lines.Length < 4 || lines.Length > 530 || lines[0] != "FormulaWeave/1" ||
                !Regex.IsMatch(lines[1], @"\A[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}\z") ||
                !Regex.IsMatch(lines[2], @"\A[0-9a-f]{40}\z"))
                throw new Refusal(Invalid);
            Version = System.Version.Parse(lines[1]);
            Revision = lines[2];
            foreach (string line in lines.Skip(3))
            {
                string[] pair = line.Split('\t');
                if (pair.Length != 2 || !Regex.IsMatch(pair[0], @"\A[0-9A-F]{64}\z") ||
                    !ValidName(pair[1]) || Files.ContainsKey(pair[1]))
                    throw new Refusal(Invalid);
                Files.Add(pair[1], pair[0]);
                string dir = pair[1];
                while (dir.Contains("/"))
                {
                    dir = dir.Substring(0, dir.LastIndexOf('/'));
                    directories.Add(dir);
                }
            }
            foreach (string required in new[] {
                "FormulaWeave.Word.dll", "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll",
                "WebView2Loader.dll", "WebView2-LICENSE.txt", "WebView2-NOTICE.txt", "Uninstall.exe",
                "web/index.html", "web/app.js", "web/app.css", "web/mathlive-fonts.css",
                "web/golos-cyrillic.woff2", "web/golos-latin.woff2", "web/licenses/MathLive.txt",
                "web/licenses/KaTeX.txt", "web/licenses/Golos-OFL-1.1.txt", "web/licenses/xmldom.txt" })
                if (!Files.ContainsKey(required)) throw new Refusal(Invalid);
            if (directories.Any(Files.ContainsKey) || !Files.Keys.Any(x => x.StartsWith("web/fonts/", StringComparison.Ordinal)
                && x.EndsWith(".woff2", StringComparison.Ordinal))) throw new Refusal(Invalid);
        }

        internal static Catalog Read(string root)
        {
            string path = Path.Combine(root, Name);
            if (!SafePath.Exists(path, false) || new FileInfo(path).Length > ListLimit)
                throw new Refusal("Папка приложения уже занята. Отсутствует опись FormulaWeave. Сохраните её содержимое отдельно.");
            return new Catalog(File.ReadAllBytes(path));
        }

        private static string Local(string root, string name)
        {
            return Path.Combine(root, name.Replace('/', '\\'));
        }

        // Verify the exact tree before taking ownership. Never enumerate through
        // a junction or assume that a parent folder belongs to the installer.
        internal void Check(string root)
        {
            SafePath.Require(root, true);
            if (SafePath.HashFile(Path.Combine(root, Name)) != Digest) throw new Refusal(Invalid);
            foreach (string directory in directories.Concat(new[] { "" }))
            {
                string parent = Local(root, directory);
                SafePath.Require(parent, true);
                foreach (string item in Directory.EnumerateFileSystemEntries(parent))
                {
                    string relative = item.Substring(root.Length + 1).Replace('\\', '/');
                    if (!Files.ContainsKey(relative) && !directories.Contains(relative) && relative != Name)
                        throw new Refusal("В папке программы есть посторонние файлы. Перенесите их в другую папку и повторите.");
                }
            }
            foreach (var item in Files)
                if (SafePath.HashFile(Local(root, item.Key)) != item.Value)
                    throw new Refusal("Файл «" + item.Key + "» изменён. Восстановите исходный файл и повторите.");
        }

        internal void DeleteChecked(string root)
        {
            Check(root);
            DeleteStaged(root);
        }

        internal void DeleteStaged(string root)
        {
            foreach (var item in Files)
                if (SafePath.Exists(Local(root, item.Key), false)) SafePath.Remove(Local(root, item.Key), item.Value);
            if (SafePath.Exists(Path.Combine(root, Name), false)) SafePath.Remove(Path.Combine(root, Name), Digest);
            foreach (string directory in directories.OrderByDescending(x => x.Length))
            {
                string path = Local(root, directory);
                if (SafePath.Exists(path, true)) Directory.Delete(path, false);
            }
            SafePath.Require(root, true);
            Directory.Delete(root, false);
        }

        // With a null root verify compressed bytes and every entry without any
        // file system, registry, Word or browser access.
        internal void Unpack(Stream stream, string root)
        {
            // Older installed receipts are still readable for upgrades/removal.
            // New embedded bundles must include the DOCX component notice.
            if (!Files.ContainsKey("web/licenses/fflate.txt")) throw new Refusal(Invalid);
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read, true))
            {
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                long remaining = Limit;
                foreach (var entry in zip.Entries)
                {
                    string digest;
                    if (!ValidName(entry.FullName) || !Files.TryGetValue(entry.FullName, out digest) ||
                        !seen.Add(entry.FullName) || entry.Length < 1 || entry.Length > remaining)
                        throw new Refusal(Invalid);
                    remaining -= entry.Length;
                    using (var input = entry.Open())
                    using (var output = new MemoryStream((int)entry.Length))
                    {
                        byte[] buffer = new byte[32768];
                        int n;
                        while ((n = input.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            if (output.Length + n > entry.Length) throw new Refusal(Invalid);
                            output.Write(buffer, 0, n);
                        }
                        output.Position = 0;
                        if (output.Length != entry.Length || SafePath.Hash(output) != digest) throw new Refusal(Invalid);
                        if (root != null) WriteNew(Local(root, entry.FullName), output);
                    }
                }
                if (seen.Count != Files.Count) throw new Refusal(Invalid);
                if (root != null) WriteNew(Local(root, Name), new MemoryStream(contents));
            }
        }

        private static void WriteNew(string path, MemoryStream data)
        {
            string parent = Path.GetDirectoryName(path);
            if (!SafePath.Exists(parent, true)) Directory.CreateDirectory(parent);
            SafePath.Require(parent, true);
            SafePath.Fresh(path, false);
            using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                data.WriteTo(file);
        }
    }

    internal sealed class Package
    {
        internal readonly Catalog Catalog;
        private readonly Func<Stream> source;

        internal Package(Catalog catalog, Func<Stream> source)
        {
            Catalog = catalog;
            this.source = source;
        }

        internal void Verify() { using (Stream stream = source()) Catalog.Unpack(stream, null); }

        internal void Extract(string target)
        {
            using (Stream stream = source()) Catalog.Unpack(stream, target);
            Catalog.Check(target);
        }

        internal static Package Embedded()
        {
            var assembly = Assembly.GetExecutingAssembly();
            using (var list = assembly.GetManifestResourceStream("FormulaWeave.files"))
            using (var bytes = new MemoryStream())
            {
                if (list == null) throw new Refusal(Catalog.Invalid);
                list.CopyTo(bytes);
                var catalog = new Catalog(bytes.ToArray());
                var identity = assembly.GetCustomAttributes(typeof(AssemblyMetadataAttribute), false).Cast<AssemblyMetadataAttribute>();
                var fileVersion = assembly.GetCustomAttribute<AssemblyFileVersionAttribute>();
                var version = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>();
                string expected = catalog.Version + ".0";
                if (assembly.GetName().Version.ToString() != expected || fileVersion == null || fileVersion.Version != expected ||
                    version == null || version.InformationalVersion != catalog.Version + "+" + catalog.Revision)
                    throw new Refusal(Catalog.Invalid);
                if (catalog.Digest != identity.Single(x => x.Key == "Catalog").Value)
                    throw new Refusal(Catalog.Invalid);
                return new Package(catalog, () => {
                    var stream = assembly.GetManifestResourceStream("Payload.zip");
                    if (stream == null) throw new Refusal(Catalog.Invalid);
                    return stream;
                });
            }
        }
    }
}
