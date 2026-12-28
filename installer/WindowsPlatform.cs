using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

namespace FormulaWeave.Setup
{
    internal sealed class WindowsPlatform : IPlatform
    {
        internal static Layout Current()
        {
            return new Layout(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData, Environment.SpecialFolderOption.DoNotVerify),
                Environment.GetFolderPath(Environment.SpecialFolder.Programs, Environment.SpecialFolderOption.DoNotVerify));
        }

        public void RequireWordClosed()
        {
            var processes = Process.GetProcessesByName("WINWORD");
            foreach (var process in processes) process.Dispose();
            if (processes.Length > 0) throw new Refusal(
                "Сохраните документы и полностью закройте Word. Затем нажмите «Повторить».", 2);
        }

        private static bool IsWord64(string path)
        {
            if (String.IsNullOrWhiteSpace(path)) return false;
            path = path.Trim('"');
            if (!String.Equals(Path.GetFileName(path), "WINWORD.EXE", StringComparison.OrdinalIgnoreCase) ||
                path.Length < 4 || path[1] != ':' || path[2] != '\\' || !File.Exists(path)) return false;
            using (var file = new BinaryReader(new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)))
            {
                if (file.BaseStream.Length < 64 || file.ReadUInt16() != 0x5A4D) return false;
                file.BaseStream.Position = 60;
                int offset = file.ReadInt32();
                if (offset < 64 || offset > file.BaseStream.Length - 6) return false;
                file.BaseStream.Position = offset;
                return file.ReadUInt32() == 0x4550 && file.ReadUInt16() == 0x8664;
            }
        }

        private static bool HasWord()
        {
            foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
            using (var parent = RegistryKey.OpenBaseKey(hive, RegistryView.Registry64))
            using (var key = parent.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE", false))
            {
                if (key == null) continue;
                string path = key.GetValue("") as string;
                if (!String.IsNullOrEmpty(path)) return IsWord64(path);
            }
            return IsWord64(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                @"Microsoft Office\root\Office16\WINWORD.EXE"));
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern IntPtr LoadLibraryExW(string path, IntPtr file, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true)]
        private static extern IntPtr GetProcAddress(IntPtr library, string name);
        [DllImport("kernel32.dll", ExactSpelling = true)]
        private static extern bool FreeLibrary(IntPtr library);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int GetVersion(IntPtr folder, out IntPtr result);

        private static bool HasWebView(string staging)
        {
            string loader = Path.Combine(staging, "WebView2Loader.dll");
            SafePath.Require(loader, false);
            const uint SearchSystem32 = 0x800;
            var library = LoadLibraryExW(loader, IntPtr.Zero, SearchSystem32);
            if (library == IntPtr.Zero)
            {
                var failure = new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                if (Engine.Denied(failure)) throw failure;
                return false;
            }
            IntPtr result = IntPtr.Zero;
            try
            {
                var function = GetProcAddress(library, "GetAvailableCoreWebView2BrowserVersionString");
                if (function == IntPtr.Zero) return false;
                var get = (GetVersion)Marshal.GetDelegateForFunctionPointer(function, typeof(GetVersion));
                return get(IntPtr.Zero, out result) >= 0 && result != IntPtr.Zero &&
                    !String.IsNullOrWhiteSpace(Marshal.PtrToStringUni(result));
            }
            finally
            {
                if (result != IntPtr.Zero) Marshal.FreeCoTaskMem(result);
                FreeLibrary(library);
            }
        }

        public void RequireRuntime(string staging)
        {
            if (!Environment.Is64BitOperatingSystem || Environment.OSVersion.Version.Build < 22000)
                throw new Refusal("Для надстройки нужна Windows 11 x64.", 4);
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var net = machine.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full", false))
            {
                if (net == null || Convert.ToInt32(net.GetValue("Release", 0)) < 528040)
                    throw new Refusal("Для надстройки нужен .NET Framework 4.8 или новее.", 4);
            }
            if (!HasWord()) throw new Refusal("На этом компьютере не найден настольный Word для Windows (64 бита).", 4);
            if (!HasWebView(staging)) throw new Refusal(
                "Не найден Microsoft Edge WebView2 Runtime. Установите его с сайта Microsoft или обратитесь к администратору.", 4);
        }

        [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLink { }

        [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
        private interface IShellLinkW
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int length, IntPtr data, uint flags);
            void GetIDList(out IntPtr list);
            void SetIDList(IntPtr list);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int length);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder folder, int length);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string folder);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int length);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
            void GetHotkey(out short key);
            void SetHotkey(short key);
            void GetShowCmd(out int command);
            void SetShowCmd(int command);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder icon, int length, out int index);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string icon, int index);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, int reserved);
            void Resolve(IntPtr window, int flags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
        }

        public void WriteShortcut(string destination, string app)
        {
            string page = Path.Combine(app, @"web\index.html");
            SafePath.Require(page, false);
            var shortcut = (IShellLinkW)new ShellLink();
            try
            {
                shortcut.SetPath(page);
                shortcut.SetDescription("Открыть редактор формул FormulaWeave в браузере");
                shortcut.SetWorkingDirectory(Path.GetDirectoryName(page));
                shortcut.SetIconLocation(Path.Combine(app, "Uninstall.exe"), 0);
                SafePath.Fresh(destination, false);
                ((IPersistFile)shortcut).Save(destination, true);
            }
            finally { Marshal.FinalReleaseComObject(shortcut); }
        }
    }
}
