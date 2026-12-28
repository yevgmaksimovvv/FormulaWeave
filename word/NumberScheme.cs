using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

namespace FormulaWeave.Word
{
    // All field instructions originate here. A field carries its own source
    // level and display alignment across saves, even in an inline-only file.
    internal sealed class NumberScheme
    {
        internal const string Default = "continuous.dot.right";
        internal readonly string Key;
        internal readonly int Level, Alignment;
        private readonly string separator;

        private NumberScheme(string key)
        {
            Key = key;
            Level = key[0] == 'h' ? key[1] - '0' : 0;
            Alignment = key.EndsWith(".left", StringComparison.Ordinal) ? 0 : 2;
            separator = key.Contains(".dot.") ? "." : "-";
        }

        internal static NumberScheme Parse(string key)
        {
            BatchRules.Require(Regex.IsMatch(key ?? "", @"\A(?:continuous\.dot|h[12]\.(?:dot|dash))\.(?:right|left)\z"), BatchRules.Invalid);
            return new NumberScheme(key);
        }

        internal static NumberScheme FromCode(string instruction)
        {
            string code = (instruction ?? "").Trim(' ');
            if (code == "SEQ FormulaWeave") return Parse(Default);
            if (code == "SEQ FormulaWeaveLeft") return Parse("continuous.dot.left");
            var m = Regex.Match(code, @"\ASEQ FormulaWeaveH([12])([LR]) \\r ([1-9][0-9]{0,2}) \\# ""'([1-9][0-9]{0,5})([.-])'0""\z");
            BatchRules.Require(m.Success && Int32.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture) <= 512 &&
                Int32.Parse(m.Groups[4].Value, CultureInfo.InvariantCulture) <= 500000, NumberBook.Invalid);
            return Parse("h" + m.Groups[1].Value + (m.Groups[5].Value == "." ? ".dot." : ".dash.") +
                (m.Groups[2].Value == "L" ? "left" : "right"));
        }

        private string Prefix(int chapter)
        {
            if (Level == 0) return "";
            BatchRules.Require(chapter > 0 && chapter <= 500000, NumberBook.Invalid);
            return chapter.ToString(CultureInfo.InvariantCulture) + separator;
        }

        internal string Label(int chapter, int index)
        {
            BatchRules.Require(index > 0 && index <= 512, NumberBook.Invalid);
            return Prefix(chapter) + index.ToString(CultureInfo.InvariantCulture);
        }

        internal string Sequence
        {
            get
            {
                if (Level == 0) return Alignment == 0 ? "FormulaWeaveLeft" : "FormulaWeave";
                return "FormulaWeaveH" + Level + (Alignment == 0 ? "L" : "R");
            }
        }

        internal static readonly string[] Keys = {
            "continuous.dot.right", "continuous.dot.left",
            "h1.dot.left", "h1.dot.right", "h1.dash.left", "h1.dash.right",
            "h2.dot.left", "h2.dot.right", "h2.dash.left", "h2.dash.right"
        };

        internal string Code(int chapter, int index)
        {
            BatchRules.Require(index > 0 && index <= 512, NumberBook.Invalid);
            if (Level == 0) return "SEQ " + Sequence;
            // The chapter prefix is literal even when the locale uses a decimal comma.
            return "SEQ " + Sequence + @" \r " +
                index.ToString(CultureInfo.InvariantCulture) + " \\# \"'" + Prefix(chapter) + "'0\"";
        }
    }

    internal sealed class NumberPlan
    {
        internal readonly NumberScheme Scheme;
        internal readonly Dictionary<string, string> Labels = new Dictionary<string, string>();
        internal readonly Dictionary<string, string> Codes = new Dictionary<string, string>();
        internal readonly string Error = "";

        // The empty key denotes a pending insertion, before a bookmark exists.
        internal NumberPlan(NumberScheme scheme, BatchSource source, NumberMark[] equations, BatchEntry insert = null)
        {
            Scheme = scheme;
            var targets = equations.ToDictionary(m => m.Ordinal, m => m.Name);
            if (insert != null) targets.Add(insert.Ordinal, "");
            int last = -1, index = 0;
            foreach (var item in source.Items)
            {
                string key;
                if (!targets.TryGetValue(item.Ordinal, out key)) continue;
                int chapter = scheme.Level == 1 ? item.Chapter1 : scheme.Level == 2 ? item.Chapter2 : 0;
                if (chapter == 0 && scheme.Level != 0)
                {
                    Error = "Не удалось определить главу для формулы в абзаце " + item.Paragraph +
                        ". Проверьте заголовок или выберите сквозную нумерацию.";
                    return;
                }
                if (chapter != last) index = 0;
                last = chapter;
                Labels.Add(key, scheme.Label(chapter, ++index));
                Codes.Add(key, scheme.Code(chapter, index));
            }
        }
    }
}
