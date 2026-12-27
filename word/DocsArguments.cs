using System;
using System.Collections.Generic;
using System.Linq;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    internal static partial class EquationXml
    {
        // Для копирования проверяем OMML, извлечённый из Word. Для вставки —
        // проверенный OMML из локального конвертера. Соседство указывает на
        // риск разрыва связи, но не задаёт границы нового аргумента.
        internal static string DocsArgumentAdvice(string omml)
        {
            var math = Parse(omml, Limit).Root;
            Require(math.Name == M + "oMath");
            bool sum = false, product = false, integral = false, function = false;
            foreach (var node in math.Descendants())
            {
                if (node.Name != M + "func" && node.Name != M + "nary") continue;
                if (!node.Elements(M + "e").Elements().Any(VisiblePart) &&
                    !node.ElementsAfterSelf().Any(VisiblePart)) continue;
                if (node.Name == M + "func") { function = true; continue; }
                switch (Property(node.Element(M + "naryPr"), M + "chr", "∫"))
                {
                    case "∑": sum = true; break;
                    case "∏": product = true; break;
                    case "∫": case "∮": integral = true; break;
                }
            }

            var scopes = new List<string>();
            if (sum) scopes.Add("слагаемого под знаком суммы");
            if (product) scopes.Add("множителя под знаком произведения");
            if (integral) scopes.Add("подынтегрального выражения");
            bool operators = scopes.Count != 0;
            if (function) scopes.Add("аргумента функции");
            if (scopes.Count == 0) return null;
            string subject = function && operators ? "Знак оператора и имя функции могут" :
                function ? "Имя функции может" : "Знак оператора может";
            string last = scopes.Last();
            scopes.RemoveAt(scopes.Count - 1);
            return subject + " храниться отдельно от выражения. Сверьте границы " +
                (scopes.Count == 0 ? "" : String.Join(", ", scopes) + " и ") + last + ".";
        }
    }
}
