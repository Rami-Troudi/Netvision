"""Import page: made-up files with the defects that real exports have."""

import csv
import gzip
import io
import json
import zipfile
from pathlib import Path

import duckdb
import pytest

from smart_capex_api.ingest import build, sites, store
from smart_capex_api.ingest.columns import KPI_FIELDS, SITE_FIELDS, candidates, match_all, words
from smart_capex_api.ingest.tables import UnreadableFile, open_tables, rows
from smart_capex_api.v3_io import read_cell_days, read_cells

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


@pytest.fixture
def box(tmp_path):
    return store.Store(tmp_path / "import")


def send(box, name, content, **answers):
    file_id, path = box.new_file(name)
    path.write_bytes(content)
    meta = box.add(file_id, name, "extra")
    if answers:
        meta["answers"] = {"0": answers}
        store.write_json(path.parent / "meta.json", meta)
    store.check_file(box, file_id)
    return store.read_json(path.parent / "meta.json")


SITES = {
    "Sites": [["Site codes", "X", "Y"], ["AAA_0001", 10.1, 36.1], ["BBB_0002 ", 36.2, 10.2]],
    "DB 4G": [
        ["CellName", "X", "Y", "Azimuth"],
        ["AAA_0001_X_a1", 10.1, 36.1, 0],
        ["AAA_0001_X_a2", 10.1, 36.1, 120],
        ["AAA_0001_X_b1", "", "", 0],
    ],
    "DB 2G": [["Cell Name", "X", "Y", "Azimuth"], ["AAA_0001_1", 10.1, 36.1, 0]],
}


def full_days(cell="AAA_0001_X_a1", days=range(1, 4), **kw):
    return [hour_row(d, h, cell, **kw) for d in days for h in range(24)]


# --- Columns -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("header", "field"),
    [
        ("Load of Physical Resource Blocks DL (%)", "prb"),
        ("DL PRB Load, total (%)", "prb"),
        ("Taux de charge PRB DL", "prb"),
        ("Ave DL User Thrput (kbps)", "throughput"),
        ("Débit utilisateur DL (Mbps)", "throughput"),
        ("Mean.ActiveUser.DL", "users"),
        ("Traffic Volume DL (GBytes)", "traffic"),
        ("Cell Name", "cell"),
        ("TA, average (m)", "distance"),
    ],
)
def test_general_words_name_a_kpi(header, field):
    found = {f.name for f in KPI_FIELDS if candidates(f, [header])}
    assert found == {field}


@pytest.mark.parametrize(
    "header",
    ["UL PRB Load", "PUSCH PRB load", "PRB.Avail.DL.Mean", "Mean number of users"],
)
def test_lookalikes_are_not_taken(header):
    names = {f.name for f in KPI_FIELDS if candidates(f, [header])}
    assert not names & {"prb", "throughput", "users", "traffic"}


def test_words_ignore_case_accents_signs_and_html():
    assert words("DL&amp;UL Débit(%)") == " dl ul debit "
    assert words("gNodeB Id") == " gnodeb id "


def test_settings_columns():
    headers = ["*Name of cell", "Cell local id", "Azimut (°)", "Electrical Downtilt",
               "Digital Tilt", "FreqBand", "UlBandWidth", "DlBandWidth", "DLEARFCN", "RS Power",
               "Max Transmit Power", "Antenna Height", "Cell Radius", "Latitude"]  # fmt: skip
    found = {n: headers[m[0].column] for n, m in match_all(SITE_FIELDS, headers, {}).items() if m}
    assert found == {
        "cell": "*Name of cell",
        "azimuth": "Azimut (°)",
        "electrical_tilt": "Electrical Downtilt",
        "band": "FreqBand",
        "bandwidth": "DlBandWidth",
        "channel": "DLEARFCN",
        "max_power": "Max Transmit Power",
        "height": "Antenna Height",
        "latitude": "Latitude",
    }


# --- Files -------------------------------------------------------------------


