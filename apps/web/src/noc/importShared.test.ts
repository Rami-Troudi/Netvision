import { describe, expect, it } from "vitest";

import { csvText } from "./csv";
import { applyCsvMapping, classifyRow, parseCsvPreview, parseTimestamp } from "./dataWorker";
import { mergeSlices, observationStats, parseCellName, REFERENCE_SLICE, type ImportSlice } from "./importShared";

describe("reading a CSV file", () => {
  it("reads the semicolons and decimal commas of a French Excel", () => {
    const file = parseCsvPreview({ csvText: "cell_name;longitude;latitude;load\r\nA_1_a1;10,181;36,806;55,5\r\n" });
    expect(file.headers).toEqual(["cell_name", "longitude", "latitude", "load"]);
    expect(file.allRows[0]).toEqual({ cell_name: "A_1_a1", longitude: "10.181", latitude: "36.806", load: "55.5" });
    expect(file.inferredMapping).toMatchObject({ cell_name: "cell_name", longitude: "longitude" });
  });

  it("does not take a semicolon inside a quoted header for the delimiter", () => {
    expect(parseCsvPreview({ csvText: '"a;b;c;d",load\nx,"1,234"\n' }).allRows[0]).toEqual({ "a;b;c;d": "x", load: "1,234" });
  });

  it("keeps two columns of the same name apart", () => {
    expect(parseCsvPreview({ csvText: "cell,load,load\nA,11,99\n" }).allRows[0]).toEqual({ cell: "A", load: "11", "load (2)": "99" });
  });

  it("returns no row for an empty file or a header alone", () => {
    expect(parseCsvPreview({ csvText: "" })).toMatchObject({ headers: [], totalRows: 0, allRows: [] });
    expect(parseCsvPreview({ csvText: "cell,load\n" })).toMatchObject({ headers: ["cell", "load"], totalRows: 0 });
  });

  it("recognises KPI columns from general words in their names", () => {
    const file = parseCsvPreview({
      csvText: "Time,Cell Name,Physical Resource Blocks Load,DL User Thrput (kbps),Active User DL,Users RRC Connected,DL Traffic Volume,Reported CQI\n01-12-2026 10:00,A,90,1000,5,9,2,8\n",
    });
    expect(file.detectedType).toBe("kpi");
    expect(file.inferredMapping).toMatchObject({
      load: "Physical Resource Blocks Load",
      throughput: "DL User Thrput (kbps)",
      active_users: "Active User DL",
      rrc_users: "Users RRC Connected",
      traffic: "DL Traffic Volume",
      cqi: "Reported CQI",
    });
  });

  it("reads dates day first, and refuses a text without a year", () => {
    expect(parseTimestamp("05/12/2026 9:30")).toEqual(new Date(2026, 11, 5, 9, 30));
    expect(parseTimestamp("2026/12/05")).toEqual(new Date(2026, 11, 5));
    expect(parseTimestamp("32/12/2026").getTime()).toBeNaN();
    expect(parseTimestamp("row 5").getTime()).toBeNaN();
  });
});

describe("imported cells", () => {
  const mapping = { cell_name: "c", longitude: "lon", latitude: "lat", frequency_band: "b", load: "load", throughput: "thr", active_users: "u" };

  it("skips a row whose coordinates are off the globe, and says which", () => {
    const out = applyCsvMapping({ rows: [{ c: "A_1_a1", lon: "10", lat: "3680" }, { c: "A_1_a2", lon: "10", lat: "36" }], importType: "reference", mapping });
    expect(Object.keys(out.baseline)).toEqual(["A_1_a2"]);
    expect(out.errors).toEqual([{ row: 2, reason: "Longitude or latitude is out of range" }]);
  });

  it("uses the 10 Mbps limit for a 5G cell and 3 Mbps for 4G", () => {
    const row = { lon: "10", lat: "36", load: "90", thr: "8000", u: "6" };
    const out = applyCsvMapping({ rows: [{ ...row, c: "A_1_a1", b: "N3500" }, { ...row, c: "A_1_a2", b: "L1800" }], importType: "reference", mapping });
    expect(out.observations.A_1_a1).toMatchObject({ congested: true, root_cause: expect.stringContaining("below 10 Mbps") });
    expect(out.observations.A_1_a2.congested).toBe(false);
  });

  it("never calls a cell congested when its throughput is unknown", () => {
    expect(classifyRow({ load: 95, active_users: 9 }, {}, { is5g: true }).congestion).toBe(false);
  });

  it("gives a name of one or two parts its own site", () => {
    expect(parseCellName("D_1").siteName).toBe("D_1");
    expect(parseCellName("TN-1-S1-L800").siteName).toBe("TN-1-S1-L800");
    expect(parseCellName("DEMO_01_B2")).toEqual({ siteName: "DEMO_01", antenna: "b", cellNum: 2 });
  });
});

describe("files of one session", () => {
  const slice = (timestamp: string, observations: ImportSlice["observations"]): ImportSlice => ({ timestamp, observations, stats: observationStats(observations) });

  it("adds the cells of a second file to the same hour", () => {
    const [merged] = mergeSlices([slice("t", { a: { load: 40, congested: false } })], [slice("t", { b: { load: 90, congested: true } })]);
    expect(Object.keys(merged.observations)).toEqual(["a", "b"]);
    expect(merged.stats).toMatchObject({ cells_observed: 2, congested: 1, congestion_rate: 50, avg_load: 65 });
  });

  it("drops the cell list from the timeline once there are measurements", () => {
    expect(mergeSlices([slice("t", {})], [slice(REFERENCE_SLICE, {})]).map((s) => s.timestamp)).toEqual(["t"]);
    expect(mergeSlices([], [slice(REFERENCE_SLICE, {})])).toHaveLength(1);
  });
});

it("writes text that a spreadsheet does not run", () => {
  expect(csvText("=1+1")).toBe("'=1+1");
  expect(csvText(-3)).toBe("-3");
  expect(csvText('a,"b"')).toBe('"a,""b"""');
});
