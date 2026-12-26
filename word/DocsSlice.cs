using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Xml;
using System.Xml.Linq;

namespace FormulaWeave.Word
{
    // Только поток JSON и фиксированные поля. Не создаём объекты CLR по типу
    // из входных данных. В остальных ветвях проверяем только ключи, без значений.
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
            bool duplicate;
            var result = Project(json, reply, out duplicate);
            Require(!duplicate);
            return result;
        }

        internal static XElement Project(string json, bool reply, out bool duplicate)
        {
            duplicate = false;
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
                XElement root = Read(reader, reply, true, ref remaining, ref duplicate);
                Require(reader.EOF);
                return root;
            }
        }

        private static XElement Read(XmlReader reader, bool reply, bool keep, ref int remaining, ref bool duplicate)
        {
            Require(--remaining >= 0 && reader.GetAttribute("__type") == null);
            string type = reader.GetAttribute("type");
            if (!keep && type != "object" && type != "array")
            {
                reader.Skip();
                return null;
            }
            var result = keep ? new XElement(reader.LocalName, new XAttribute("type", type)) : null;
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
                bool retain = keep;
                if (seen != null)
                {
                    // JSON-ридер переносит экранированное имя в атрибут item.
                    // Сравниваем уже декодированные имена в пределах объекта.
                    if (reader.NamespaceURI == "item") key = reader.GetAttribute("item");
                    retain = keep && (reply ? Reply : Fields).Contains(key);
                    if (!seen.Add(key))
                    {
                        // Повторы в стилях не мешают узнать границы выделения.
                        // Для отказа их проверяем после чтения dsl_spacers.
                        Require(!reply);
                        duplicate = true;
                    }
                    Require(!reply || retain);
                    Require(!retain || reader.NamespaceURI == "" || !reply && reader.NamespaceURI == "item");
                }
                else Require(key == "item" && reader.NamespaceURI == "" && !reply);
                if (reply) Require(reader.GetAttribute("type") == "string");
                var child = Read(reader, reply, retain, ref remaining, ref duplicate);
                if (retain)
                {
                    if (seen != null) child.Name = key; // только имя из разрешённого набора
                    result.Add(child);
                }
            }
            reader.ReadEndElement();
            return result;
        }

        internal static XElement Field(XElement parent, string name, string type)
        {
            Require((string)parent.Attribute("type") == "object");
            var child = parent.Element(name);
            // При повторе data, resolved или dsl_spacers границы уже неоднозначны.
            // Нельзя выбирать первое или последнее из конкурирующих значений.
            Require(child != null && !child.ElementsAfterSelf(name).Any() && (string)child.Attribute("type") == type);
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

        internal string Reconstruction
        {
            get
            {
                string details = "";
                if (labels.ContainsValue("\\binomab"))
                    details += "Для биномиального коэффициента проверьте скобки и отсутствие дробной черты. ";
                if (labels.ContainsValue("\\boldsymbol")) details += "Проверьте жирное начертание. ";
                return details == "" ? null : "Оформление восстановлено по командам Google Документов. " +
                    details + "Отменить вставку можно сочетанием Ctrl+Z.";
            }
        }

        internal static DocsSlice Read(string payload, out bool structured)
        {
            structured = false;
            bool outerDuplicate, innerDuplicate;
            var outer = ClipJson.Project(payload, false, out outerDuplicate);
            var data = ClipJson.Project(ClipJson.Field(outer, "data", "string").Value, false, out innerDuplicate);
            var part = ClipJson.Field(data, "resolved", "object");
            string text = ClipJson.Field(part, "dsl_spacers", "string").Value;
            if (text.IndexOfAny(new[] { '\x19', '\x1a', '\x1b', '\x1d', '\x1e', '\x1f' }) < 0) return null;
            // Ровно одна формула с маркером функции, без соседнего абзаца.
            // Её текстовый вариант в Word потерял бы вложенность аргументов.
            bool single = text.Length >= 3 && text[0] == '\x1a' && text[text.Length - 1] == '\x1e' &&
                text.LastIndexOf('\x1a') == 0 && text.IndexOf('\x1e') == text.Length - 1 &&
                text.IndexOfAny(new[] { '\n', '\r' }) < 0;
            structured = single && (outerDuplicate || innerDuplicate || text.IndexOfAny(new[] { '\x19', '\x1f' }) > 0);
            ClipJson.Require(!outerDuplicate && !innerDuplicate);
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
            var labels = new Dictionary<int, string>();
            int i = 0;
            foreach (var style in styles.Elements())
            {
                ClipJson.Require(i < text.Length);
                if ((string)style.Attribute("type") != "null")
                {
                    ClipJson.Require(labels.Count < 512);
                    labels.Add(i, ClipJson.Field(style, "eqfs_c", "string").Value);
                }
                i++;
            }
            return Validate(text, labels);
        }

        internal static DocsSlice Validate(string text, Dictionary<int, string> labels)
        {
            ClipJson.Require(text != null && text.Length >= 3 && text.Length <= 4096 &&
                text[0] == '\x1a' && text[text.Length - 1] == '\x1e' && labels != null && labels.Count <= 512);
            var formula = new DocsSlice(text);
            foreach (var pair in labels)
            {
                int position = pair.Key;
                ClipJson.Require(position >= 0 && position < text.Length && (text[position] == '\x19' || text[position] == '\x1f'));
                ClipJson.Require(pair.Value != null && pair.Value.Length <= 32);
                formula.labels.Add(position, pair.Value);
                formula.Commands.Add(new object[] { position, pair.Value });
            }
            formula.Sequence('\x1e', 0, false);
            ClipJson.Require(formula.index == text.Length);
            return formula;
        }

        private void Sequence(char end, int depth, bool optional)
        {
            ClipJson.Require(depth <= 20);
            if (optional && index < Spacers.Length && Spacers[index] == end) { index++; return; }
            int start = index;
            var brackets = new Stack<char>();
            while (index < Spacers.Length && Spacers[index] != end)
            {
                char c = Spacers[index];
                if (c == '\x19' || c == '\x1f')
                {
                    string command;
                    ClipJson.Require(labels.TryGetValue(index++, out command));
                    int args = DocsVocabulary.Arguments(command);
                    ClipJson.Require((c == '\x1f') == (args == 0));
                    if (command == "\\text")
                    {
                        int finish = Spacers.IndexOf('\x1b', index);
                        ClipJson.Require(depth < 20 && finish > index && DocsVocabulary.PlainText(Spacers, index, finish));
                        index = finish + 1;
                        continue;
                    }
                    bool bounds = DocsVocabulary.OptionalBounds(command);
                    for (int j = 0; j < args; j++) Sequence(j + 1 == args ? '\x1b' : '\x1d', depth + 1, bounds);
                }
                else if (c >= '0' && c <= '9')
                {
                    while (index < Spacers.Length && Spacers[index] >= '0' && Spacers[index] <= '9') index++;
                    if (index + 1 < Spacers.Length && Spacers[index] == '.' &&
                        Spacers[index + 1] >= '0' && Spacers[index + 1] <= '9')
                    {
                        index++;
                        while (index < Spacers.Length && Spacers[index] >= '0' && Spacers[index] <= '9') index++;
                    }
                }
                else
                {
                    ClipJson.Require(Char.IsLetter(Spacers, index) || "+-−=()|',<>:/*".IndexOf(c) >= 0);
                    if (c == '(') brackets.Push(')');
                    if (c == ')') ClipJson.Require(brackets.Count > 0 && brackets.Pop() == ')');
                    if (c == '|')
                    {
                        if (brackets.Count > 0 && brackets.Peek() == '|') brackets.Pop();
                        else brackets.Push('|');
                    }
                    if ("'<>:/*".IndexOf(c) >= 0)
                    {
                        ClipJson.Require(index > start && "+-−=(,<>:/*".IndexOf(Spacers[index - 1]) < 0);
                        if (c != '\'') ClipJson.Require(index + 1 < Spacers.Length &&
                            "\u001e\u001b\u001d),=><:/*".IndexOf(Spacers[index + 1]) < 0);
                    }
                    index += Char.IsSurrogatePair(Spacers, index) ? 2 : 1;
                }
            }
            ClipJson.Require(index > start && brackets.Count == 0 && index < Spacers.Length && Spacers[index] == end);
            index++;
        }
    }
}