def test_csv_of_a_french_excel(tmp_path):
    path = tmp_path / "f"
    path.write_bytes("Cellule;Débit\r\nA;1,5\r\n".encode("cp1252"))
    (table,) = open_tables(path, "x.csv", tmp_path / "w")
    assert list(rows(table)) == [["Cellule", "Débit"], ["A", "1,5"]]


def test_workbook_in_a_zip_keeps_empty_cells(tmp_path):
    path = tmp_path / "f.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("export.xlsx", to_xlsx({"S": [["a", "", "c"], [1, "", "x"]]}))
    (table,) = open_tables(path, "f.zip", tmp_path / "w")
    assert list(rows(table)) == [["a", "", "c"], ["1", "", "x"]]


@pytest.mark.parametrize(
    ("content", "code"),
    [(b"  ", "empty"), (b"\x00\x01\x02binary", "not_a_table"), (b"a,b\n1,2\n", "not_recognised")],
)
def test_other_files_are_refused(box, content, code):
    meta = send(box, "f.csv", content)
    assert (meta["state"], meta["error"]) == ("refused", code)


# --- KPI cleaning ------------------------------------------------------------


def test_every_row_and_value_is_accounted_for(box):
    table = [
        HEADER,
        hour_row(13, 0, ok="1.0"),
        hour_row(13, 1, prb="NIL", thr="/0", users=""),
        hour_row(13, 2, prb="140", users="-1"),
        hour_row(13, 3, prb="abc"),
        ["not a date", *hour_row(13, 4)[1:]],
        hour_row(13, 5, cell="  "),
        [],
    ]
    meta = send(box, "kpi.csv", to_csv(table))
    assert meta["state"] == "ready"
    (report,) = meta["reports"]
    assert report["rows"] == {"read": 6, "bad_time": 1, "no_cell": 1, "kept": 4}
    assert report["values"]["prb"] == {"missing": 1, "unreadable": 1, "impossible": 1}
    assert report["values"]["users"] == {"missing": 1, "unreadable": 0, "impossible": 1}
    path = (box.draft / meta["id"] / report["path"]).as_posix()
    kept = duckdb.sql(f"SELECT prb, throughput, users FROM '{path}' ORDER BY ts").fetchall()
    assert kept == [(50, 9000, 1.5), (None, None, None), (None, 9000, None), (None, 9000, 1.5)]


def test_xlsx_and_csv_give_the_same_result(box):
    table = [HEADER, *full_days(days=[13, 14])]
    a = send(box, "a.csv", to_csv(table))
    b = send(box, "b.xlsx", to_xlsx({"S": table}))
    drop = ("table", "path")
    assert [{k: v for k, v in r.items() if k not in drop} for r in a["reports"]] == [
        {k: v for k, v in r.items() if k not in drop} for r in b["reports"]
    ]


def test_fraction_decimal_comma_and_megabits(box):
    header = [*HEADER]
    header[6] = "DL User Throughput(Mbps)"
    table = [
        header,
        *full_days(days=[13], prb="0,85", thr="4,5", users="2,75", gb="1,5", cqi="9,5"),
    ]
    meta = send(box, "k.csv", to_csv(table, ";"))
    path = (box.draft / meta["id"] / "kpi-0.parquet").as_posix()
    values = duckdb.sql(f"SELECT DISTINCT prb, throughput, users, traffic FROM '{path}'").fetchall()
    assert values == [(85, 4500, 2.75, 1.5)]


def test_date_order_is_proved_or_asked(box):
    def with_dates(*dates):
        return to_csv([HEADER, *([d, *hour_row(1, 0)[1:]] for d in dates)])

    def order(meta):
        return meta["reports"][0].get("date_order")

    assert order(send(box, "a.csv", with_dates("11-13-2026 14:00"))) == "mdy"
    in_a_row = with_dates("11-01-2026 00:00", "11-02-2026 00:00", "11-03-2026 00:00")
    assert order(send(box, "b.csv", in_a_row)) == "mdy"
    unclear = send(box, "c.csv", with_dates("11-12-2026 14:00"))
    assert unclear["state"] == "asking"
    assert unclear["reports"][0]["questions"][0]["kind"] == "date_order"
    both = send(box, "d.csv", with_dates("13-11-2026 00:00", "11-13-2026 00:00"))
    assert both["error"] == "mixed_dates"
    assert send(box, "e.csv", with_dates("11-2026"))["error"] == "monthly"


