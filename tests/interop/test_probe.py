"""Synthetic tests only. Run python -m unittest discover -s tests/interop -v."""

from io import BytesIO
from unittest import TestCase
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from probe import DOCUMENT, M, W, clean_math, validate, write_probe


def package(**overrides):
    output = BytesIO()
    write_probe(output)
    if not overrides:
        return output
    with ZipFile(output) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        for name, data in (files | overrides).items():
            archive.writestr(name, data)
    return output


def replace(*changes):
    with ZipFile(package()) as archive:
        xml = archive.read(DOCUMENT).decode()
    for old, new in changes:
        if xml.count(old) != 1:
            raise AssertionError(f"Fixture changed: expected one {old!r}")
        xml = xml.replace(old, new)
    return package(**{DOCUMENT: xml})


class ProbeTests(TestCase):
    def test_minimal_repeatable_package(self):
        source = package()
        self.assertEqual(source.getvalue(), package().getvalue())
        with ZipFile(source) as archive:
            self.assertCountEqual(archive.namelist(), ["[Content_Types].xml", "_rels/.rels", DOCUMENT])
        validate(source)

    def test_word_run_boundaries_and_docs_omitted_degree(self):
        for degree in ("<m:deg />", ""):
            with self.subTest(degree=degree):
                sample = replace(
                    ("<m:deg />", degree),
                    ("<m:f>", "<m:f><m:fPr><m:ctrlPr><w:rPr/></m:ctrlPr></m:fPr>"),
                    ("FWSTART", "FW</w:t></w:r><w:r><w:rPr/><w:t>START"),
                    ("x+1", "x</m:t></m:r><m:r><w:rPr/><m:t>+1"),
                    ("y−2", "y-2"),
                )
                validate(sample)

    def test_edit_is_explicit(self):
        for letter in ("t", "z"):
            edited = replace(("x+1", letter + "+1"))
            validate(edited, letter)
            with self.assertRaises(ValueError):
                validate(edited)
            with self.assertRaises(ValueError):
                validate(package(), letter)

    def test_marker_order_and_object_loss(self):
        with ZipFile(package()) as archive:
            doc = ET.fromstring(archive.read(DOCUMENT))
        p = doc.find(".//" + W + "p")
        start, math, end = p
        image, text = ET.Element(W + "r"), ET.Element(W + "r")
        ET.SubElement(image, W + "drawing")
        ET.SubElement(text, W + "t").text = "sqrt(x+1)/(y-2)"
        for items in (
            [end, math, start], [start, end, math], [math, start, end],
            [start, end], [start, math, math, end],
            [start, image, end], [start, text, end],
        ):
            p[:] = items
            with self.subTest(order=[i.tag for i in items]), self.assertRaises(ValueError):
                validate(package(**{DOCUMENT: ET.tostring(doc)}))

    def test_denominator_before_numerator(self):
        with ZipFile(package()) as archive:
            doc = ET.fromstring(archive.read(DOCUMENT))
        fraction = doc.find(".//" + M + "f")
        fraction[:] = reversed(list(fraction))
        with self.assertRaises(ValueError):
            validate(package(**{DOCUMENT: ET.tostring(doc)}))

    def test_structural_damage_and_substitutions(self):
        invalid = (
            (("x+1", "x-1"),), (("y−2", "y−3"),), (("y−2", "2−y"),),
            (("x+1", "y−2"), ("<m:den><m:r><m:t>y−2", "<m:den><m:r><m:t>x+1")),
            (("<m:deg />", "<m:deg><m:r><m:t>3</m:t></m:r></m:deg>"),),
            (('m:val="1"', 'm:val="0"'),),
            (("<m:deg />", ""), ('<m:degHide m:val="1" />', "")),
            (("<m:f>", '<m:f><m:fPr><m:type m:val="noBar"/></m:fPr>'),),
            (("<m:rad>", "<m:box>"), ("</m:rad>", "</m:box>")),
            (("<m:num>", "<m:den>"), ("</m:num>", "</m:den>")),
            (("FWSTART", "FWSTXRT"),), (("FWEND", "FWENDx"),),
        )
        for changes in invalid:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate(replace(*changes))

    def test_detached_document_is_not_a_pass(self):
        for part in ("_rels/.rels", "[Content_Types].xml"):
            with self.subTest(part=part), self.assertRaises(ValueError):
                validate(package(**{part: b"<unused/>"}))

    def test_no_word_metadata_in_clean_probe(self):
        tagged = replace(
            ("<m:oMath>", '<m:oMath w:rsidR="00000042">'),
            ("<m:radPr>", '<m:radPr><m:ctrlPr><w:rPr/></m:ctrlPr>'),
            ("<m:e>", '<m:e><m:argPr/>'),
        )
        math = clean_math(validate(tagged))
        self.assertEqual(math.tag, M + "oMath")
        clean = BytesIO()
        write_probe(clean, math)
        validate(clean)
        with ZipFile(clean) as archive:
            self.assertNotIn(b"00000042", archive.read(DOCUMENT))
            self.assertNotIn(b"ctrlPr", archive.read(DOCUMENT))
            self.assertNotIn(b"argPr", archive.read(DOCUMENT))
