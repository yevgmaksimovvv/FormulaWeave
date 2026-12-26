"""Manual Windows test. Requires desktop Word and pywin32. Supply a NEW directory."""

import argparse
from contextlib import contextmanager
from pathlib import Path
import time
import unicodedata

from win32com.client import DispatchEx, GetObject

from probe import clean_math, require, validate, write_probe


def word_pids():
    query = "SELECT ProcessId FROM Win32_Process WHERE Name='WINWORD.EXE'"
    return {p.ProcessId for p in GetObject("winmgmts:").ExecQuery(query)}


@contextmanager
def isolated_word():
    require(not word_pids(), "Close Word before this isolated test")
    app = DispatchEx("Word.Application")
    require(not app.Visible and app.Documents.Count == 0, "Word is in use")
    try:
        require(len(word_pids()) == 1, "Expected one Word process")
        print("Word", app.Version, app.Build)
        yield app
    finally:
        if not app.Visible and app.Documents.Count == 0:
            app.Quit(SaveChanges=0)
        del app


@contextmanager
def opened(app, path):
    doc = app.Documents.Open(FileName=str(path), AddToRecentFiles=False, Visible=False)
    try:
        require(doc.OMaths.Count == 1, "Expected one OMath")
        print(path.name, "OMaths", doc.OMaths.Count)
        yield doc
    finally:
        doc.Close(SaveChanges=0)


def save(doc, path):
    doc.SaveAs2(FileName=str(path), FileFormat=12, AddToRecentFiles=False)


def edit(doc):
    argument = radicand(doc)
    require(unicodedata.normalize("NFKC", argument.Text) == "x+1", "Wrong radicand")
    argument.Characters.Item(1).Text = "t"
    require(doc.OMaths.Count == 1, "Edit destroyed the equation")


def radicand(doc):
    numerator = doc.OMaths.Item(1).Functions.Item(1).Frac.Num
    return numerator.Functions.Item(1).Rad.E.Range


def run(folder):
    folder.mkdir()
    original = folder / "source.docx"
    saved = folder / "word-local.docx"
    edited = folder / "edited-local.docx"
    clean = folder / "word-x.docx"
    write_probe(original)
    validate(original)
    with isolated_word() as app:
        with opened(app, original) as doc:
            save(doc, saved)
        with opened(app, saved) as doc:
            edit(doc)
            save(doc, edited)
        with opened(app, edited) as doc:
            value = unicodedata.normalize("NFKC", radicand(doc).Text)
            require(value == "t+1", "Edit lost after reopening")
        validate(edited, "t")
        math = validate(saved)
        write_probe(clean, clean_math(math))
        validate(clean)
        with opened(app, clean):
            pass
    print("Validated clean Word round trip:", clean.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    folder = parser.parse_args().folder.resolve()
    before = word_pids()
    print("WINWORD before test:", len(before))
    if before:
        parser.error("Close Word before this isolated test")
    try:
        run(folder)
    finally:
        for _ in range(50):
            if not word_pids():
                break
            time.sleep(0.1)
        after = word_pids()
        print("WINWORD after test:", len(after))
    require(not after, "Word still running after test")
