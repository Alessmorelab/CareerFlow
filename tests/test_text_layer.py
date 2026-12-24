from io import BytesIO

import pytest
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, FloatObject, NameObject, NumberObject

from careerflow.text_layer import make_searchable, plain_characters
from careerflow.web.resume_upload import pdf_to_markdown


def test_radicals_become_the_characters_people_type():
    assert plain_characters("项⽬经验：⻚⾯接⼝，⻓期维护") == "项目经验：页面接口，长期维护"
    assert plain_characters("项目 Python ﬁ ①") == "项目 Python ﬁ ①"  # everything else stays as written


def pdf(cmap: str, codes: str) -> bytes:
    """One line of text in a font whose meaning is given only by its character map."""
    writer = PdfWriter()
    page = writer.add_blank_page(200, 200)
    to_unicode, glyph, content = DecodedStreamObject(), DecodedStreamObject(), DecodedStreamObject()
    to_unicode.set_data(
        f"/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n{cmap}\nendcmap".encode()
    )
    glyph.set_data(b"500 0 0 0 500 500 d1 0 0 500 500 re f")
    content.set_data(f"BT /F1 12 Tf 20 100 Td <{codes}> Tj ET".encode())
    names = [NameObject(f"/g{code}") for code in range(1, 5)]
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type3"),
        NameObject("/FontBBox"): ArrayObject(NumberObject(value) for value in (0, 0, 500, 500)),
        NameObject("/FontMatrix"): ArrayObject(FloatObject(value) for value in (0.001, 0, 0, 0.001, 0, 0)),
        NameObject("/CharProcs"): DictionaryObject({name: writer._add_object(glyph) for name in names}),
        NameObject("/Encoding"): DictionaryObject({NameObject("/Differences"): ArrayObject([NumberObject(1), *names])}),
        NameObject("/FirstChar"): NumberObject(1), NameObject("/LastChar"): NumberObject(4),
        NameObject("/Widths"): ArrayObject(NumberObject(500) for _ in names),
        NameObject("/ToUnicode"): writer._add_object(to_unicode),
    })
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)}),
    })
    page[NameObject("/Contents")] = writer._add_object(content)
    target = BytesIO()
    writer.write(target)
    return target.getvalue()


@pytest.mark.parametrize("cmap", [
    "2 beginbfchar\n<01> <9879>\n<02> <2F6C>\nendbfchar",
    "1 beginbfchar\n<01> <9879>\nendbfchar\n1 beginbfrange\n<02> <04> <2F6C>\nendbfrange",
])
def test_exported_pdf_can_be_searched(tmp_path, cmap):
    path = tmp_path / "resume.pdf"
    path.write_bytes(pdf(cmap, "0102"))
    assert PdfReader(path).pages[0].extract_text() == "项⽬"
    assert pdf_to_markdown(path.read_bytes()) == "项目\n"  # a resume uploaded in this state is read correctly too
    make_searchable(path)
    assert PdfReader(path).pages[0].extract_text() == "项目"
    assert [item.name for item in tmp_path.iterdir()] == ["resume.pdf"]


def test_pdf_without_radicals_is_left_alone(tmp_path):
    path = tmp_path / "resume.pdf"
    path.write_bytes(pdf("1 beginbfrange\n<01> <04> <0041>\nendbfrange", "01020304"))
    before = path.read_bytes()
    make_searchable(path)
    assert path.read_bytes() == before
