/**
 * The Ocean Live map styles for Nova: GET /api/maps/styles/oceanlive-dark.json and oceanlive-light.json.
 *
 * MapLibre style JSON for the Protomaps basemap tiles that our own server holds (hardware/valhalla/tiles.sh) and the
 * gateway hands out at /api/maps/tiles/v1/{z}/{x}/{y}.mvt. The layers come from the official @protomaps/basemaps
 * package (so they always match the tile schema), coloured with the Ocean Live palette from site/public/styles.css
 * (dark navy paper, deep-blue water, light ink labels; the route line Nova draws is cyan, so roads stay blue-grey and
 * never compete with it), then tuned for a car screen read at arm's length:
 *   - every label 30% larger, major roads and highways 25% wider
 *   - POIs only when zoomed right in (z16+), no house numbers, no one-way arrows, buildings from z14
 * Fonts and road-shield icons come from Protomaps' public assets (GitHub Pages, no key), matching the layers.
 * Attribution "© OpenStreetMap contributors, Protomaps" travels in the tile source, so MapLibre shows it.
 */
import { layers, namedFlavor, type Flavor } from "@protomaps/basemaps";

export const STYLE_NAMES = ["oceanlive-dark", "oceanlive-light"] as const;
export type StyleName = (typeof STYLE_NAMES)[number];

export const TILES_ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>, ' +
  '<a href="https://protomaps.com" target="_blank">Protomaps</a>';
export const GLYPHS_URL = "https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf";
export const SPRITE_URL = (flavor: "dark" | "light") => `https://protomaps.github.io/basemaps-assets/sprites/v4/${flavor}`;

/** Ocean Live tokens (site/public/styles.css). */
const OL = {
  deep: "#050F22",
  paperDeep: "#071A33",
  paper: "#0B2545",
  ink: "#EAF4FF",
  inkMuted: "#A9C4E0",
  dim: "#6F8CAD",
  cyan: "#5CE1E6",
};

function darkFlavor(): Flavor {
  const f = namedFlavor("dark");
  const roadCasing = OL.paperDeep;
  return {
    ...f,
    background: OL.paperDeep,
    earth: OL.paper,
    water: OL.deep,
    park_a: "#0D3049",
    park_b: "#0E344B",
    wood_a: "#0C2C47",
    wood_b: "#0C2C47",
    scrub_a: "#0C2A47",
    scrub_b: "#0C2A47",
    glacier: "#12325A",
    sand: "#102B4C",
    beach: "#12304F",
    hospital: "#10294C",
    industrial: "#0D2747",
    school: "#10294C",
    pedestrian: "#0E2A4C",
    aerodrome: "#0E2849",
    runway: "#1D3C63",
    zoo: "#0D2C47",
    military: "#0F2847",
    pier: "#1D3C63",
    buildings: "#12305A",
    // roads: blue-grey, brighter with importance; casings in the deep paper colour
    other: "#1B3A5E",
    minor_service: "#1B3A5E",
    minor_a: "#28486F",
    minor_b: "#22426A",
    link: "#3A5F8A",
    major: "#3A5F8A",
    highway: "#5A80AC",
    minor_service_casing: roadCasing,
    minor_casing: roadCasing,
    link_casing: roadCasing,
    major_casing_early: roadCasing,
    major_casing_late: roadCasing,
    highway_casing_early: roadCasing,
    highway_casing_late: roadCasing,
    tunnel_other: "#1A3557",
    tunnel_minor: "#1A3557",
    tunnel_link: "#25466D",
    tunnel_major: "#25466D",
    tunnel_highway: "#35587F",
    tunnel_other_casing: OL.deep,
    tunnel_minor_casing: OL.deep,
    tunnel_link_casing: OL.deep,
    tunnel_major_casing: OL.deep,
    tunnel_highway_casing: OL.deep,
    bridges_other: "#1B3A5E",
    bridges_minor: "#28486F",
    bridges_link: "#3A5F8A",
    bridges_major: "#3A5F8A",
    bridges_highway: "#5A80AC",
    bridges_other_casing: roadCasing,
    bridges_minor_casing: roadCasing,
    bridges_link_casing: roadCasing,
    bridges_major_casing: roadCasing,
    bridges_highway_casing: roadCasing,
    railway: "#2A4468",
    boundaries: OL.dim,
    // labels: light ink on a navy halo
    roads_label_minor: OL.inkMuted,
    roads_label_minor_halo: OL.paperDeep,
    roads_label_major: OL.ink,
    roads_label_major_halo: OL.paperDeep,
    ocean_label: OL.dim,
    subplace_label: OL.inkMuted,
    subplace_label_halo: OL.paperDeep,
    city_label: OL.ink,
    city_label_halo: OL.paperDeep,
    state_label: OL.dim,
    state_label_halo: OL.paperDeep,
    country_label: OL.inkMuted,
    address_label: OL.dim,
    address_label_halo: OL.paperDeep,
    landcover: {
      grassland: "#0D2E48",
      barren: "#0F2A4A",
      urban_area: "#0E2747",
      farmland: "#0D2C48",
      glacier: "#163862",
      scrub: "#0D2C47",
      forest: "#0C2F47",
    },
  };
}

