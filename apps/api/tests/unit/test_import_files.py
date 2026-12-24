"""Import page: files cut on the way, damaged, protected or very large."""

import io
import random
import tracemalloc
import zipfile

import pytest
from exports import HEADER, full_days, hour_row, send, to_csv, to_xlsx

from netvision.ingest import tables
from netvision.ingest.tables import open_tables, rows


def to_zip(**files):
    fh = io.BytesIO()
    with zipfile.ZipFile(fh, "w", zipfile.ZIP_DEFLATED) as z:
        for name, content in files.items():
            z.writestr(name.replace("_", "."), content)
    return fh.getvalue()


KPI = [HEADER, *full_days(days=range(1, 8))]
WORKBOOK = to_xlsx({"KPI": KPI})


def read(box, content, name="kpi.xlsx"):
    meta = send(box, name, content)
    return meta["state"], meta["error"]


@pytest.mark.parametrize("kept", [0.1, 0.5, 0.9, 0.999])
def test_a_download_cut_short_is_damaged(box, kept):
    whole = to_zip(kpi_csv=to_csv(KPI))
    assert read(box, WORKBOOK) == read(box, whole) == ("ready", None)
    for content in (WORKBOOK, whole):
        assert read(box, content[: int(len(content) * kept)]) == ("refused", "damaged")


def test_wrong_bytes_never_pass_unseen(box):
    """A file with changed bytes is refused with a reason, or its content is intact."""
    pick = random.Random(1)
    good = send(box, "kpi.xlsx", WORKBOOK)["reports"][0]
    refused = 0
    for _ in range(120):
        content = bytearray(WORKBOOK)
        for _ in range(pick.choice([1, 3, 20])):
            content[pick.randrange(len(content))] = pick.randrange(256)
        meta = send(box, "kpi.xlsx", bytes(content))
        assert meta["error"] != "unexpected"
        if meta["state"] == "refused":
            refused += 1
        else:
            assert meta["reports"][0]["rows"] == good["rows"]
            assert meta["reports"][0]["values"] == good["values"]
    assert refused > 60


def test_a_broken_workbook_is_damaged(box):
    def change(part, content):
        fh = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(WORKBOOK)) as old, zipfile.ZipFile(fh, "w") as new:
            for name in old.namelist():
                if name != part:
                    new.writestr(name, old.read(name))
            if content is not None:
                new.writestr(part, content)
        return fh.getvalue()

    sheet = "xl/worksheets/s1.xml"
    for part, content in [
        ("xl/_rels/workbook.xml.rels", None),
        (sheet, '<sheetData><row r="1"><c r="A1" t="s"><v>7</v></c></row></sheetData>'),
        (sheet, '<sheetData><row r="1"><c r="A1"><v>1</v></c>'),
        (sheet, b'<sheetData><row r="1"><c r="A1"><v>\xff\xfe</v></c></row></sheetData>'),
    ]:
        assert read(box, change(part, content)) == ("refused", "damaged"), (part, content)


def test_a_protected_zip_is_refused(box):
    content = bytearray(to_zip(kpi_csv=to_csv(KPI)))
    for mark, at in ((b"PK\3\4", 6), (b"PK\1\2", 8)):
        content[content.index(mark) + at] |= 1  # says that a password is needed
    assert read(box, bytes(content), "kpi.zip") == ("refused", "damaged")


def test_a_zip_that_unpacks_to_too_much_is_not_unpacked(box, monkeypatch):
    monkeypatch.setattr(tables, "MAX_UNPACKED", 50_000)
    assert read(box, to_zip(kpi_csv=b"0" * 60_000), "kpi.zip") == ("refused", "too_large")
    assert read(box, to_zip(kpi_xlsx=WORKBOOK), "kpi.zip") == ("refused", "too_large")


def test_a_large_workbook_is_read_piece_by_piece(tmp_path):
    one = f'<row><c t="inlineStr"><is><t>{"A" * 250}</t></is></c>' + "<c><v>12.5</v></c>" * 9
    path = tmp_path / "big.xlsx"
    count = 100_000
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        with zipfile.ZipFile(io.BytesIO(to_xlsx({"S": []}))) as small:
            for name in ("xl/workbook.xml", "xl/_rels/workbook.xml.rels"):
                z.writestr(name, small.read(name))
        with z.open("xl/worksheets/s1.xml", "w") as sheet:
            sheet.write(b"<sheetData>")
            for _ in range(count // 1000):
                sheet.write((one + "</row>").encode() * 1000)
            sheet.write(b"</sheetData>")
        size = z.getinfo("xl/worksheets/s1.xml").file_size
    (table,) = open_tables(path, "big.xlsx", tmp_path / "w")
    tracemalloc.start()
    try:
        assert sum(1 for _ in rows(table)) == count
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < size / 2


def test_every_row_of_a_large_export_is_kept(box):
    cells = [f"AAA_{n:04d}_X_a1" for n in range(300)]
    table = [HEADER, *(hour_row(d, h, c) for c in cells for d in range(1, 29) for h in range(24))]
    meta = send(box, "kpi.csv", to_csv(table))
    (report,) = meta["reports"]
    assert meta["state"] == "ready"
    assert report["rows"]["read"] == report["rows"]["kept"] == 300 * 28 * 24
    assert (report["cells"], report["days"]) == (300, 28)
