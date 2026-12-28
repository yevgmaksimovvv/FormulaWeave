using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;

namespace FormulaWeave.Setup
{
    internal sealed class ProductKey : Dictionary<string, object>
    {
        internal readonly string Path;

        internal ProductKey(string path) : base(StringComparer.OrdinalIgnoreCase) { Path = path; }
        internal ProductKey(string path, ProductKey source) : base(source, StringComparer.OrdinalIgnoreCase) { Path = path; }
        internal bool Same(ProductKey other)
        {
            return other != null && other.Count == Count &&
                this.All(x => other.ContainsKey(x.Key) && Object.Equals(x.Value, other[x.Key]));
        }
    }

    internal interface IProductRegistry
    {
        bool MachineConflict();
        ProductKey Read(string path);
        void Create(ProductKey key);
        void Delete(ProductKey key);
    }

    internal static class Registration
    {
        internal const string Id = "{055B0F36-1EF3-4158-810B-11EBECE63B25}";
        internal const string ProgId = "FormulaWeave.WordAddin";
        internal const string Prog = @"Software\Classes\" + ProgId;
        internal const string Cls = @"Software\Classes\CLSID\" + Id;
        internal const string Server = Cls + @"\InprocServer32";
        internal const string PaneId = "{00ACF476-49C7-482B-8CB2-5B971C928A48}";
        internal const string PaneProgId = "FormulaWeave.EditorPane";
        internal const string PaneProg = @"Software\Classes\" + PaneProgId;
        internal const string PaneCls = @"Software\Classes\CLSID\" + PaneId;
        internal const string PaneServer = PaneCls + @"\InprocServer32";
        internal const string Addin = @"Software\Microsoft\Office\Word\Addins\" + ProgId;
        internal const string Arp = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\FormulaWeave";
        internal const string ShortcutHash = "FormulaWeaveShortcutSHA256";
        internal const string Marker = "FormulaWeavePackage";
        internal const string Identity = "FormulaWeave.Word, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null";
        internal const string Conflict = "Обнаружена другая или неполная регистрация FormulaWeave. " +
            "Удалите её исходным установщиком и повторите.";
        internal static readonly string[] Roots = { Prog, Cls, PaneProg, PaneCls, Addin, Arp };
        internal static readonly string[] Paths = { Prog, Prog + @"\CLSID", Cls, Cls + @"\ProgID",
            Server, Server + @"\1.0.0.0",
            PaneProg, PaneProg + @"\CLSID", PaneCls, PaneCls + @"\ProgID",
            PaneServer, PaneServer + @"\1.0.0.0", PaneCls + @"\Control", Addin, Arp };

        internal static ProductKey[] Describe(string app, Catalog catalog, string linkHash, int load)
        {
            string codebase = new Uri(Path.Combine(app, "FormulaWeave.Word.dll")).AbsoluteUri;
            string uninstaller = Path.Combine(app, "Uninstall.exe");
            var identity = new ProductKey(Server + @"\1.0.0.0") {
                { "Class", "FormulaWeave.Word.AddIn" }, { "Assembly", Identity },
                { "RuntimeVersion", "v4.0.30319" }, { "CodeBase", codebase }
            };
            var pane = new ProductKey(PaneServer + @"\1.0.0.0", identity);
            pane["Class"] = "FormulaWeave.Word.EditorPaneControl";
            return new[] {
                new ProductKey(Prog) { { Marker, codebase }, { "FormulaWeavePane", PaneId }, { "", "FormulaWeave" } },
                new ProductKey(Prog + @"\CLSID") { { "", Id } },
                new ProductKey(Cls) { { Marker, codebase }, { "", "FormulaWeave" } },
                new ProductKey(Cls + @"\ProgID") { { "", ProgId } },
                new ProductKey(Server, identity) { { "", "mscoree.dll" }, { "ThreadingModel", "Both" } },
                identity,
                new ProductKey(PaneProg) { { Marker, codebase }, { "", PaneProgId } },
                new ProductKey(PaneProg + @"\CLSID") { { "", PaneId } },
                new ProductKey(PaneCls) { { Marker, codebase }, { "", PaneProgId } },
                new ProductKey(PaneCls + @"\ProgID") { { "", PaneProgId } },
                new ProductKey(PaneServer, pane) { { "", "mscoree.dll" }, { "ThreadingModel", "Both" } },
                pane,
                new ProductKey(PaneCls + @"\Control"),
                new ProductKey(Addin) {
                    { Marker, codebase }, { "FriendlyName", "FormulaWeave" },
                    { "Description", "Редактор формул FormulaWeave" }, { "LoadBehavior", load }
                },
                new ProductKey(Arp) {
                    { Marker, codebase }, { "DisplayName", "FormulaWeave" },
                    { "DisplayVersion", catalog.Version.ToString() }, { "Publisher", "FormulaWeave" },
                    { "InstallLocation", app }, { "DisplayIcon", "\"" + uninstaller + "\",0" },
                    { "UninstallString", "\"" + uninstaller + "\" --remove" },
                    { "NoModify", 1 }, { "NoRepair", 1 }, { "FormulaWeaveCatalogSHA256", catalog.Digest },
                    { ShortcutHash, linkHash }
                }
            };
        }
    }

