"""Build or verify the single synthetic FormulaWeave interoperability probe."""

import argparse
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile, ZipInfo

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
ET.register_namespace("w", W[1:-1])
ET.register_namespace("m", M[1:-1])
DOCUMENT = "word/document.xml"
CONTENT_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
RELATIONSHIPS = "http://schemas.openxmlformats.org/package/2006/relationships"
OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
DOC_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
TYPES = f"""<Types xmlns="{CONTENT_TYPES}">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Override PartName="/{DOCUMENT}" ContentType="{DOC_TYPE}"/>
</Types>""".encode()
RELS = f"""<Relationships xmlns="{RELATIONSHIPS}">
<Relationship Id="rId1" Type="{OFFICE_REL}" Target="{DOCUMENT}"/>
</Relationships>""".encode()


def equation():
    return ET.fromstring(f"""<m:oMath xmlns:m="{M[1:-1]}"><m:f>
<m:num><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>
<m:e><m:r><m:t>x+1</m:t></m:r></m:e></m:rad></m:num>
<m:den><m:r><m:t>y−2</m:t></m:r></m:den></m:f></m:oMath>""")


def write_probe(path, math=None):
    doc = ET.Element(W + "document")
    paragraph = ET.SubElement(ET.SubElement(doc, W + "body"), W + "p")
    ET.SubElement(ET.SubElement(paragraph, W + "r"), W + "t").text = "FWSTART"
    paragraph.append(equation() if math is None else math)
    ET.SubElement(ET.SubElement(paragraph, W + "r"), W + "t").text = "FWEND"
    with ZipFile(path, "x") as archive:
        for name, payload in (("[Content_Types].xml", TYPES), ("_rels/.rels", RELS),
                              (DOCUMENT, ET.tostring(doc, encoding="utf-8"))):
            info = ZipInfo(name)
            info.create_system = 0
            archive.writestr(info, payload)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def parts(node, *tags, ignore=()):
    children = [c for c in node if c.tag not in ignore]
    require([c.tag for c in children] == list(tags), "Wrong children of " + node.tag)
    return children


RUN_PROPS = {W + "rPr", M + "rPr"}
PROPERTIES = RUN_PROPS | {M + "ctrlPr", M + "argPr", M + "fPr"}


def literal(node, expected):
    runs = [r for r in node if r.tag != M + "argPr"]
    require(all(r.tag == M + "r" for r in runs), "Expected math runs")
    texts = [parts(r, M + "t", ignore=RUN_PROPS)[0] for r in runs]
    require(all(len(t) == 0 and t.text for t in texts), "Missing math text")
    value = "".join(t.text for t in texts).replace("−", "-")
    require(value == expected, "Wrong formula argument")


def check_math(math, letter):
    (fraction,) = parts(math, M + "f")
    num, den = parts(fraction, M + "num", M + "den", ignore={M + "fPr"})
    for kind in fraction.iter(M + "type"):
        require(kind.get(M + "val") == "bar", "Expected a stacked fraction")
    (radical,) = parts(num, M + "rad", ignore={M + "argPr"})
    # Docs can omit the empty degree. Both encodings must mark the degree hidden.
    if radical.find(M + "deg") is None:
        props, argument = parts(radical, M + "radPr", M + "e")
    else:
        props, degree, argument = parts(radical, M + "radPr", M + "deg", M + "e")
        require(not len(degree) and not (degree.text or "").strip(), "Nonempty degree")
    (hide,) = parts(props, M + "degHide", ignore={M + "ctrlPr"})
    parts(hide)
    require(hide.get(M + "val", "1") in ("1", "true", "on"), "Degree is visible")
    literal(argument, letter + "+1")
    literal(den, "y-2")


def xml_part(archive, name):
    require(archive.namelist().count(name) == 1, "Missing or duplicate " + name)
    require(archive.getinfo(name).file_size <= 2**20, "Probe too large")
    xml = archive.read(name).decode("utf-8-sig")
    require("<!" not in xml, "Unexpected XML declaration")
    return ET.fromstring(xml)


def document(path):
    with ZipFile(path) as archive:
        rels = xml_part(archive, "_rels/.rels")
        require(rels.tag == f"{{{RELATIONSHIPS}}}Relationships", "Invalid relationships")
        links = [r for r in rels.findall(f"{{{RELATIONSHIPS}}}Relationship")
                 if r.get("Type") == OFFICE_REL]
        require(len(links) == 1 and links[0].get("Target") in (DOCUMENT, "/" + DOCUMENT)
                and links[0].get("TargetMode", "Internal") == "Internal", "Wrong main part")
        types = xml_part(archive, "[Content_Types].xml")
        require(types.tag == f"{{{CONTENT_TYPES}}}Types", "Invalid content types")
        mime = [c.get("ContentType") for c in types.findall(f"{{{CONTENT_TYPES}}}Override")
                if c.get("PartName") == "/" + DOCUMENT]
        require(mime == [DOC_TYPE], "Expected DOCX document content type")
        return xml_part(archive, DOCUMENT)


def validate(path, letter="x"):
    """Check this probe's body and OMML, not general DOCX conformance or safety."""
    root = document(path)
    require(root.tag == W + "document", "Expected document")
    (body,) = parts(root, W + "body")
    require(len(list(body.iter(M + "oMath"))) == 1, "Expected one OfficeMath equation")
    for node in body.iter():
        require(node.tag in (W + "t", M + "t") or not (node.text or "").strip(),
                "Unexpected text outside a run")
        require(not (node.tail or "").strip(), "Unexpected text after a run")
    before, after = [], []
    math = None
    for p in body:
        if p.tag == W + "sectPr":
            continue
        require(p.tag == W + "p", "Expected paragraph")
        for item in p:
            if item.tag in (W + "pPr", W + "proofErr", W + "bookmarkStart", W + "bookmarkEnd"):
                continue
            if item.tag == W + "r":
                for child in item:
                    if child.tag != W + "rPr":
                        require(child.tag == W + "t" and not len(child), "Unexpected marker content")
                        (before if math is None else after).append(child.text or "")
            else:
                require(math is None and item.tag == M + "oMath", "Expected one equation")
                math = item
    require(math is not None, "Missing OfficeMath")
    require("".join(before) == "FWSTART" and "".join(after) == "FWEND", "Marker mismatch")
    check_math(math, letter)
    return math


def clean_math(node):
    """Copy only checked math structure, native text and the degree flag."""
    target = ET.Element(node.tag)
    if node.tag == M + "t":
        target.text = node.text
    if node.tag == M + "degHide":
        target.set(M + "val", "1")
    for child in node:
        if child.tag not in PROPERTIES:
            target.append(clean_math(child))
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("make", "check"))
    parser.add_argument("file", type=Path)
    parser.add_argument("--letter", choices=("x", "t", "z"), default="x")
    args = parser.parse_args()
    if args.action == "make" and args.letter != "x":
        parser.error("The source probe always uses x")
    try:
        if args.action == "make":
            write_probe(args.file)
        validate(args.file, args.letter)
    except (OSError, ValueError, BadZipFile, ET.ParseError) as error:
        parser.error(str(error))
    print("OK", args.letter)
