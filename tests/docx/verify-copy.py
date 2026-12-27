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
for name in before.keys() - {document}:
    assert before[name] == after[name], name
assert before[document].count(b">x+1<") == 1
assert after[document] == before[document].replace(b">x+1<", b">z+1<")
math = {"m": "http://schemas.openxmlformats.org/officeDocument/2006/math"}
root = ElementTree.fromstring(after[document])
assert root.findtext(".//m:f/m:num/m:r/m:t", namespaces=math) == "z+1"
assert root.findtext(".//m:f/m:den/m:r/m:t", namespaces=math) == "y"
