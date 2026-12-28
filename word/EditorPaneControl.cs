#if !PANE_PROOF
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace FormulaWeave.Word
{
    [ComVisible(true), Guid("00ACF476-49C7-482B-8CB2-5B971C928A48"), ProgId("FormulaWeave.EditorPane")]
    [ClassInterface(ClassInterfaceType.AutoDispatch)]
    public sealed class EditorPaneControl : UserControl
    {
        private EditorSurface surface;
        private Func<bool> current;
        private bool changing;

        public EditorPaneControl()
        {
            AutoScaleMode = AutoScaleMode.Dpi;
        }

        internal void Start(object application, object window, Func<bool> active)
        {
            if (IsDisposed || Disposing || changing || active == null)
                throw new InvalidOperationException();
            changing = true;
            try
            {
                var old = surface;
                if (old != null && !old.IsDisposed && !old.Failed && old.Matches(application, window)
                    && old == surface)
                {
                    current = active;
                    return;
                }
                Revoke();
                if (IsDisposed || Disposing) throw new ObjectDisposedException("EditorPaneControl");
                EditorSurface next = null;
                next = new EditorSurface(application, window,
                    () => surface == next && current != null && current(), true);
                if (IsDisposed || Disposing)
                {
                    next.Dispose();
                    throw new ObjectDisposedException("EditorPaneControl");
                }
                current = active;
                surface = next;
                Controls.Add(next);
                next.Start();
            }
            catch
            {
                Revoke();
                throw;
            }
            finally { changing = false; }
        }

        internal void InvalidateTarget()
        {
            if (surface != null) surface.ResetTools();
        }

        internal void Revoke()
        {
            var old = surface;
            surface = null;
            current = null;
            if (old != null) old.Dispose();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) Revoke();
            base.Dispose(disposing);
        }
    }
}
#endif
