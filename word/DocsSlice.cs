using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Xml;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    // Только поток JSON и фиксированные поля. Не создаём объекты CLR по типу
    // из входных данных. Остальные ветви пропускаем целиком, не сохраняя значений.
    internal static class ClipJson
    {
        private static readonly HashSet<string> Fields = new HashSet<string> {
            "data", "resolved", "dsl_spacers", "dsl_styleslices", "stsl_type", "stsl_styles", "eqfs_c"
        };
        private static readonly HashSet<string> Reply = new HashSet<string> { "id", "kind", "token", "value" };
        private static readonly Encoding Utf8 = new UTF8Encoding(false, true);

        internal static void Require(bool valid)
        {
            if (!valid) throw new InvalidDataException();
        }

        internal static XElement Parse(string json, bool reply = false)
        {
            int limit = reply ? 1024 * 1024 : 512 * 1024;
            Require(!String.IsNullOrEmpty(json) && json.Length <= limit);
            var quota = new XmlDictionaryReaderQuotas {
                MaxDepth = reply ? 3 : 64, MaxArrayLength = 4096,
                MaxStringContentLength = limit, MaxNameTableCharCount = 32768
            };
            using (var reader = JsonReaderWriterFactory.CreateJsonReader(Utf8.GetBytes(json), quota))
            {
                Require(reader.Read() && reader.GetAttribute("type") == "object");
                int remaining = reply ? 5 : 32768;
                XElement root = Read(reader, reply, ref remaining);
                Require(reader.EOF);
                return root;
            }
        }

        private static XElement Read(XmlReader reader, bool reply, ref int remaining)
        {
            Require(--remaining >= 0 && reader.GetAttribute("__type") == null);
            string type = reader.GetAttribute("type");
            var result = new XElement(reader.LocalName, new XAttribute("type", type));
            if (type == "string" || type == "null")
            {
                result.Value = reader.ReadElementContentAsString();
                return result;
            }
            if (type != "object" && type != "array")
            {
                reader.Skip();
                return result;
            }
            bool empty = reader.IsEmptyElement;
            reader.ReadStartElement();
            if (empty) return result;
            var seen = type == "object" ? new HashSet<string>() : null;
            while (reader.NodeType == XmlNodeType.Element)
            {
                string key = reader.LocalName;
                if (seen != null)
                {
                    // При экранировании части имени JSON-ридер переносит ключ
                    // в атрибут item. Не допускаем второй вариант того же поля.
                    if (reader.NamespaceURI == "item") key = reader.GetAttribute("item");
                    bool allowed = (reply ? Reply : Fields).Contains(key);
                    if (!allowed)
                    {
                        Require(!reply);
                        reader.Skip();
                        continue;
                    }
                    Require(reader.NamespaceURI == "" && seen.Add(key));
                }
                else Require(key == "item" && reader.NamespaceURI == "" && !reply);
                if (reply) Require(reader.GetAttribute("type") == "string");
                result.Add(Read(reader, reply, ref remaining));
            }
            reader.ReadEndElement();
            return result;
        }

        internal static XElement Field(XElement parent, string name, string type)
        {
            Require((string)parent.Attribute("type") == "object");
            var child = parent.Element(name);
            Require(child != null && (string)child.Attribute("type") == type);
            return child;
        }
    }

    // До отмены штатной вставки проверяем границы и синтаксис. Ядро повторно
    // проверит позиции и само построит дерево. Формат Google не записывается.
    internal sealed class DocsSlice
    {
        internal readonly string Spacers;
        internal readonly List<object[]> Commands = new List<object[]>();
        private readonly Dictionary<int, string> labels = new Dictionary<int, string>();
        private int index = 1;

        private DocsSlice(string spacers) { Spacers = spacers; }

        internal static DocsSlice Read(string payload, out bool structured)
        {
            structured = false;
            var outer = ClipJson.Parse(payload);
            var data = ClipJson.Parse(ClipJson.Field(outer, "data", "string").Value);
            var part = ClipJson.Field(data, "resolved", "object");
            string text = ClipJson.Field(part, "dsl_spacers", "string").Value;
            if (text.IndexOfAny(new[] { '\x19', '\x1a', '\x1b', '\x1d', '\x1e', '\x1f' }) < 0) return null;
            // Ровно одна формула с маркером функции, без соседнего абзаца.
            // Её текстовый вариант в Word потерял бы вложенность аргументов.
            structured = text.Length >= 3 && text[0] == '\x1a' && text[text.Length - 1] == '\x1e' &&
                text.LastIndexOf('\x1a') == 0 && text.IndexOf('\x1e') == text.Length - 1 &&
                text.IndexOfAny(new[] { '\n', '\r' }) < 0 && text.IndexOfAny(new[] { '\x19', '\x1f' }) > 0;
            ClipJson.Require(text.Length >= 3 && text.Length <= 4096 && text[0] == '\x1a' && text[text.Length - 1] == '\x1e');
            var slices = ClipJson.Field(part, "dsl_styleslices", "array").Elements();
            XElement styles = null;
            int count = 0;
            foreach (var slice in slices)
            {
                ClipJson.Require(++count <= 128);
                if (ClipJson.Field(slice, "stsl_type", "string").Value != "equation_function") continue;
                ClipJson.Require(styles == null);
                styles = ClipJson.Field(slice, "stsl_styles", "array");
            }
            ClipJson.Require(styles != null);
            var formula = new DocsSlice(text);
            int i = 0;
            foreach (var style in styles.Elements())
            {
                ClipJson.Require(i < text.Length);
                if ((string)style.Attribute("type") != "null")
                {
                    ClipJson.Require(formula.Commands.Count < 512 && (text[i] == '\x19' || text[i] == '\x1f'));
                    string name = ClipJson.Field(style, "eqfs_c", "string").Value;
                    ClipJson.Require(name.Length <= 32);
                    formula.labels.Add(i, name);
                    formula.Commands.Add(new object[] { i, name });
                }
                i++;
            }
            formula.Sequence('\x1e', 0);
            ClipJson.Require(formula.index == text.Length);
            return formula;
        }

        private static int Arguments(string command)
        {
            switch (command)
            {
                case "\\sqrt": return 1;
                case "\\frac": case "\\rootof": case "\\subscript": case "\\superscript":
                case "\\sumab": case "\\intab": return 2;
                case "\\subsuperscript": return 3;
                case "\\alpha": case "\\beta": case "\\theta": case "\\gamma":
                case "\\leq": case "\\sin": case "\\log": return 0;
                default: throw new InvalidDataException();
            }
        }

        private void Sequence(char end, int depth)
        {
            ClipJson.Require(depth <= 20);
            int start = index, brackets = 0;
            while (index < Spacers.Length && Spacers[index] != end)
            {
                char c = Spacers[index];
                if (c == '\x19' || c == '\x1f')
                {
                    string command;
                    ClipJson.Require(labels.TryGetValue(index++, out command));
                    int args = Arguments(command);
                    ClipJson.Require((c == '\x1f') == (args == 0));
                    for (int j = 0; j < args; j++) Sequence(j + 1 == args ? '\x1b' : '\x1d', depth + 1);
                }
                else
                {
                    ClipJson.Require(Char.IsLetter(Spacers, index) || c >= '0' && c <= '9' || "+-−=()".IndexOf(c) >= 0);
                    if (c == '(') brackets++;
                    if (c == ')') ClipJson.Require(--brackets >= 0);
                    index += Char.IsSurrogatePair(Spacers, index) ? 2 : 1;
                }
            }
            ClipJson.Require(index > start && brackets == 0 && index < Spacers.Length && Spacers[index] == end);
            index++;
        }
    }
}
