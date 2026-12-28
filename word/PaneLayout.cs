#if !PANE_PROOF
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace FormulaWeave.Word
{
    internal static class PaneLayout
    {
        private const int Right = 2, Left = 0;
        private const string Settings = @"Software\FormulaWeave\WordEditor";
        [StructLayout(LayoutKind.Sequential)]
        private struct Bounds { internal int Left, Top, Right, Bottom; }
        [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out Bounds bounds);

        // Office measures width in points. Keep at least half the available
        // area for the document and ignore invalid persisted values.
        internal static int Width(int requested, int availablePixels, int dpi)
        {
            if (dpi < 48 || dpi > 960) dpi = 96;
            if (requested < 120 || requested > 1600) requested = 330;
            int available = (int)(Math.Max(1L, availablePixels) * 72 / dpi / 2);
            return Math.Max(1, Math.Min(requested, Math.Min(720, available)));
        }

        internal static int Side(int requested)
        {
            return requested == Left ? Left : Right;
        }

        private static int Fit(int requested, int window)
        {
            var handle = new IntPtr(window);
            var usable = Screen.FromHandle(handle).WorkingArea.Width;
            Bounds bounds;
            if (GetClientRect(handle, out bounds) && bounds.Right > bounds.Left)
                usable = Math.Min(usable, bounds.Right - bounds.Left);
            return Width(requested, usable, (int)GetDpiForWindow(handle));
        }

        private static void Position(object pane, int hwnd, int side, int width)
        {
            dynamic host = pane;
            // Do not float the editor into another window. Side changes
            // are explicit and use the same pane and browser.
            host.DockPositionRestrict = 0;
            try
            {
                host.DockPosition = Side(side);
                host.Width = Fit(width, hwnd);
            }
            finally { host.DockPositionRestrict = 1; }
        }

        internal static void Restore(object pane, int hwnd)
        {
            int side = Right, width = 330;
            try
            {
                using (var settings = Registry.CurrentUser.OpenSubKey(Settings))
                {
                    if (settings != null)
                    {
                        object savedSide = settings.GetValue("Side"), savedWidth = settings.GetValue("Width");
                        if (savedSide is int) side = (int)savedSide;
                        if (savedWidth is int) width = (int)savedWidth;
                    }
                }
            }
            catch (Exception error) { HostTrace.Record("pane-settings-read", error); }
            Position(pane, hwnd, side, width);
        }

        internal static void Refit(object pane, int hwnd)
        {
            dynamic host = pane;
            int width = (int)host.Width;
            int next = Fit(width, hwnd);
            if (next != width) host.Width = next;
        }

        internal static void Switch(object pane, int hwnd)
        {
            dynamic host = pane;
            Position(pane, hwnd, (int)host.DockPosition == Right ? Left : Right, (int)host.Width);
        }

        internal static void Remember(object pane, int hwnd)
        {
            dynamic host = pane;
            int side = (int)host.DockPosition;
            if (side != Right && side != Left) return;
            int width = (int)host.Width;
            if (width < 120 || width > 1600) return;
            try
            {
                using (var settings = Registry.CurrentUser.CreateSubKey(Settings))
                {
                    settings.SetValue("Width", width, RegistryValueKind.DWord);
                    settings.SetValue("Side", side, RegistryValueKind.DWord);
                }
            }
            catch (Exception error) { HostTrace.Record("pane-settings-write", error); }
        }
    }
}
#endif
