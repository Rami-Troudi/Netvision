"""Rows of a CSV, an Excel workbook, or a ZIP that holds them, as lists of texts.

Excel sheets are read as a stream: a KPI export can hold more than 1 GB of sheet
XML, far more than fits in memory once decoded.
"""

from __future__ import annotations

import codecs
import csv
import errno
import html
import re
import shutil
import zlib
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from zipfile import BadZipFile, ZipFile, is_zipfile

HEADER_SCAN = 30
"""The header is looked for in the first rows: exports can start with a title."""
MAX_UNPACKED = 8 * 1024**3
CHUNK = 4 * 1024 * 1024


class UnreadableFile(ValueError):
    """The file is not a table NetVision can read. The message is a code for the page."""


DAMAGED = (
    BadZipFile,
    EOFError,
    IndexError,  # a text that is not in the list of texts
    KeyError,  # a part of the workbook that is missing
    RuntimeError,  # protected by a password, or packed in a way Python cannot read
    ValueError,  # bytes that are not text, or a number that is none
    csv.Error,
    zlib.error,
)
"""What reading a damaged file can raise."""


@contextmanager
def _damage_refused() -> Iterator[None]:
    try:
        yield
    except UnreadableFile:
        raise
    except DAMAGED as exc:
        raise UnreadableFile("damaged") from exc
    except OSError as exc:
        if exc.errno != errno.EINVAL:  # a place before the start of the file
            raise
        raise UnreadableFile("damaged") from exc


@dataclass(frozen=True)
class Table:
    """One sheet, or one CSV file. ``path`` is a workbook or a UTF-8 text file."""

    path: Path
    name: str
    part: str | None = None
    """Sheet inside the workbook; ``None`` for a CSV file."""
    delimiter: str = ","


# --- Opening a file ----------------------------------------------------------


def open_tables(path: Path, file_name: str, work: Path) -> list[Table]:
    """Every table of an uploaded file. ``work`` receives unpacked or re-encoded copies."""
    work.mkdir(parents=True, exist_ok=True)
    stem = Path(file_name).stem
    with _damage_refused():
        if not is_zipfile(path):
            return [_csv_table(path, stem, work / "table.csv")]
        with ZipFile(path) as archive:
            names = [m for m in archive.infolist() if not m.is_dir()]
            if any(m.filename == "xl/workbook.xml" for m in names):
                return _workbook_tables(path, stem)
            files = [
                m
                for m in names
                if m.filename.lower().endswith((".csv", ".txt", ".xlsx"))
                and not Path(m.filename).name.startswith((".", "~$"))
            ]
            if not files:
                raise UnreadableFile("zip_without_table")
            if sum(m.file_size for m in files) > MAX_UNPACKED:
                raise UnreadableFile("too_large")
            tables: list[Table] = []
            for i, member in enumerate(files):
                copy = work / f"member-{i}"
                with archive.open(member) as src, copy.open("wb") as dst:
                    shutil.copyfileobj(src, dst, CHUNK)
                inner = Path(member.filename).stem
                if is_zipfile(copy):
                    tables += _workbook_tables(copy, inner)
                else:
                    tables.append(_csv_table(copy, inner, work / f"member-{i}.csv"))
            return tables


def _csv_table(path: Path, name: str, copy: Path) -> Table:
    with path.open("rb") as fh:
        head = fh.read(1 << 20)
    if not head.strip():
        raise UnreadableFile("empty")
    if head.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        encoding = "utf-16"
    elif head.startswith(b"PK\3\4"):
        raise UnreadableFile("damaged")  # an Excel or ZIP file without its end
    elif b"\0" in head:
        raise UnreadableFile("not_a_table")
    else:
        encoding = "utf-8-sig"
        try:
            with path.open(encoding=encoding, newline="") as text:
                while text.read(CHUNK):
                    pass
        except UnicodeDecodeError:
            encoding = "cp1252"  # Excel on a French or English Windows
    if encoding != "utf-8-sig" or head.startswith(codecs.BOM_UTF8):
        with (
            path.open(encoding=encoding, errors="replace", newline="") as src,
            copy.open("w", encoding="utf-8", newline="") as dst,
        ):
            shutil.copyfileobj(src, dst, CHUNK)
        path = copy
    return Table(path, name, None, _delimiter(path))


def _delimiter(path: Path) -> str:
    with path.open(encoding="utf-8", newline="") as fh:
        lines = [re.sub(r'"[^"]*"', "", fh.readline(1 << 20)) for _ in range(HEADER_SCAN)]

    def regular(d: str) -> tuple[int, int]:
        """Lines that hold the usual count of ``d``: a decimal comma is not in the header."""
        counts = Counter(n for line in lines if (n := line.count(d)))
        usual, times = counts.most_common(1)[0] if counts else (0, 0)
        return times, usual

    return max((",", ";", "\t"), key=regular)