def test_two_versions_of_a_kpi(box):
    header = [*HEADER, "NW DL PRB Load(%)"]
    same = [header, *([*r, "50.0"] for r in full_days(days=[13]))]
    assert send(box, "same.csv", to_csv(same))["state"] == "ready"
    other = [header, *([*r, "61"] for r in full_days(days=[13]))]
    meta = send(box, "other.csv", to_csv(other))
    assert meta["state"] == "asking"
    (question,) = meta["reports"][0]["questions"]
    assert question["field"] == "prb"
    assert {o["header"] for o in question["options"]} == {"DL PRB Load(%)", "NW DL PRB Load(%)"}
    # The answer is kept: the next export with these headers asks nothing.
    box.remember_column("prb", "NW DL PRB Load(%)")
    meta = send(box, "next.csv", to_csv(other))
    assert meta["state"] == "ready"
    assert meta["reports"][0]["columns"]["prb"]["header"] == "NW DL PRB Load(%)"


def test_the_same_kpi_in_another_unit_is_no_question(box):
    header = [*HEADER, "Mean DL User Throughput"]
    header[6] = "User DL Throughput"
    table = [header, *([*r, r[6]] for r in full_days(days=[13], thr="0"))]
    for i, r in enumerate(table[1:], 1):
        r[6], r[-1] = f"{i * 1.5}", f"{i * 1500}"
    header[-1] = "Mean DL User Throughput (kbps)"
    meta = send(box, "k.csv", to_csv(table))
    assert meta["state"] == "ready"
    chosen = meta["reports"][0]["columns"]["throughput"]
    assert (chosen["header"], chosen["unit"]) == (header[-1], "kbps")


def test_a_unit_is_asked_once(box):
    header = [*HEADER]
    header[8] = "DL Traffic Volume"
    table = to_csv([header, *full_days(days=[13])])
    assert send(box, "k.csv", table)["state"] == "asking"
    box.remember_unit("traffic", "DL Traffic Volume", "MB")
    assert send(box, "k.csv", table)["reports"][0]["columns"]["traffic"]["unit"] == "MB"


def test_unit_missing_from_the_header_is_asked(box):
    header = [*HEADER]
    header[6] = "DL User Throughput"
    table = to_csv([header, *full_days(days=[13])])
    (question,) = send(box, "k.csv", table)["reports"][0]["questions"]
    assert (question["kind"], question["suggested"]) == ("unit", "kbps")
    meta = send(box, "k.csv", table, units={"throughput": "Mbps"})
    assert meta["state"] == "ready"
    assert meta["reports"][0]["columns"]["throughput"]["unit"] == "Mbps"


# --- Network -----------------------------------------------------------------


def prepared(box, tmp_path, name="N"):
    work = tmp_path / "work"
    result = store.prepare(box, name, work)
    return result, work / "dataset"


def check(result, code, field=None):
    return next(c for c in result["checks"] if c["code"] == code and c.get("field") == field)


