using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;

namespace FormulaWeave.Setup
{
    internal sealed class Layout
    {
        internal readonly string Local, Root, App, Programs, Shortcut;
        internal Layout(string local, string programs)
        {
            Local = local;
            Root = Path.Combine(local, "FormulaWeave");
            App = Path.Combine(Root, "App");
            Programs = programs;
            Shortcut = Path.Combine(programs, "FormulaWeave.lnk");
        }
    }

    internal interface IPlatform
    {
        void RequireWordClosed();
        void RequireRuntime(string staging);
        void WriteShortcut(string destination, string app);
    }

    internal sealed class Installation
    {
        internal Catalog Catalog;
        internal ProductKey[] Keys;
        internal int Load;
        internal string LinkHash;
    }

    internal sealed class Engine
    {
        internal readonly Layout Paths;
        private readonly IPlatform platform;
        private readonly IProductRegistry registry;
        private readonly Action<string> checkpoint;

        internal Engine(Layout paths, IProductRegistry registry, IPlatform platform, Action<string> checkpoint = null)
        {
            Paths = paths;
            this.platform = platform;
            this.registry = registry;
            this.checkpoint = checkpoint ?? delegate { };
        }

        internal Installation Inspect()
        {
            SafePath.Require(Paths.Local, true);
            bool hasLink = SafePath.Exists(Paths.Shortcut, false);
            if (!SafePath.Exists(Paths.App, true))
            {
                if (Registration.Roots.Any(x => registry.Read(x) != null) || registry.MachineConflict())
                    throw new Refusal(Registration.Conflict);
                if (hasLink) throw new Refusal("В меню «Пуск» уже есть ярлык FormulaWeave. Сохраните его под другим именем.");
                return null;
            }

            var arp = registry.Read(Registration.Arp);
            var addin = registry.Read(Registration.Addin);
            if (arp == null || !arp.ContainsKey(Registration.ShortcutHash) || addin == null ||
                !addin.ContainsKey("LoadBehavior") || !(addin["LoadBehavior"] is int))
                throw new Refusal("Папка приложения уже занята или регистрация неполна. " +
                    "Проверьте установку FormulaWeave перед повтором.");
            string linkHash = arp[Registration.ShortcutHash] as string;
            if (linkHash == null || !Regex.IsMatch(linkHash, @"\A[A-F0-9]{64}\z"))
                throw new Refusal(Registration.Conflict);
            var catalog = Catalog.Read(Paths.App);
            int load = (int)addin["LoadBehavior"];
            var keys = Registration.Describe(Paths.App, catalog, linkHash, load);
            foreach (var key in keys)
                if (!key.Same(registry.Read(key.Path))) throw new Refusal(Registration.Conflict);
            catalog.Check(Paths.App);
            if (hasLink && SafePath.HashFile(Paths.Shortcut) != linkHash)
                throw new Refusal("Ярлык FormulaWeave в меню «Пуск» изменён. Переместите его в другую папку и повторите.");
            return new Installation { Catalog = catalog, Keys = keys, Load = load, LinkHash = hasLink ? linkHash : null };
        }

        private static void MoveApp(string from, string to)
        {
            SafePath.Require(from, true);
            SafePath.Fresh(to, true);
            Directory.Move(from, to);
        }

        private static void MoveLink(string from, string to, string hash)
        {
            if (SafePath.HashFile(from) != hash) throw new Refusal("Ярлык FormulaWeave изменён.");
            SafePath.Fresh(to, false);
            File.Move(from, to);
        }

        private static void CleanFolder(string path, Catalog catalog)
        {
            if (SafePath.Exists(path, true)) catalog.DeleteChecked(path);
        }

