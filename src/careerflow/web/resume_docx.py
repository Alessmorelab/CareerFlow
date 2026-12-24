"""Write adjusted lines back into the uploaded Word resume without touching its layout."""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from io import BytesIO
from xml.etree import ElementTree
from zipfile import ZipFile

from careerflow.web.resume_upload import _W, _paragraph_to_markdown, _table_to_markdown, docx_to_markdown

_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
_PREFIX = re.compile(r"^(?:#{1,6}|-) ")


class _Slot:
    """One line of the resume and the Word text nodes it came from."""

    def __init__(self, text, nodes=None, prefix="", paragraph=None):
        self.text, self.nodes, self.prefix, self.paragraph = text, nodes, prefix, paragraph


def _paragraph_slots(paragraph, markdown: str, *, movable: bool) -> list[_Slot]:
    segments: list[list] = [[]]
    for node in paragraph.iter():
        if node.tag == f"{_W}t" and node.text:
            segments[-1].append(node)
        elif node.tag == f"{_W}tab":
            segments[-1].append(None)
        elif node.tag in {f"{_W}br", f"{_W}cr"}:
            segments.append([])
    rows = [row.strip() for row in markdown.splitlines() if row.strip()]
    filled = [nodes for nodes in segments if "".join(node.text for node in nodes if node is not None).strip()]
    if len(rows) != len(filled):
        return [_Slot(row) for row in rows]
    whole = paragraph if movable and len(rows) == 1 and paragraph.find(f"./{_W}pPr/{_W}sectPr") is None else None
    match = _PREFIX.match(rows[0]) if rows else None
    return [
        _Slot(row, nodes, match.group(0) if match and index == 0 else "", whole)
        for index, (row, nodes) in enumerate(zip(rows, filled, strict=True))
    ]


def _slots(root) -> list[_Slot]:
    slots: list[_Slot] = []
    for child in root.find(f".//{_W}body"):
        if child.tag == f"{_W}p":
            slots.extend(_paragraph_slots(child, _paragraph_to_markdown(child), movable=True))
        elif child.tag == f"{_W}tbl":
            for row in child.findall(f"./{_W}tr"):
                holder = ElementTree.Element(f"{_W}tbl")
                holder.append(row)
                markdown = "\n".join(_table_to_markdown(holder))
                paragraphs = [p for p in row.findall(f"./{_W}tc/{_W}p") if "".join(p.itertext()).strip()]
                if len(paragraphs) == 1:
                    slots.extend(_paragraph_slots(paragraphs[0], markdown, movable=False))
                else:
                    slots.extend(_Slot(line.strip()) for line in markdown.splitlines() if line.strip())
    return slots


def _read(content: bytes):
    with ZipFile(BytesIO(content)) as archive:
        xml = archive.read("word/document.xml")
    return xml, ElementTree.fromstring(xml)


def locked_lines(content: bytes, text: str, base: list[dict]) -> set[str] | None:
    """Ids that Word export cannot change; None when the file is not the source of this text."""
    if docx_to_markdown(content) != text:
        return None
    slots = _slots(_read(content)[1])
    if [slot.text for slot in slots] != [line["original"] for line in base]:
        return None
    return {line["id"] for line, slot in zip(base, slots, strict=True) if slot.nodes is None}


def _write_text(slot: _Slot, new: str) -> None:
    """Change only the characters that differ, so bold labels and fonts stay where they were."""
    new = new.removeprefix(slot.prefix)
    owners, old = [], ""
    for node in slot.nodes:
        piece = node.text if node is not None else " "
        old += piece
        owners.extend([node] * len(piece))
    # Spaces around the text belong to the layout and are not part of the line.
    start, end = len(old) - len(old.lstrip()), len(old.rstrip())
    texts = {id(node): "" for node in slot.nodes if node is not None}
    first = next(node for node in slot.nodes if node is not None)

    def put(owner, piece):
        texts[id(owner)] += piece

    for index in [*range(start)]:
        if owners[index] is not None:
            put(owners[index], old[index])
    last = next((owner for owner in owners[start:] if owner is not None), first)
    for _tag, i1, i2, j1, j2 in SequenceMatcher(None, old[start:end], new, autojunk=False).get_opcodes():
        if _tag == "equal":
            for index in range(i1, i2):
                owner = owners[start + index]
                if owner is not None:
                    put(owner, old[start + index])
                    last = owner
            continue
        owner = next((item for item in owners[start + i1:start + i2] if item is not None), last)
        put(owner, new[j1:j2])
        last = owner
    for index in range(end, len(old)):
        if owners[index] is not None:
            put(owners[index], old[index])
    for node in slot.nodes:
        if node is not None:
            node.text = texts[id(node)]
            node.set(_SPACE, "preserve")


def _serialize(xml: bytes, root) -> bytes:
    """ElementTree drops unused namespaces, but Word needs every prefix named in mc:Ignorable."""
    declared: dict[str, str] = {}
    for _event, (prefix, uri) in ElementTree.iterparse(BytesIO(xml), events=("start-ns",)):
        declared.setdefault(prefix, uri)
        if prefix and not re.fullmatch(r"ns\d+", prefix):
            ElementTree.register_namespace(prefix, uri)
    body = ElementTree.tostring(root, encoding="unicode")
    head, rest = body.split(">", 1)
    for prefix, uri in declared.items():
        if prefix and f"xmlns:{prefix}=" not in head:
            head += f' xmlns:{prefix}="{uri}"'
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + head + ">" + rest).encode("utf-8")


def tuned_docx(content: bytes, state: dict, base: list[dict]) -> bytes:
    """Return a copy of the Word file with the user's wording, order and hidden lines."""
    xml, root = _read(content)
    slots = dict(zip((line["id"] for line in base), _slots(root), strict=True))
    original = {line["id"]: line["original"] for line in base}
    body = root.find(f".//{_W}body")
    rows = state["lines"]
    # Bullets trade places as whole paragraphs, together with their formatting.
    order = [(line["id"], row["id"]) for line, row in zip(base, rows, strict=True)]
    moved = [pair for pair in order if pair[0] != pair[1]]
    whole = all(slots[item].paragraph is not None for pair in moved for item in pair)
    if moved and whole:
        children = list(body)
        position = {id(child): index for index, child in enumerate(children)}
        places = [(position[id(slots[place].paragraph)], slots[item].paragraph) for place, item in moved]
        for index, paragraph in places:
            children[index] = paragraph
        body[:] = children
    for place, row in zip((line["id"] for line in base), rows, strict=True):
        slot = slots[row["id"] if whole else place]
        if slot.nodes is None:
            continue
        if row["hidden"]:
            if slot.paragraph is not None:
                body.remove(slot.paragraph)
            else:
                for node in slot.nodes:
                    if node is not None:
                        node.text = ""
        elif row["text"] != original[row["id"] if whole else place]:
            _write_text(slot, row["text"])
    output = BytesIO()
    with ZipFile(BytesIO(content)) as source, ZipFile(output, "w") as target:
        for item in source.infolist():
            data = _serialize(xml, root) if item.filename == "word/document.xml" else source.read(item)
            target.writestr(item, data)
    return output.getvalue()