def test_network_from_messy_files(box, tmp_path):
    lists = send(box, "sites.xlsx", to_xlsx(SITES))
    assert lists["state"] == "ready"
    first = [HEADER, *full_days(prb="60"), *full_days("AAA_0001_X_a2", node="AAA_0001_OLD")]
    send(box, "old.csv", to_csv(first))
    # Overlap: day 3 again with new values, the node renamed, a cell the list does not have,
    # and a cell of an unknown site.
    second = [
        HEADER,
        *full_days(days=[3, 4], prb="90", node="AAA_0001_NEW"),
        *full_days("BBB_0002_X_a3", days=[3, 4]),
        *full_days("ZZZ_0009_X_a1", days=[4]),
    ]
    send(box, "new.csv", to_csv(second))
    result, data = prepared(box, tmp_path)
    assert not result["blocked"], [c for c in result["checks"] if c["status"] == "fail"]

    cells = {c.cell_key: c for c in read_cells(data / "cells.csv")}
    assert set(cells) == {"AAA_0001_X_a1", "AAA_0001_X_a2", "AAA_0001_X_b1", "BBB_0002_X_a3"}
    placed = cells["BBB_0002_X_a3"]
    assert (placed.longitude, placed.latitude, placed.site_id) == (10.2, 36.2, "BBB_0002")
    assert cells["AAA_0001_X_b1"].longitude == 10.1  # no position of its own
    prb = {(d.cell_key, d.day): d.prb for d in read_cell_days(data / "cell_day.csv.gz")}
    assert [prb["AAA_0001_X_a1", f"2026-11-0{d}"] for d in (1, 2, 3, 4)] == [60, 60, 90, 90]
    assert len(prb) == 4 + 3 + 2
    assert result["totals"]["hours_repeated"] == 24
    assert result["totals"]["hours_conflicting"] == 24
    assert check(result, "cells_without_site")["count"] == 1
    assert check(result, "cells_placed_from_site")["count"] == 1
    assert check(result, "positions_swapped")["count"] == 1
    assert check(result, "assumed", "tilt")["count"] == 4
    assert {b["letter"] for b in result["bands_to_confirm"]} == {"a", "b"}
    manifest = json.loads((data / "manifest.json").read_text())
    assert manifest["is_synthetic"] is False
    assert (manifest["start"], manifest["end"]) == ("2026-11-01", "2026-11-04")


def test_busy_hour_is_the_hour_with_the_most_traffic(box, tmp_path):
    send(box, "s.xlsx", to_xlsx(SITES))
    table = [
        hour_row(5, h, gb="9" if h == 20 else "1", prb="88" if h == 20 else "95") for h in range(24)
    ]
    # The busiest hour of the second day has no load: the next one is used.
    second = [
        hour_row(
            6, h, gb="9" if h == 20 else "5" if h == 19 else "1", prb="NIL" if h == 20 else str(h)
        )
        for h in range(24)
    ]
    send(box, "k.csv", to_csv([HEADER, *table, *second]))
    _, data = prepared(box, tmp_path)
    assert [d.prb for d in read_cell_days(data / "cell_day.csv.gz")] == [88, 19]


def test_a_day_without_its_busiest_hours_is_unknown(box, tmp_path):
    send(box, "s.xlsx", to_xlsx(SITES))
    morning = [hour_row(4, h) for h in range(14)]
    short = [hour_row(5, h) for h in (20, 21, 22, 23)]
    send(box, "k.csv", to_csv([HEADER, *full_days(), *morning, *short]))
    result, data = prepared(box, tmp_path)
    assert {d.day for d in read_cell_days(data / "cell_day.csv.gz")} == {
        "2026-11-01",
        "2026-11-02",
        "2026-11-03",
    }
    assert result["totals"]["days_incomplete"] == 2
    assert result["peak_hours"] == {"4G": [20, 21, 22, 23]}


def test_only_the_last_28_days_are_used(box, tmp_path):
    send(box, "s.xlsx", to_xlsx(SITES))
    table = [
        [f"{d:02d}-{m}-2026 {h:02d}:00", *hour_row(1, h)[1:]]
        for m, last in ((10, 31), (11, 5))
        for d in range(1, last + 1)
        for h in range(24)
    ]
    send(box, "k.csv", to_csv([HEADER, *table]))
    result, _ = prepared(box, tmp_path)
    assert (result["days_in_files"], result["days_used"], result["first"]) == (36, 28, "2026-10-09")