        // All changes to the live application, shortcut and registry have a
        // typed inverse. No component is erased until the new state validates.
        // On failed recovery preserve backups for inspection.
        internal string Apply(Package package)
        {
            platform.RequireWordClosed();
            var old = Inspect();
            bool remove = package == null;
            if (remove && old == null) return "";
            if (!remove)
            {
                if (registry.MachineConflict()) throw new Refusal(Registration.Conflict);
                package.Verify();
            }

            string suffix = Guid.NewGuid().ToString("N");
            string stage = Path.Combine(Paths.Root, "new-" + suffix);
            string backup = Path.Combine(Paths.Root, "old-" + suffix);
            string link = Path.Combine(Paths.Programs, ".FormulaWeave-" + suffix + ".lnk");
            string hash = old == null ? null : old.LinkHash;
            bool newLink = !remove && hash == null;
            bool oldLink = remove && hash != null;
            bool rootCreated = !SafePath.Exists(Paths.Root, true);
            bool stageCreated = false;
            var undo = new Stack<Action>();
            try
            {
                if (!remove)
                {
                    if (rootCreated) Directory.CreateDirectory(Paths.Root);
                    SafePath.Fresh(stage, true);
                    Directory.CreateDirectory(stage);
                    stageCreated = true;
                    package.Extract(stage);
                    platform.RequireRuntime(stage);
                    checkpoint("staged");
                }

                platform.RequireWordClosed();
                if (old != null)
                {
                    old.Catalog.Check(Paths.App);
                    MoveApp(Paths.App, backup);
                    undo.Push(() => MoveApp(backup, Paths.App));
                    checkpoint("old-folder");
                }
                if (!remove)
                {
                    MoveApp(stage, Paths.App);
                    undo.Push(() => MoveApp(Paths.App, stage));
                    checkpoint("new-folder");
                }
                if (oldLink)
                {
                    MoveLink(Paths.Shortcut, link, hash);
                    undo.Push(() => MoveLink(link, Paths.Shortcut, hash));
                    checkpoint("old-link");
                }
                if (newLink)
                {
                    if (!SafePath.Exists(Paths.Programs, true)) Directory.CreateDirectory(Paths.Programs);
                    SafePath.Fresh(link, false);
                    platform.WriteShortcut(link, Paths.App);
                    hash = SafePath.HashFile(link);
                    checkpoint("link-staged");
                    MoveLink(link, Paths.Shortcut, hash);
                    undo.Push(() => MoveLink(Paths.Shortcut, link, hash));
                    checkpoint("new-link");
                }

                // During updates leave the seven Word keys untouched, including
                // the LoadBehavior chosen by Word or its user.
                if (old != null)
                {
                    foreach (var key in old.Keys.Reverse())
                    {
                        if (!remove && key.Path != Registration.Arp) continue;
                        registry.Delete(key);
                        undo.Push(() => registry.Create(key));
                        checkpoint("delete-key");
                    }
                }
                if (!remove)
                {
                    foreach (var key in Registration.Describe(Paths.App, package.Catalog, hash, old == null ? 3 : old.Load))
                    {
                        if (old != null && key.Path != Registration.Arp) continue;
                        registry.Create(key);
                        undo.Push(() => registry.Delete(key));
                        checkpoint("add-key");
                    }
                }

                var installed = Inspect();
                if (remove ? installed != null : installed == null || installed.Catalog.Digest != package.Catalog.Digest ||
                    installed.LinkHash != hash) throw new Refusal("Не удалось подтвердить итоговое состояние.");
                platform.RequireWordClosed();
                checkpoint("verified");
            }
            catch (Exception cause)
            {
                bool restored = true;
                while (undo.Count > 0)
                {
                    try { undo.Pop()(); }
                    catch (Exception) { restored = false; }
                }

                if (restored)
                {
                    try
                    {
                        if (stageCreated && SafePath.Exists(stage, true)) package.Catalog.DeleteStaged(stage);
                        if (newLink && hash != null && SafePath.Exists(link, false)) SafePath.Remove(link, hash);
                        if (rootCreated && SafePath.Exists(Paths.Root, true) && !Directory.EnumerateFileSystemEntries(Paths.Root).Any())
                            Directory.Delete(Paths.Root, false);
                    }
                    catch (Exception)
                    {
                        throw new Refusal("Не удалось очистить временные файлы FormulaWeave. " +
                            "Проверьте папку приложения перед повтором. " + Explain(cause), 6);
                    }
                }
                if (!restored)
                    throw new Refusal("Не удалось восстановить все изменения. Не запускайте Word до проверки папки " +
                        "FormulaWeave и регистрации. Резервные файлы сохранены.", 6);
                throw;
            }

            try
            {
                if (old != null) CleanFolder(backup, old.Catalog);
                if (oldLink) SafePath.Remove(link, hash);
                return "";
            }
            catch (Exception)
            {
                return "Изменения применены. Часть резервных файлов осталась в папке FormulaWeave или меню «Пуск».";
            }
        }

        internal static string Explain(Exception error)
        {
            if (error is Refusal) return error.Message;
            if (error is InvalidDataException) return "Архив повреждён. Сверьте SHA-256 установщика и получите целую копию.";
            if (error is UnauthorizedAccessException || error is System.Security.SecurityException)
                return "Нет доступа к папкам или регистрации. Проверьте ограничения вашей учётной записи.";
            if (error is IOException) return "Проверьте свободное место и закройте программы, использующие файлы FormulaWeave.";
            return "Проверьте файлы FormulaWeave и повторите. Код ошибки 0x" + error.HResult.ToString("X8") + ".";
        }
    }
}
