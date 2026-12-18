import { writeFile } from "node:fs/promises";
import { MVTLoader } from "../apps/web/node_modules/@loaders.gl/mvt/dist/index.js";

const baseUrl = (process.env.TILE_AUDIT_BASE_URL ?? "http://localhost:43173").replace(/\/$/, "");
const outputPath = process.env.TILE_AUDIT_OUTPUT;
const acceptEncoding = "gzip";

async function json(path) {
  const response = await fetch(`${baseUrl}${path}`);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

function expand(template, z, x, y) {
  return template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
}

function parseTileCoordinates(path) {
  const match = path.match(/\/(\d+)\/(\d+)\/(\d+)(?:\?|$)/);
  return match ? { z: Number(match[1]), x: Number(match[2]), y: Number(match[3]) } : null;
}

async function auditTile(sample) {
  const url = `${baseUrl}${sample.path}`;
  const response = await fetch(url, { headers: { "Accept-Encoding": acceptEncoding } });
  const body = await response.arrayBuffer();
  const transferredBytes = Number(response.headers.get("content-length") ?? body.byteLength);
  const contentEncoding = response.headers.get("content-encoding") ?? "identity";
  let featureCount = null;
  let parseError = null;

  if (response.status === 200 && body.byteLength > 0) {
    try {
      const features = await MVTLoader.parse(body, { mvt: { shape: "geojson" } });
      featureCount = features.length;
    } catch (error) {
      parseError = error instanceof Error ? error.message : String(error);
    }
  }

  const classification = response.status !== 200 || parseError
    ? "UNKNOWN"
    : transferredBytes > 1_500_000 || (featureCount !== null && featureCount > 100_000)
      ? "HEAVY"
      : "OK";
  return {
    source: sample.source,
    url,
    ...parseTileCoordinates(sample.path),
    http_status: response.status,
    transferred_bytes: transferredBytes,
    decoded_bytes: body.byteLength,
    content_encoding: contentEncoding,
    feature_count: featureCount,
    classification,
    parse_error: parseError,
  };
}

const [population, roads] = await Promise.all([
  json("/api/v1/evidence/population-dots"),
  json("/api/v1/evidence/roads"),
]);

const samples = [
  {
    source: "population-dots",
    path: expand(population.tile_url, 6, 33, 25),
  },
  {
    source: "population-dots",
    path: expand(population.tile_url, 8, 135, 99),
  },
  {
    source: "population-dots",
    path: expand(population.tile_url, 10, 541, 409),
  },
  {
    source: "roads-major",
    path: expand(roads.lods.find((lod) => lod.id === "major").tile_url, 6, 33, 25),
  },
  {
    source: "roads-regional",
    path: expand(roads.lods.find((lod) => lod.id === "regional").tile_url, 8, 135, 102),
  },
  {
    source: "roads-detail",
    path: expand(roads.lods.find((lod) => lod.id === "detail").tile_url, 13, 4328, 3262),
  },
  {
    source: "administrative-governorates",
    path: "/tiles/vector/stage2-governorates/6/33/24",
  },
];

const evidence = {
  generated_at: new Date().toISOString(),
  base_url: baseUrl,
  request_accept_encoding: acceptEncoding,
  thresholds: { compressed_bytes_warning: 1_500_000, feature_count_warning: 100_000 },
  samples: await Promise.all(samples.map(auditTile)),
};

console.log(JSON.stringify(evidence, null, 2));
if (outputPath) await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");

if (evidence.samples.some((sample) => sample.classification === "HEAVY")) {
  console.error("HEAVY_TILE_REMEDIATION_REQUIRED");
  process.exitCode = 2;
}