def test_settings_complete_the_list(box, tmp_path):
    send(box, "s.xlsx", to_xlsx(SITES))
    settings = [
        ["eNodeB label", "Cell Name", "Azimuth", "Mechanical Downtilt", "Electrical Downtilt",
         "FreqBand", "DLEARFCN", "DlBandWidth", "Max Transmit Power", "Antenna Height", "Active"],
        ["AAA_0001_N", "AAA_0001_X_a1", "360", "1", "5", "20", "6300", "10M", "430", "0", "YES"],
        ["AAA_0001_N", "AAA_0001_X_a2", "120", "0", "3", "20", "6300", "2", "460", "25", "YES"],
        ["AAA_0001_N", "AAA_0001_X_c1", "120", "0", "3", "3", "1600", "20M", "460", "25", "NO"],
    ]  # fmt: skip
    send(box, "settings.csv", to_csv(settings))
    send(box, "k.csv", to_csv([HEADER, *full_days(), *full_days("BBB_0002_X_a3")]))
    result, data = prepared(box, tmp_path)
    cells = {c.cell_key: c for c in read_cells(data / "cells.csv")}
    one, two = cells["AAA_0001_X_a1"], cells["AAA_0001_X_a2"]
    assert (one.azimuth_deg, one.tilt_deg, one.band, one.bandwidth_mhz) == (0, 6, "L800", 10)
    assert (one.max_power_dbm, one.height_m) == (43, build.NEUTRAL_HEIGHT)
    assert (two.height_m, two.bandwidth_mhz) == (25, 10)  # "2" is a code: usual width of L800
    assert cells["BBB_0002_X_a3"].band == "L800"  # same letter as the known cells
    assert "AAA_0001_X_c1" not in cells  # switched off and without measures
    with (data / "cells.csv").open(newline="") as fh:
        assumed = {r["cell_key"]: r["assumed"].split("|") for r in csv.DictReader(fh)}
    assert assumed["AAA_0001_X_a1"] == ["height"]
    assert "band" in assumed["BBB_0002_X_a3"]


def test_lists_of_another_network_stop_the_import(box, tmp_path):
    send(box, "s.xlsx", to_xlsx(SITES))
    send(box, "k.csv", to_csv([HEADER, *full_days("QQQ_7777_X_a1")]))
    result, data = prepared(box, tmp_path)
    assert result["blocked"]
    assert check(result, "cells_without_site")["status"] == "fail"
    assert not data.exists()


def test_two_files_are_needed(box, tmp_path):
    send(box, "k.csv", to_csv([HEADER, *full_days()]))
    assert not box.state()["ready"]
    with pytest.raises(build.NotReady, match="no_sites"):
        prepared(box, tmp_path)


def test_dataset_is_what_the_loader_reads(box, tmp_path):
    send(box, "s.xlsx", to_xlsx(SITES))
    send(box, "k.csv", to_csv([HEADER, *full_days()]))
    _, data = prepared(box, tmp_path)
    with gzip.open(data / "cell_day.csv.gz", "rt") as fh:
        assert len(fh.readlines()) == 1 + 3
    from smart_capex_api.recommender import recommend

    congestion, _ = recommend(
        read_cells(data / "cells.csv"), read_cell_days(data / "cell_day.csv.gz")
    )
    assert congestion["AAA_0001_X_a1"].days_observed == 3


@pytest.mark.parametrize(
    ("text", "tech", "channel", "band"),
    [
        ("20", "4G", None, "L800"),
        ("n78", "5G", None, "N3500"),
        ("LTE 1800", "4G", None, "L1800"),
        ("", "4G", 6300, "L800"),
        ("", "5G", 640666, "N3500"),
        ("whatever", "4G", None, None),
    ],
)
def test_band_names(text, tech, channel, band):
    assert sites.band_name(text, tech, channel) == band


def test_file_identifiers_cannot_leave_the_folder(box):
    with pytest.raises(FileNotFoundError):
        box.folder("../../etc")
    with pytest.raises(UnreadableFile):
        path = box.root / "z.zip"
        box.root.mkdir(parents=True)
        with zipfile.ZipFile(path, "w") as z:
            z.writestr("../x.pdf", "x")
        open_tables(Path(path), "z.zip", box.root / "w")
