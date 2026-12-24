"""Made-up exports for the tests of the import page."""

import csv
import io
import zipfile

from netvision.ingest import store

HEADER = [
    "Time",
    "eNodeB label",
    "Cell Name",
    "Data Integrity",
    "DL PRB Load(%)",
    "UL PRB Load(%)",
    "DL User Throughput(kbit/s)",
    "Active Users DL Avg",
    "DL Traffic Volume(GB)",
    "Average CQI",
]


def hour_row(day, hour, cell="AAA_0001_X_a1", node="AAA_0001_N", prb="50", **kw):
    v = {"thr": "9000", "users": "1.5", "gb": str(1 + hour / 10), "cqi": "10", "ok": "100%"} | kw
    stamp = f"{day:02d}-11-2026 {hour:02d}:00"
    return [stamp, node, cell, v["ok"], prb, "5", v["thr"], v["users"], v["gb"], v["cqi"]]


def to_csv(table, delimiter=","):
    fh = io.StringIO()
    csv.writer(fh, delimiter=delimiter).writerows(table)
    return fh.getvalue().encode()


def to_xlsx(sheets):
    """A small workbook, with inline strings as export tools write them."""
    fh = io.BytesIO()
    with zipfile.ZipFile(fh, "w", zipfile.ZIP_DEFLATED) as z:
        names = "".join(
            f'<sheet name="{n}" sheetId="{i}" r:id="r{i}"/>' for i, n in enumerate(sheets, 1)
        )
        z.writestr("xl/workbook.xml", f"<workbook><sheets>{names}</sheets></workbook>")
        rels = "".join(
            f'<Relationship Id="r{i}" Target="worksheets/s{i}.xml"/>'
            for i, _ in enumerate(sheets, 1)
        )
        z.writestr("xl/_rels/workbook.xml.rels", f"<Relationships>{rels}</Relationships>")
        for i, table in enumerate(sheets.values(), 1):
            body = []
            for r, row in enumerate(table, 1):
                cells = "".join(
                    f'<c r="{chr(65 + c)}{r}"><v>{v}</v></c>'
                    if isinstance(v, int | float)
                    else f'<c r="{chr(65 + c)}{r}" t="inlineStr"><is><t>{v}</t></is></c>'
                    for c, v in enumerate(row)
                    if v != ""
                )
                body.append(f'<row r="{r}">{cells}</row>')
            sheet = f"<worksheet><sheetData>{''.join(body)}</sheetData></worksheet>"
            z.writestr(f"xl/worksheets/s{i}.xml", sheet)
    return fh.getvalue()


def send(box, name, content, **answers):
    file_id, path = box.new_file(name)
    path.write_bytes(content)
    meta = box.add(file_id, name, "extra")
    if answers:
        meta["answers"] = {"0": answers}
        store.write_json(path.parent / "meta.json", meta)
    store.check_file(box, file_id)
    return store.read_json(path.parent / "meta.json")


def full_days(cell="AAA_0001_X_a1", days=range(1, 4), **kw):
    return [hour_row(d, h, cell, **kw) for d in days for h in range(24)]
