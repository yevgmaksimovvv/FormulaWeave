"""Independent check of the two synthetic archives supplied by copy.test.js."""

from base64 import b64decode
from io import BytesIO
import json
import sys
from xml.etree import ElementTree
from zipfile import ZipFile


def read_parts(encoded):
    with ZipFile(BytesIO(b64decode(encoded, validate=True))) as archive:
        names = archive.namelist()
        assert len(names) == len(set(names))
        parts = {name: archive.read(name) for name in names}
    for name, data in parts.items():
        if name.endswith((".xml", ".rels")):
            ElementTree.fromstring(data)
    return parts


before, after = map(read_parts, json.load(sys.stdin))
document = "word/document.xml"
assert before.keys() == after.keys()
notes = "word/footnotes.xml"
scenario = sys.argv[1]
assert scenario in ("single", "stories", "series")
changed = {document, notes} if scenario == "stories" else {document}
for name in before.keys() - changed:
    assert before[name] == after[name], name
math = {"m": "http://schemas.openxmlformats.org/officeDocument/2006/math"}
root = ElementTree.fromstring(after[document])
if scenario == "series":
    count = int(sys.argv[2])
    old = b"<m:den><m:r><m:t>T<"
    assert before[document].count(old) == count
    assert after[document] == before[document].replace(old, old.replace(b">T<", ">τ<".encode()))
    assert [n.text for n in root.findall(".//m:f/m:den/m:r/m:t", math)] == ["τ"] * count
    assert [n.text for n in root.findall(".//m:f/m:num/m:r/m:t", math)] == [str(i + 1) for i in range(count)]
elif scenario == "single":
    assert before[document].count(b">x+1<") == 1
    assert after[document] == before[document].replace(b">x+1<", b">z+1<")
    assert root.findtext(".//m:f/m:num/m:r/m:t", namespaces=math) == "z+1"
    assert root.findtext(".//m:f/m:den/m:r/m:t", namespaces=math) == "y"
else:
    ns = {**math, "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    for part in changed:
        old = b"<m:den><m:r><m:t>T<"
        assert old in before[part]
        assert after[part] == before[part].replace(old, old.replace(b">T<", b">Z<"), 1)
    cell = root.find("./w:body/w:tbl/w:tr/w:tc/w:p", ns)
    assert cell.findtext("./m:oMath/m:f/m:den/m:r/m:t", namespaces=ns) == "Z"
    assert cell.findtext("./w:fldSimple/w:r/w:t", namespaces=ns) == "42"
    assert root.findtext("./w:body/w:p/w:fldSimple//m:den/m:r/m:t", namespaces=ns) == "T"
    footnotes = ElementTree.fromstring(after[notes])
    path = "./w:footnote[@w:id='7']/w:p/m:oMath/m:f/m:den/m:r/m:t"
    assert footnotes.findtext(path, namespaces=ns) == "Z"
