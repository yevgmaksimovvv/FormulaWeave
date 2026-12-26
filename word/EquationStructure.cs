using System;
using System.Diagnostics;
using System.Text;

namespace FormulaWeave.Word
{
    // Только структура OMath, без текста и WordOpenXML. Позиции дочерних
    // диапазонов считаются относительно их непосредственного родителя.
    internal sealed class EquationStructure
    {
        private const int MaxDepth = 24;
        private const int MaxItems = 1024;
        private const int MaxMilliseconds = 2000;
        private readonly StringBuilder key = new StringBuilder();
        private readonly Stopwatch elapsed = Stopwatch.StartNew();
        private int remaining = MaxItems;

        internal static string Read(object equation, int start, int end)
        {
            var shape = new EquationStructure();
            shape.Append(equation, start, end, 0);
            return shape.key.ToString();
        }

        private void Check(bool allowed)
        {
            if (!allowed || elapsed.ElapsedMilliseconds > MaxMilliseconds)
                throw new UserError("Не удалось надёжно сверить структуру уравнения Word. Вставка отменена.");
        }

        private void Append(object equation, int start, int end, int depth)
        {
            Check(depth <= MaxDepth && --remaining >= 0);
            dynamic functions = ((dynamic)equation).Functions;
            int count = (int)functions.Count;
            Check(count >= 0 && count <= remaining);
            key.Append('[').Append(count);
            for (int i = 1; i <= count; i++)
            {
                Check(--remaining >= 0);
                dynamic function = functions[i];
                int type = (int)function.Type;
                dynamic span = function.Range;
                int left = (int)span.Start, right = (int)span.End;
                Check(start <= left && left <= right && right <= end);
                key.Append(';').Append(type).Append(':').Append(left - start).Append(':').Append(right - start);
                // Дробь с чертой и без неё может иметь одинаковые аргументы,
                // позиции и текст Word. Проверяем вид дроби на каждом уровне.
                if (type == 7) key.Append('#').Append((int)function.Frac.Type);
                // Текстовые функции могут снова ссылаться на самих себя через Args.
                if (type == 20 || type == 21 || type == 22) continue;
                dynamic args = function.Args;
                int fields = (int)args.Count;
                Check(fields >= 0 && fields <= remaining);
                key.Append('/').Append(fields);
                for (int j = 1; j <= fields; j++)
                {
                    dynamic field = args[j];
                    dynamic bounds = field.Range;
                    int from = (int)bounds.Start, to = (int)bounds.End;
                    Check(left <= from && from <= to && to <= right && to - from < right - left);
                    key.Append('(').Append(from - left).Append(':').Append(to - left).Append(')');
                    Append((object)field, from, to, depth + 1);
                }
            }
            key.Append(']');
        }
    }
}
