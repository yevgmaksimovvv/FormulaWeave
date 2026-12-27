using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows;

[assembly: AssemblyTitle("FormulaWeave")]
[assembly: AssemblyProduct("FormulaWeave")]
[assembly: AssemblyCompany("FormulaWeave")]

namespace FormulaWeave.Setup
{
    internal static class Program
    {
#if MANAGER
        private static string Temporary(Layout paths)
        {
            return Path.Combine(paths.Local, "Temp");
        }

        // Windows locks the running image. Only after explicit confirmation,
        // hand control to an identical temporary copy outside the app folder.
        private static void StartManager(Engine engine)
        {
            new WindowsPlatform().RequireWordClosed();
            string origin = Assembly.GetExecutingAssembly().Location;
            string expected = Path.Combine(engine.Paths.App, "Uninstall.exe");
            if (!String.Equals(origin, expected, StringComparison.OrdinalIgnoreCase))
                throw new Refusal("Запустите удаление через раздел «Установленные приложения» Windows.");
            var installed = engine.Inspect();
            if (installed == null) throw new Refusal(Registration.Conflict);
            string temp = Temporary(engine.Paths);
            if (!SafePath.Exists(temp, true)) Directory.CreateDirectory(temp);
            string copy = Path.Combine(temp, "FormulaWeave-Remove-" + Guid.NewGuid().ToString("N") + ".exe");
            SafePath.Fresh(copy, false);
            File.Copy(origin, copy, false);
            if (SafePath.HashFile(copy) != installed.Catalog.Files["Uninstall.exe"])
                throw new Refusal("Не удалось проверить временную копию программы удаления.");
            using (var current = Process.GetCurrentProcess())
            using (var child = Process.Start(new ProcessStartInfo {
                FileName = copy, WorkingDirectory = temp, UseShellExecute = false,
                Arguments = "--confirmed " + current.Id
            }))
                if (child == null) throw new Refusal("Не удалось запустить программу удаления.");
        }

        private static void CheckManager(Layout paths, string id)
        {
            string running = Assembly.GetExecutingAssembly().Location;
            int parent;
            if (!Int32.TryParse(id, out parent) || parent < 1 ||
                !String.Equals(Path.GetDirectoryName(running), Temporary(paths), StringComparison.OrdinalIgnoreCase) ||
                !Regex.IsMatch(Path.GetFileName(running), @"\AFormulaWeave-Remove-[0-9a-f]{32}\.exe\z"))
                throw new Refusal(Registration.Conflict);
            var catalog = Catalog.Read(paths.App);
            if (SafePath.HashFile(running) != catalog.Files["Uninstall.exe"]) throw new Refusal(Registration.Conflict);
            try
            {
                using (var process = Process.GetProcessById(parent))
                    if (!process.WaitForExit(10000)) throw new Refusal("Дождитесь закрытия другого окна FormulaWeave.");
            }
            catch (ArgumentException) { /* The manager has already exited. */ }
        }
#endif

        [STAThread]
        private static int Main(string[] args)
        {
            bool gui = args.Length == 0 || args.Length == 1 && args[0] == "--remove";
            bool confirmed = false;
            try
            {
                string command = args.Length == 0 ? "" : args[0];
                Package package = null;
                Action handoff = null;
#if MANAGER
                confirmed = args.Length == 2 && command == "--confirmed";
                if (!confirmed && !gui) return 64;
                gui = true;
#else
                if (args.Length > 1 || !gui && command != "--install" && command != "--uninstall" &&
                    command != "--status" && command != "--verify") return 64;
                if (command == "" || command == "--install" || command == "--verify")
                {
                    package = Package.Embedded();
                    package.Verify();
                    if (command == "--verify") return 0;
                }
#endif
                var engine = new Engine(WindowsPlatform.Current(), new UserRegistry(), new WindowsPlatform());
#if MANAGER
                if (confirmed) CheckManager(engine.Paths, args[1]);
                else handoff = () => StartManager(engine);
#endif
                string sid;
                using (var identity = WindowsIdentity.GetCurrent()) sid = identity.User.Value;
                using (var mutex = new Mutex(false, @"Local\FormulaWeave.Setup." + sid))
                {
                    bool entered;
                    try { entered = mutex.WaitOne(0); }
                    catch (AbandonedMutexException) { entered = true; }
                    if (!entered) throw new Refusal("Другое окно установки FormulaWeave уже открыто.");
                    try
                    {
                        if (command == "--status") return engine.Inspect() == null ? 1 : 0;
                        if (!gui) return engine.Apply(package).Length == 0 ? 0 : 7;
                        return new Dialog(engine, package, handoff).Show(confirmed);
                    }
                    finally { mutex.ReleaseMutex(); }
                }
            }
            catch (Exception error)
            {
                if (gui) MessageBox.Show(Engine.Explain(error), "FormulaWeave", MessageBoxButton.OK, MessageBoxImage.Warning);
                var refusal = error as Refusal;
                return refusal == null ? 5 : refusal.Code;
            }
        }
    }
}