def _workbook_tables(path: Path, name: str) -> list[Table]:
    with ZipFile(path) as book:
        if sum(m.file_size for m in book.infolist()) > MAX_UNPACKED:
            raise UnreadableFile("too_large")
        workbook = book.read("xl/workbook.xml").decode("utf-8")
        rels = book.read("xl/_rels/workbook.xml.rels").decode("utf-8")
        targets = {}
        for tag in re.findall(r"<(?:\w+:)?Relationship\b[^>]*>", rels):
            attrs = dict(re.findall(r'(\w+)="([^"]*)"', tag))
            target = attrs.get("Target", "")
            targets[attrs.get("Id")] = target.lstrip("/") if target[:1] == "/" else f"xl/{target}"
        known = set(book.namelist())
        sheets = []
        for tag in re.findall(r"<(?:\w+:)?sheet\b[^>]*>", workbook):
            attrs = dict(re.findall(r'([\w:]+)="([^"]*)"', tag))
            part = targets.get(attrs.get("r:id"))
            if part in known:
                sheets.append((html.unescape(attrs.get("name", "")), part))
    return [Table(path, f"{name} / {s}" if len(sheets) > 1 else name, p) for s, p in sheets]


# --- Rows --------------------------------------------------------------------


def rows(table: Table) -> Iterator[list[str]]:
    with _damage_refused():
        if table.part is not None:
            yield from _sheet_rows(table.path, table.part)
            return
        csv.field_size_limit(1 << 24)
        with table.path.open(encoding="utf-8", newline="") as fh:
            yield from csv.reader(fh, delimiter=table.delimiter)


_CELL = re.compile(
    rb'<c\b((?:\s+[\w:]+="[^"]*")*)\s*(?:/>|>(.*?)</c>)',
    re.DOTALL,
)
_REF = re.compile(rb'\br="([A-Z]+)')
_TYPE = re.compile(rb'\bt="(\w+)"')
_VALUE = re.compile(rb"<v[^>]*>([^<]*)</v>")
_TEXT = re.compile(rb"<t(?:\s[^>]*)?>([^<]*)</t>")
_PHONETIC = re.compile(rb"<rPh\b.*?</rPh>", re.DOTALL)


def _column(ref: bytes) -> int:
    index = 0
    for letter in ref:
        index = index * 26 + letter - 64
    return index - 1


def _plain(raw: bytes) -> str:
    text = raw.decode("utf-8")
    return html.unescape(text) if "&" in text else text


def _shared_strings(book: ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in book.namelist():
        return []
    raw = _PHONETIC.sub(b"", book.read("xl/sharedStrings.xml"))
    return [
        _plain(b"".join(_TEXT.findall(item)))
        for item in re.findall(rb"<si\b[^>]*?(?:/>|>(.*?)</si>)", raw, re.DOTALL)
    ]


def _sheet_rows(path: Path, part: str) -> Iterator[list[str]]:
    with ZipFile(path) as book:
        shared = _shared_strings(book)
        columns: dict[bytes, int] = {}
        with book.open(part) as stream:
            buffer = b""
            while True:
                block = stream.read(CHUNK)
                buffer += block
                if b"<x:row" in buffer[:8192]:
                    raise UnreadableFile("unusual_workbook")
                pos = 0
                while (start := buffer.find(b"<row", pos)) >= 0:
                    head_end = buffer.find(b">", start)
                    if head_end < 0:
                        break
                    if buffer[head_end - 1 : head_end] == b"/":
                        pos = head_end + 1
                        yield []
                        continue
                    end = buffer.find(b"</row>", head_end)
                    if end < 0:
                        break
                    yield _cells(buffer[head_end + 1 : end], shared, columns)
                    pos = end + 6
                if not block:
                    if buffer.find(b"<row", pos) >= 0:
                        raise UnreadableFile("damaged")
                    return
                buffer = buffer[pos:] if pos else buffer


def _cells(body: bytes, shared: list[str], columns: dict[bytes, int]) -> list[str]:
    out: list[str] = []
    for attrs, content in _CELL.findall(body):
        ref = _REF.search(attrs)
        if ref:
            letters = ref.group(1)
            index = columns.get(letters)
            if index is None:
                index = columns[letters] = _column(letters)
            while len(out) < index:
                out.append("")
        if not content:
            out.append("")
            continue
        kind = _TYPE.search(attrs)
        if kind and kind.group(1) == b"inlineStr":
            out.append(_plain(b"".join(_TEXT.findall(content))))
            continue
        value = _VALUE.search(content)
        if value is None:
            out.append("")
        elif kind and kind.group(1) == b"s":
            out.append(shared[int(value.group(1))])
        elif kind and kind.group(1) == b"e":
            out.append("")  # #N/A, #DIV/0!
        else:
            out.append(_plain(value.group(1)))
    return out


def head(table: Table, count: int) -> list[list[str]]:
    out = []
    for row in rows(table):
        out.append(row)
        if len(out) >= count:
            break
    return out


def write_columns(table: Table, first_row: int, wanted: list[int], target: Path) -> int:
    """Copy some columns of a table to a plain CSV; returns the rows written.

    ``first_row`` is the index of the first data row. Empty rows are dropped.
    """
    count = 0
    with target.open("w", encoding="utf-8", newline="") as fh:
        out = csv.writer(fh)
        for i, row in enumerate(rows(table)):
            if i < first_row or not any(v.strip() for v in row):
                continue
            size = len(row)
            out.writerow(
                [row[c].replace("\r", " ").replace("\n", " ") if c < size else "" for c in wanted]
            )
            count += 1
    return count
