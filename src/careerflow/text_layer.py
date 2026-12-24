"""Keep the Chinese text of PDF resumes searchable.

Some fonts, Apple's PingFang among them, draw 目 and the radical ⽬ with one glyph. Chrome then
stores the radical in the PDF: it looks right, but searching for 项目 finds nothing, and neither
does the software recruiters use to read resumes.
"""

import re
import unicodedata
from contextlib import suppress
from pathlib import Path
from tempfile import NamedTemporaryFile

# Unicode offers no normalization for these; the pairs follow EquivalentUnifiedIdeograph.txt.
_SIMPLIFIED = dict(zip("⺠⻄⻅⻆⻉⻋⻓⻔⻘⻙⻚⻛⻜⻝⻢⻣⻤⻥⻦⻧⻨⻩⻬⻮⻰⻳", "民西见角贝车长门青韦页风飞食马骨鬼鱼鸟卤麦黄齐齿龙龟", strict=True))
_PLAIN = str.maketrans({
    **{chr(code): unicodedata.normalize("NFKC", chr(code)) for code in range(0x2F00, 0x2FD6)}, **_SIMPLIFIED,
})
_RANGE = re.compile(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]{4})>")
_CHARACTER = re.compile(r"(<[0-9A-Fa-f]+>\s*)<([0-9A-Fa-f]{4})>")


def plain_characters(text: str) -> str:
    """Replace radicals that only look like characters with the characters themselves."""
    return text.translate(_PLAIN)


def _hex(code: int) -> str:
    return f"<{ord(plain_characters(chr(code))):04X}>"


def _plain_cmap(cmap: str) -> str:
    def expand(match):
        first, last, start = (int(value, 16) for value in match.groups())
        codes = range(start, start + last - first + 1)
        if all(plain_characters(chr(code)) == chr(code) for code in codes):
            return match[0]
        return f"<{match[1]}> <{match[2]}> [{' '.join(map(_hex, codes))}]"

    def fix(section):
        if section[1] == "range":
            return _RANGE.sub(expand, section[0])
        return _CHARACTER.sub(lambda match: match[1] + _hex(int(match[2], 16)), section[0])

    return re.sub(r"beginbf(char|range).*?endbf\1", fix, cmap, flags=re.DOTALL)


def _fonts(resources, seen: set):
    for font in (resources.get("/Font") or {}).values():
        yield font.get_object()
    for item in (resources.get("/XObject") or {}).values():
        form = item.get_object()
        if id(form) not in seen and "/Resources" in form:
            seen.add(id(form))
            yield from _fonts(form["/Resources"].get_object(), seen)


def make_searchable(path: Path) -> None:
    """Correct the text layer of a PDF in place. The drawing itself does not change."""
    from pypdf import PdfWriter

    writer, changed, seen = PdfWriter(clone_from=path), False, set()
    for page in writer.pages:
        for font in _fonts(page["/Resources"].get_object(), seen):
            if "/ToUnicode" not in font:
                continue
            stream = font["/ToUnicode"].get_object()
            before = stream.get_data().decode("latin-1")
            after = _plain_cmap(before)
            if after != before:
                stream.set_data(after.encode("latin-1"))
                changed = True
    if not changed:
        return
    with NamedTemporaryFile(dir=path.parent, suffix=".pdf", delete=False) as handle:
        fixed = Path(handle.name)
        try:
            writer.write(handle)
            handle.close()
            fixed.replace(path)
        finally:
            with suppress(OSError):
                fixed.unlink(missing_ok=True)
