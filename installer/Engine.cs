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
            if (registry.MachineConflict()) throw new Refusal(Registration.Conflict);
            return InspectUserInstallation();
        }

        private Installation InspectUserInstallation()
        {
            SafePath.Require(Paths.Local, true);
            bool hasLink = SafePath.Exists(Paths.Shortcut, false);
            if (!SafePath.Exists(Paths.App, true))
            {
                if (Registration.Roots.Any(x => registry.Read(x) != null))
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

        private static void EnsureDirectory(string path, Stack<string> created)
        {
            if (path == Path.GetPathRoot(path) || SafePath.Exists(path, true)) return;
            EnsureDirectory(Path.GetDirectoryName(path), created);
            SafePath.CreateDirectory(path);
            created.Push(path);
        }

        private void VerifyRollback(Installation old)
        {
            // A failing adapter may have written part of a key before throwing.
            // Do not infer ownership of that key from its name or values.
            var actual = InspectUserInstallation();
            if (old == null ? actual != null : actual == null || actual.Catalog.Digest != old.Catalog.Digest ||
                actual.LinkHash != old.LinkHash || actual.Load != old.Load)
                throw new Refusal(Registration.Conflict);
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
            if (!remove) package.Verify();

            string suffix = Guid.NewGuid().ToString("N");
            string stage = Path.Combine(Paths.Root, "new-" + suffix);
            string backup = Path.Combine(Paths.Root, "old-" + suffix);
            string link = Path.Combine(Paths.Programs, ".FormulaWeave-" + suffix + ".lnk");
            string hash = old == null ? null : old.LinkHash;
            bool newLink = !remove && hash == null;
            bool oldLink = remove && hash != null;
            bool stageCreated = false;
            bool linkAttempted = false;
            var createdDirectories = new Stack<string>();
            var undo = new Stack<Action>();
            try
            {
                if (!remove)
                {
                    EnsureDirectory(Paths.Root, createdDirectories);
                    SafePath.CreateDirectory(stage);
                    stageCreated = true;
                    package.Extract(stage);
                    platform.RequireRuntime(stage);
                    checkpoint("staged");
                }

                platform.RequireWordClosed();
                if (registry.MachineConflict()) throw new Refusal(Registration.Conflict);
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
                    EnsureDirectory(Paths.Programs, createdDirectories);
                    SafePath.Fresh(link, false);
                    linkAttempted = true;
                    platform.WriteShortcut(link, Paths.App);
                    hash = SafePath.HashFile(link);
                    checkpoint("link-staged");
                    MoveLink(link, Paths.Shortcut, hash);
                    undo.Push(() => MoveLink(Paths.Shortcut, link, hash));
                    checkpoint("new-link");
                }

                // During updates leave the fourteen Word keys untouched, including
                // the LoadBehavior chosen by Word or its user.
                if (registry.MachineConflict()) throw new Refusal(Registration.Conflict);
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
                        if (linkAttempted && SafePath.Exists(link, false))
                        {
                            // A failed shell save gives us no trusted digest.
                            // Leave any unknown file untouched and report it.
                            try { SafePath.Remove(link, hash); }
                            catch (Exception)
                            {
                                throw new Refusal("В меню «Пуск» остался непроверенный ярлык «" +
                                    Path.GetFileName(link) + "». Проверьте его перед повтором.", 6);
                            }
                        }
                        foreach (string directory in createdDirectories)
                            if (SafePath.Exists(directory, true)) Directory.Delete(directory, false);
                        VerifyRollback(old);
                    }
                    catch (Exception cleanup)
                    {
                        if (cleanup is Refusal && ((Refusal)cleanup).Code == 6) throw;
                        throw new Refusal("Не удалось подтвердить восстановление FormulaWeave. Проверьте папку приложения, " +
                            "регистрацию и меню «Пуск» перед повтором. " + Explain(cause), 6);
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

        internal static bool Denied(Exception error)
        {
            for (; error != null; error = error.InnerException)
            {
                var native = error as System.ComponentModel.Win32Exception;
                if (error is UnauthorizedAccessException || error is System.Security.SecurityException ||
                    native != null && (native.NativeErrorCode == 5 || native.NativeErrorCode == 1260 ||
                        native.NativeErrorCode == 577 || native.NativeErrorCode == 1625) ||
                    error.HResult == unchecked((int)0x800704EC) || error.HResult == unchecked((int)0x80070005))
                    return true;
            }
            return false;
        }

        internal static string Explain(Exception error)
        {
            if (error is Refusal) return error.Message;
            if (Denied(error))
                return "Нет доступа к файлам или регистрации в Windows. Не отключайте защиту. Уточните у администратора, разрешена ли работа с FormulaWeave.";
            if (error is InvalidDataException) return Catalog.Invalid;
            if (error is IOException) return "Проверьте свободное место и закройте программы, использующие файлы FormulaWeave.";
            return "Проверьте файлы FormulaWeave и повторите. Код ошибки 0x" + error.HResult.ToString("X8") + ".";
        }
    }
}