    internal sealed class UserRegistry : IProductRegistry
    {
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int RegCreateKeyExW(SafeRegistryHandle parent, string subkey, uint reserved,
            IntPtr className, uint options, int access, IntPtr security, out SafeRegistryHandle handle, out uint disposition);

        public bool MachineConflict()
        {
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            {
                foreach (string path in Registration.Roots)
                    using (var key = machine.OpenSubKey(path, false))
                        if (key != null) return true;
            }
            return false;
        }

        private static RegistryKey CurrentUser()
        {
            return RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64);
        }

        private static void Guard(string path)
        {
            if (!Registration.Paths.Contains(path)) throw new Refusal(Registration.Conflict);
        }

        public ProductKey Read(string path)
        {
            Guard(path);
            using (var user = CurrentUser())
            using (var key = user.OpenSubKey(path, false))
            {
                if (key == null) return null;
                if (key.GetSubKeyNames().Any(x => !Registration.Paths.Contains(path + "\\" + x, StringComparer.OrdinalIgnoreCase)))
                    throw new Refusal(Registration.Conflict);
                var result = new ProductKey(path);
                foreach (var name in key.GetValueNames())
                {
                    RegistryValueKind kind = key.GetValueKind(name);
                    if (kind != RegistryValueKind.String && kind != RegistryValueKind.DWord)
                        throw new Refusal(Registration.Conflict);
                    result.Add(name, key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames));
                }
                return result;
            }
        }

        public void Create(ProductKey key)
        {
            if (Read(key.Path) != null) throw new Refusal(Registration.Conflict);
            // CreateSubKey can open an existing key. Use the creation disposition
            // to ensure a concurrent empty registration never becomes ours.
            const uint CreatedNewKey = 1;
            const int Access = (int)(RegistryRights.ReadKey | RegistryRights.WriteKey) | (int)RegistryView.Registry64;
            var written = new ProductKey(key.Path);
            using (var user = CurrentUser())
            {
                SafeRegistryHandle handle;
                uint disposition;
                int error = RegCreateKeyExW(user.Handle, key.Path, 0, IntPtr.Zero, 0, Access,
                    IntPtr.Zero, out handle, out disposition);
                using (handle)
                {
                    if (error == 5) throw new UnauthorizedAccessException();
                    if (error != 0) throw new Win32Exception(error);
                    if (disposition != CreatedNewKey) throw new Refusal(Registration.Conflict);
                    try
                    {
                        using (var target = RegistryKey.FromHandle(handle, RegistryView.Registry64))
                        {
                            if (target.ValueCount != 0 || target.SubKeyCount != 0) throw new Refusal(Registration.Conflict);
                            foreach (var entry in key)
                            {
                                target.SetValue(entry.Key, entry.Value,
                                    entry.Value is int ? RegistryValueKind.DWord : RegistryValueKind.String);
                                written.Add(entry.Key, entry.Value);
                            }
                        }
                    }
                    catch
                    {
                        // Delete checks the exact set of values we completed and
                        // refuses changed keys or keys with surviving children.
                        try { if (Read(key.Path) != null) Delete(written); }
                        catch (Exception)
                        {
                            throw new Refusal("Не удалось восстановить регистрацию FormulaWeave. " +
                                "Проверьте её перед запуском Word.", 6);
                        }
                        throw;
                    }
                }
            }
        }

        public void Delete(ProductKey key)
        {
            if (!key.Same(Read(key.Path))) throw new Refusal(Registration.Conflict);
            using (var user = CurrentUser()) user.DeleteSubKey(key.Path, true);
        }
    }
}
