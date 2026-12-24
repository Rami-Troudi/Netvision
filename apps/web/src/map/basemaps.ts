// The three base maps. Everything comes from the files under /map, except the
// satellite images, which need the internet the first time a place is shown.
import { layers, namedFlavor } from "@protomaps/basemaps";
import maplibregl, { type ExpressionSpecification, type StyleSpecification } from "maplibre-gl";
import { Protocol } from "pmtiles";

export type Basemap = "streets" | "satellite" | "territory";

/** The map worker needs a full address. */
export const mapFile = (name: string) => `${window.location.origin}/map/${name}`;
export const tileFile = (name: string) => `pmtiles://${mapFile(`${name}.pmtiles`)}`;

export const STREETS = { type: "vector", url: tileFile("streets"), attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>' } as const;

/** Lets the map read ready-made tile files, piece by piece. */
export function readTileFiles() {
  maplibregl.addProtocol("pmtiles", new Protocol().tile);
}

/** French or Latin names: the map cannot join Arabic letters. */
export const LATIN_NAME: ExpressionSpecification = ["coalesce", ["get", "name:fr"], ["get", "name:en"], ["case", ["has", "script"], "", ["get", "name"]], ""];

const fonts = { glyphs: `${mapFile("fonts")}/{fontstack}/{range}.pbf` };
const background = { id: "background", type: "background", paint: { "background-color": "#EEEEEE" } } as const;

function streets(): StyleSpecification {
  const all = layers("streets", namedFlavor("light"), { lang: "fr" });
  for (const layer of all) {
    if (layer.type === "symbol" && JSON.stringify(layer.layout?.["text-field"] ?? "").includes('"name"')) {
      layer.layout = { ...layer.layout, "text-field": LATIN_NAME };
    }
  }
  return { version: 8, ...fonts, sprite: mapFile("sprites/light"), sources: { streets: STREETS }, layers: all };
}

const satellite = (): StyleSpecification => ({
  version: 8,
  ...fonts,
  sources: {
    satellite: {
      type: "raster", tiles: [`${window.location.origin}/satellite/{z}/{y}/{x}.jpg`], tileSize: 256, maxzoom: 14,
      attribution: '<a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017)',
    },
  },
  layers: [background, { id: "satellite", type: "raster", source: "satellite" }],
});

const territory = (): StyleSpecification => ({
  version: 8,
  ...fonts,
  sources: { tunisia: { type: "geojson", data: mapFile("tunisia.geojson") } },
  layers: [
    background,
    { id: "territory", type: "fill", source: "tunisia", filter: ["==", ["get", "part"], "land"], paint: { "fill-color": "#FFFFFF" } },
    { id: "territory-edge", type: "line", source: "tunisia", filter: ["==", ["get", "part"], "land"], paint: { "line-color": "#000000", "line-width": 1.5 } },
  ],
});

export const basemapStyle = (key: Basemap): StyleSpecification => ({ streets, satellite, territory })[key]();
