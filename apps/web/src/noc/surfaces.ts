// The coloured surfaces of the Layers panel, ready-made as image tiles, and their legends.
import { t } from "./text";

export interface Surface {
  name: string;
  /** Below this zoom the file has no tile. */
  minzoom: number;
  classes?: Array<[string, string]>;
  ramp?: { colors: string[]; from: string; to: string };
}

/** By name of the tile file. The elevation has none: the map colours the relief itself. */
export const SURFACES: Record<string, Surface> = {
  "population-2024": { name: t("Population grid (INS 2024)"), minzoom: 0, ramp: { colors: ["#440154", "#3B528B", "#21918C", "#5EC962", "#FDE725"], from: "0", to: "60" } },
  "population-ghs": {
    name: t("Population grid (GHS-POP)"), minzoom: 0,
    ramp: { colors: ["#440154", "#482878", "#3E4989", "#31688E", "#26828E", "#1F9E89", "#35B779", "#6ECE58", "#B5DE2B", "#FDE725"], from: "0", to: "60" },
  },
  "built-up": { name: t("Built-up surface"), minzoom: 4, ramp: { colors: ["#FFF5EB", "#FDD0A2", "#FD8D3C", "#D94801", "#7F2704"], from: "0", to: "1100" } },
  urbanisation: {
    name: t("Degree of urbanization"), minzoom: 0,
    classes: [["#D90429", t("Urban center")], ["#F77F00", t("Dense cluster")], ["#FCBF49", t("Semi-dense cluster")], ["#EAE2B7", t("Suburban")], ["#588157", t("Rural cluster")], ["#3A5A40", t("Low density rural")], ["#344E41", t("Very low density")], ["#0077B6", t("Water")]],
  },
  "land-cover": {
    name: t("Land cover"), minzoom: 5,
    classes: [["#006400", t("Trees")], ["#FFBB22", t("Shrubs")], ["#FFFF4C", t("Grass")], ["#F096FF", t("Crops")], ["#FA0000", t("Built-up")], ["#B4B4B4", t("Bare or sparse")], ["#0064C8", t("Water")], ["#0096A0", t("Wetland")]],
  },
  elevation: { name: t("Elevation"), minzoom: 5, ramp: { colors: ["#333399", "#00B3B3", "#7FE57F", "#FFFE98", "#AA926B", "#FFFFFF"], from: "0 m", to: "980 m" } },
};

/** Heights in metres, one step per colour of the legend. */
export const ELEVATION_STEPS = SURFACES.elevation.ramp!.colors.flatMap((color, i, all) => [(980 * i) / (all.length - 1), color]);
