using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;

namespace FormulaWeave.Word
{
    // Revoke on the calling thread, even if releasing the old panes has to
    // wait for the Word STA. A new connection always has a distinct identity.
    internal sealed class PaneSlot<T> where T : class
    {
        private T current;
        internal T Current { get { return Volatile.Read(ref current); } }
        internal void Connect(T owner)
        {
            if (Interlocked.CompareExchange(ref current, owner, null) != null)
                throw new InvalidOperationException();
        }
        internal T Revoke() { return Interlocked.Exchange(ref current, null); }
        internal Func<bool> Bind(T owner) { return () => owner != null && ReferenceEquals(Current, owner); }
    }

    // One entry per native window. A reused HWND is never sufficient identity.
    internal interface IWindowPane : IDisposable
    {
        int Hwnd { get; }
        object Window { get; }
        object Document { get; }
        bool Alive { get; }
        bool Eligible { get; }
        void InvalidateTarget();
    }

    internal sealed class PaneSet<T> : IDisposable where T : class, IWindowPane
    {
        private readonly Dictionary<int, T> entries = new Dictionary<int, T>();
        private T current;
        private bool closed;
        internal int Count { get { return entries.Count; } }

        internal T Find(int hwnd, object window, object document)
        {
            T found;
            if (closed || !entries.TryGetValue(hwnd, out found)) return null;
            if (found.Alive && ReferenceEquals(found.Window, window) &&
                ReferenceEquals(found.Document, document)) return found;
            Remove(found);
            return null;
        }

        internal void Add(T pane)
        {
            if (closed || entries.ContainsKey(pane.Hwnd))
            {
                pane.Dispose();
                throw new InvalidOperationException();
            }
            entries.Add(pane.Hwnd, pane);
        }

        internal void Refresh()
        {
            foreach (var pane in entries.Values.ToArray())
                if (!pane.Alive) Remove(pane);
            var active = entries.Values.FirstOrDefault(x => x.Eligible);
            if (current != active)
            {
                if (current != null) current.InvalidateTarget();
                current = active;
            }
        }

        private void Remove(T pane)
        {
            entries.Remove(pane.Hwnd);
            if (current == pane) current = null;
            pane.Dispose();
        }

        public void Dispose()
        {
            closed = true;
            foreach (var pane in entries.Values.ToArray()) Remove(pane);
        }
    }

    // Only the synthetic fixture can pass from v1 into WordSession.
    internal sealed class FixtureSession : IWordSession
    {
        private readonly IWordSession inner;
        internal FixtureSession(IWordSession inner) { this.inner = inner; }

        internal static string Formula(int digit)
        {
            return "<m:oMath xmlns:m=\"" + EquationXml.M + "\"><m:r><m:t>x+" + digit + "</m:t></m:r></m:oMath>";
        }

        private static bool Matches(Target target, int digit)
        {
            return target.Kind == "equation" &&
                EquationXml.ContentKey(target.Value) == EquationXml.ContentKey(Formula(digit));
        }

        public Target Capture()
        {
            var result = inner.Capture();
            if (!Matches(result, 1) && !Matches(result, 2)) throw new UserError(Bridge.Changed);
            return result;
        }

        public Target Insert(Target target, string package)
        {
            if (!Matches(target, 1) || EquationXml.ContentKey(EquationXml.Extract(package)) !=
                EquationXml.ContentKey(Formula(2))) throw new UserError(Bridge.Changed);
            return inner.Insert(target, package);
        }
    }
}