function lightFlavor(): Flavor {
  const f = namedFlavor("light");
  return {
    ...f,
    water: "#A9D4F0",
    earth: "#EEF3F8",
    background: "#E3EBF3",
    highway: "#FFFFFF",
    highway_casing_early: "#7E9CBD",
    highway_casing_late: "#7E9CBD",
    major_casing_early: "#A9BCD1",
    major_casing_late: "#A9BCD1",
    city_label: OL.paper,
    roads_label_major: OL.paper,
    boundaries: OL.dim,
  };
}

const TEXT_SCALE = 1.3;
const ROAD_SCALE = 1.25;
/** Layers that get wider lines: major roads and highways, with their casings, bridges and tunnels. */
const WIDE = /^roads_(bridges_|tunnels_)?(major|highway)/;
/** Layers left out entirely: arrows and house numbers are noise on a car screen (and cost the Atom CPU). */
const DROP = new Set(["roads_oneway", "address_label"]);

/**
 * Multiplies the numbers a size property produces: a plain number, or the outputs of interpolate / step / case /
 * match (zoom expressions must stay at the top, so the factor goes into each output, never around the expression).
 */
export function scaleSize(v: unknown, k: number): unknown {
  if (typeof v === "number") return Math.round(v * k * 100) / 100;
  if (!Array.isArray(v) || typeof v[0] !== "string") return v;
  const [op, ...args] = v as [string, ...unknown[]];
  switch (op) {
    case "interpolate":
    case "interpolate-hcl":
    case "interpolate-lab":
      // [op, interpolation, input, stop, out, stop, out, ...]
      return [op, args[0], args[1], ...args.slice(2).map((a, i) => (i % 2 === 1 ? scaleSize(a, k) : a))];
    case "step":
      // [step, input, out0, stop, out, ...]
      return [op, args[0], scaleSize(args[1], k), ...args.slice(2).map((a, i) => (i % 2 === 1 ? scaleSize(a, k) : a))];
    case "case":
      // [case, cond, out, cond, out, ..., fallback]
      return [op, ...args.map((a, i) => (i % 2 === 1 || i === args.length - 1 ? scaleSize(a, k) : a))];
    case "match":
      // [match, input, label, out, label, out, ..., fallback]
      return [op, args[0], ...args.slice(1).map((a, i) => (i % 2 === 1 || i === args.length - 2 ? scaleSize(a, k) : a))];
    default:
      return v;
  }
}

type Layer = Record<string, any>;

/** The Ocean Live style. tilesUrl is the gateway's own .../{z}/{x}/{y}.mvt template. */
export function oceanLiveStyle(name: StyleName, tilesUrl: string, maxzoom = 15): Record<string, unknown> {
  const dark = name === "oceanlive-dark";
  const out: Layer[] = [];
  for (const l of layers("protomaps", dark ? darkFlavor() : lightFlavor(), { lang: "en" }) as Layer[]) {
    if (DROP.has(l.id)) continue;
    const layer: Layer = { ...l, layout: l.layout ? { ...l.layout } : undefined, paint: l.paint ? { ...l.paint } : undefined };
    if (layer.layout && "text-size" in layer.layout) layer.layout["text-size"] = scaleSize(layer.layout["text-size"], TEXT_SCALE);
    if (layer.type === "line" && WIDE.test(layer.id) && layer.paint && "line-width" in layer.paint) {
      layer.paint["line-width"] = scaleSize(layer.paint["line-width"], ROAD_SCALE);
    }
    if (layer.id === "pois") layer.minzoom = Math.max(layer.minzoom ?? 0, 16);
    if (layer.id === "buildings") layer.minzoom = Math.max(layer.minzoom ?? 0, 14);
    if (!layer.layout) delete layer.layout;
    if (!layer.paint) delete layer.paint;
    out.push(layer);
  }
  return {
    version: 8,
    name: dark ? "Ocean Live dark" : "Ocean Live light",
    metadata: { "oceanlive:palette": dark ? "navy" : "paper", "oceanlive:accent": OL.cyan },
    glyphs: GLYPHS_URL,
    sprite: SPRITE_URL(dark ? "dark" : "light"),
    sources: {
      protomaps: { type: "vector", tiles: [tilesUrl], minzoom: 0, maxzoom, attribution: TILES_ATTRIBUTION },
    },
    layers: out,
  };
}
