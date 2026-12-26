using System;
using System.Collections.Generic;
using System.IO;

namespace FormulaWeave.Word
{
    internal static class DocsVocabulary
    {
        // Регистр различает π и Π, → и ⇒. Поиск по префиксу недопустим.
        private static readonly HashSet<string> Leaves = Words(
            "alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi " +
            "rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega " +
            "ne leq geq approx equiv pm mp times div cdot in cup cap subset subseteq notin rightarrow Rightarrow " +
            "leftarrow leftrightarrow forall exists wedge vee neg infty partial nabla hbar cdots ldots circ ast " +
            "sin cos tan cot arcsin arccos arctan sinh cosh tanh ln log exp");
        private static readonly HashSet<string> Accents = Words("hat vec dot ddot tilde overline underline");
        private static readonly HashSet<string> Latex = Words("neq le ge to land lor frac sqrt sum prod int oint lim min max");

        private static HashSet<string> Words(string values)
        {
            return new HashSet<string>(values.Split(' '), StringComparer.Ordinal);
        }

        internal static int Arguments(string command)
        {
            if (String.IsNullOrEmpty(command) || command[0] != '\\') throw new InvalidDataException();
            string name = command.Substring(1);
            if (Leaves.Contains(name)) return 0;
            if (Accents.Contains(name)) return 1;
            switch (name)
            {
                case "sqrt": case "mina": case "maxa": case "text": case "boldsymbol":
                case "rbracelr": case "sbracelr": case "bracelr": case "abs": return 1;
                case "frac": case "rootof": case "subscript": case "superscript": case "binomab":
                case "limab": case "sumab": case "prodab": case "intab": case "ointab": return 2;
                case "subsuperscript": return 3;
                default: throw new InvalidDataException();
            }
        }

        internal static bool OptionalBounds(string command)
        {
            return command == "\\sumab" || command == "\\prodab" || command == "\\intab" ||
                command == "\\ointab" || command == "\\mina" || command == "\\maxa";
        }

        internal static bool PlainText(string text, int start, int end)
        {
            bool content = false, slash = false;
            for (int i = start; i < end; i++)
            {
                if (text[i] == ' ') continue;
                if (text[i] == '/' && content && !slash)
                {
                    slash = true;
                    content = false;
                    continue;
                }
                if (!Char.IsLetter(text, i) && !(text[i] >= '0' && text[i] <= '9')) return false;
                if (Char.IsSurrogatePair(text, i)) i++;
                content = true;
            }
            return content;
        }

        private static bool Fence(string value, ref int index, int end, bool open, Stack<string> stack)
        {
            if (index >= end) return false;
            string delimiter = value[index++].ToString();
            if (delimiter == "\\")
            {
                if (index >= end || (value[index] != '{' && value[index] != '}')) return false;
                delimiter += value[index++];
            }
            if (!open) return stack.Count != 0 && stack.Pop() == "\\right" + delimiter;
            if (index + 6 <= end && String.CompareOrdinal(value, index, "\\right", 0, 6) == 0 &&
                (index + 6 == end || !Letter(value[index + 6]))) return false;
            switch (delimiter)
            {
                case "(": stack.Push("\\right)"); break;
                case "[": stack.Push("\\right]"); break;
                case "|": stack.Push("\\right|"); break;
                case "\\{": stack.Push("\\right\\}"); break;
                default: return false;
            }
            return true;
        }

        private static bool Letter(char c)
        {
            return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z';
        }

        private static bool HasLimit(string value, int index, int end)
        {
            if (index + 2 >= end || value[index] != '_' || value[index + 1] != '{') return false;
            int start = index + 2;
            for (int i = start; i < end && value[i] != '}'; i++)
            {
                if (value[i] != '\\') continue;
                int next = i + 1;
                while (next < end && Letter(value[next])) next++;
                string token = value.Substring(i + 1, next - i - 1);
                if (token == "to" || token == "rightarrow")
                    return i > start && next < end && value[next] != '}';
            }
            return false;
        }

        internal static bool SafeLatex(string value)
        {
            if (String.IsNullOrEmpty(value) || value.Length < 5 || value.Length > 131072 ||
                !value.StartsWith("\\(", StringComparison.Ordinal) || !value.EndsWith("\\)", StringComparison.Ordinal)) return false;
            var stack = new Stack<string>();
            bool content = false;
            int end = value.Length - 2, i = 2;
            while (i < end)
            {
                if (stack.Count > 128) return false;
                char c = value[i++];
                if (c == '\\')
                {
                    if (i < end && value[i] == ',') { i++; continue; }
                    int start = i;
                    while (i < end && Letter(value[i])) i++;
                    if (start == i || i - start > 32) return false;
                    string name = value.Substring(start, i - start);
                    if (name == "lim" && !HasLimit(value, i, end)) return false;
                    if (name == "left" || name == "right")
                    {
                        if (!Fence(value, ref i, end, name == "left", stack)) return false;
                        continue;
                    }
                    if (name == "text")
                    {
                        if (i >= end || value[i++] != '{') return false;
                        int finish = value.IndexOf('}', i);
                        if (finish < 0 || !PlainText(value, i, finish)) return false;
                        i = finish + 1;
                    }
                    else if (!Leaves.Contains(name) && !Accents.Contains(name) && !Latex.Contains(name)) return false;
                    content = true;
                }
                else if (c == '{' || c == '(' || c == '[')
                {
                    if (c == '{')
                    {
                        int j = i;
                        while (j < end && value[j] == ' ') j++;
                        if (j == end || value[j] == '}') return false;
                    }
                    stack.Push(c == '{' ? "}" : c == '(' ? ")" : "]");
                }
                else if (c == '}' || c == ')' || c == ']')
                {
                    if (stack.Count == 0 || stack.Pop() != c.ToString()) return false;
                }
                else if (Char.IsLetterOrDigit(value, i - 1))
                {
                    if (Char.IsSurrogatePair(value, i - 1)) i++;
                    content = true;
                }
                else if (" +-−=*/,.^_:<>|'".IndexOf(c) < 0) return false;
            }
            return content && stack.Count == 0;
        }
    }
}
