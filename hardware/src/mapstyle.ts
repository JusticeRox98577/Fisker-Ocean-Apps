/**
 * The Ocean Live map styles for Nova: GET /api/maps/styles/oceanlive-dark.json and oceanlive-light.json.
 *
 * MapLibre style JSON for the Protomaps basemap tiles that our own server holds (hardware/valhalla/tiles.sh) and the
 * gateway hands out at /api/maps/tiles/v1/{z}/{x}/{y}.mvt. The layers come from the official @protomaps/basemaps
 * package (so they always match the tile schema), recoloured for a car screen read at arm's length:
 *   - oceanlive-dark (night): slate land, darker water, light grey-blue roads brightening with importance, darker
 *     casings, white labels on near-black halos; oceanlive-light (day): pale land, blue water, white and amber roads
 *     with dark casings, near-black labels on white halos. Nova picks one by sunrise/sunset and draws its route line
 *     on top in the theme accent with a contrasting casing.
 *   - every label 30% larger with 2 px halos, road names in medium weight, minor road names from z14
 *   - minor roads 80% wider, major roads and highways 40% wider (casings widen with them)
 *   - POIs only when zoomed right in (z16+), no house numbers, no one-way arrows, solid buildings from z14
 * styleVersion() is a content hash of the served style; the style list puts it in the URL so cars refetch on change.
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

/** Ocean Live tokens (site/public/styles.css) for metadata; the map palettes below are tuned for contrast. */
const OL = { cyan: "#5CE1E6" };

/**
 * Night: water clearly darker than land, land a mid-dark slate, roads light grey-blue that brighten with importance
 * (highways warm), casings darker than land, white labels on near-black halos. Contrast is checked in the tests:
 * roads vs land >= 3:1, labels vs halo >= 7:1.
 */
export const DARK = {
  water: "#08131F",
  earth: "#26313F",
  background: "#1E2733",
  park: "#22403A",
  wood: "#223A35",
  scrub: "#283B37",
  landuse: "#2C3746",
  buildings: "#3B4A5E",
  casing: "#111821",
  other: "#6A7C92",
  minor: "#7D8FA6",
  link: "#B9C7D9",
  major: "#B9C7D9",
  highway: "#E8C27A",
  tunnel: "#4E5D70",
  rail: "#6B7788",
  boundary: "#8C9AAD",
  label: "#FFFFFF",
  labelMinor: "#E6ECF3",
  labelDim: "#C9D3DF",
  waterLabel: "#9CC3E6",
  halo: "#0B1118",
};

/** Day: pale warm land, clear blue water, white minor roads and warm major roads with dark casings, near-black labels. */
export const LIGHT = {
  water: "#8EC1E6",
  earth: "#F1EEE8",
  background: "#E6E2DA",
  park: "#CFE5C8",
  wood: "#C2DDBB",
  scrub: "#D6E6CC",
  landuse: "#E9E5DD",
  buildings: "#D9D2C6",
  casingMinor: "#7A8696",
  casingMajor: "#9A7432",
  casingHighway: "#8E4A12",
  other: "#FFFFFF",
  minor: "#FFFFFF",
  link: "#FFE4A8",
  major: "#FFE4A8",
  highway: "#F7B05B",
  tunnel: "#E3E3E3",
  tunnelCasing: "#9AA3AE",
  rail: "#8A929C",
  boundary: "#7F8C9C",
  label: "#141B24",
  labelMinor: "#252E3A",
  labelDim: "#3D4756",
  waterLabel: "#1A5480",
  halo: "#FFFFFF",
};

function darkFlavor(): Flavor {
  const f = namedFlavor("dark");
  const c = DARK;
  return {
    ...f,
    background: c.background,
    earth: c.earth,
    water: c.water,
    park_a: c.park,
    park_b: c.park,
    wood_a: c.wood,
    wood_b: c.wood,
    scrub_a: c.scrub,
    scrub_b: c.scrub,
    glacier: "#3A4A5C",
    sand: "#343A40",
    beach: "#383C40",
    hospital: c.landuse,
    industrial: c.landuse,
    school: c.landuse,
    pedestrian: c.landuse,
    aerodrome: c.landuse,
    runway: "#4A5668",
    zoo: c.park,
    military: c.landuse,
    pier: "#4A5668",
    buildings: c.buildings,
    other: c.other,
    minor_service: c.other,
    minor_a: c.minor,
    minor_b: c.minor,
    link: c.link,
    major: c.major,
    highway: c.highway,
    minor_service_casing: c.casing,
    minor_casing: c.casing,
    link_casing: c.casing,
    major_casing_early: c.casing,
    major_casing_late: c.casing,
    highway_casing_early: c.casing,
    highway_casing_late: c.casing,
    tunnel_other: c.tunnel,
    tunnel_minor: c.tunnel,
    tunnel_link: c.tunnel,
    tunnel_major: c.tunnel,
    tunnel_highway: "#8A7A58",
    tunnel_other_casing: c.casing,
    tunnel_minor_casing: c.casing,
    tunnel_link_casing: c.casing,
    tunnel_major_casing: c.casing,
    tunnel_highway_casing: c.casing,
    bridges_other: c.other,
    bridges_minor: c.minor,
    bridges_link: c.link,
    bridges_major: c.major,
    bridges_highway: c.highway,
    bridges_other_casing: c.casing,
    bridges_minor_casing: c.casing,
    bridges_link_casing: c.casing,
    bridges_major_casing: c.casing,
    bridges_highway_casing: c.casing,
    railway: c.rail,
    boundaries: c.boundary,
    roads_label_minor: c.labelMinor,
    roads_label_minor_halo: c.halo,
    roads_label_major: c.label,
    roads_label_major_halo: c.halo,
    ocean_label: c.waterLabel,
    subplace_label: c.labelDim,
    subplace_label_halo: c.halo,
    city_label: c.label,
    city_label_halo: c.halo,
    state_label: c.labelDim,
    state_label_halo: c.halo,
    country_label: c.labelDim,
    address_label: c.labelDim,
    address_label_halo: c.halo,
    landcover: {
      grassland: "rgba(38, 60, 52, 1)",
      barren: "rgba(52, 56, 60, 1)",
      urban_area: "rgba(46, 55, 68, 1)",
      farmland: "rgba(40, 58, 52, 1)",
      glacier: "rgba(70, 86, 104, 1)",
      scrub: "rgba(42, 60, 54, 1)",
      forest: "rgba(34, 62, 54, 1)",
    },
  };
}

function lightFlavor(): Flavor {
  const f = namedFlavor("light");
  const c = LIGHT;
  return {
    ...f,
    background: c.background,
    earth: c.earth,
    water: c.water,
    park_a: c.park,
    park_b: c.park,
    wood_a: c.wood,
    wood_b: c.wood,
    scrub_a: c.scrub,
    scrub_b: c.scrub,
    glacier: "#FFFFFF",
    sand: "#EDE5CF",
    beach: "#F0E6C8",
    hospital: "#F0DEDC",
    industrial: "#E2E0E6",
    school: "#EEE6D6",
    pedestrian: c.landuse,
    aerodrome: "#E0E0E6",
    runway: "#C8CBD2",
    zoo: c.park,
    military: "#E4E0D8",
    pier: "#D8D4CC",
    buildings: c.buildings,
    other: c.other,
    minor_service: c.other,
    minor_a: c.minor,
    minor_b: c.minor,
    link: c.link,
    major: c.major,
    highway: c.highway,
    minor_service_casing: c.casingMinor,
    minor_casing: c.casingMinor,
    link_casing: c.casingMajor,
    major_casing_early: c.casingMajor,
    major_casing_late: c.casingMajor,
    highway_casing_early: c.casingHighway,
    highway_casing_late: c.casingHighway,
    tunnel_other: c.tunnel,
    tunnel_minor: c.tunnel,
    tunnel_link: c.tunnel,
    tunnel_major: c.tunnel,
    tunnel_highway: "#F3D3AC",
    tunnel_other_casing: c.tunnelCasing,
    tunnel_minor_casing: c.tunnelCasing,
    tunnel_link_casing: c.tunnelCasing,
    tunnel_major_casing: c.tunnelCasing,
    tunnel_highway_casing: c.tunnelCasing,
    bridges_other: c.other,
    bridges_minor: c.minor,
    bridges_link: c.link,
    bridges_major: c.major,
    bridges_highway: c.highway,
    bridges_other_casing: c.casingMinor,
    bridges_minor_casing: c.casingMinor,
    bridges_link_casing: c.casingMajor,
    bridges_major_casing: c.casingMajor,
    bridges_highway_casing: c.casingHighway,
    railway: c.rail,
    boundaries: c.boundary,
    roads_label_minor: c.labelMinor,
    roads_label_minor_halo: c.halo,
    roads_label_major: c.label,
    roads_label_major_halo: c.halo,
    ocean_label: c.waterLabel,
    subplace_label: c.labelDim,
    subplace_label_halo: c.halo,
    city_label: c.label,
    city_label_halo: c.halo,
    state_label: c.labelDim,
    state_label_halo: c.halo,
    country_label: c.labelDim,
    address_label: c.labelDim,
    address_label_halo: c.halo,
    landcover: {
      grassland: "rgba(214, 232, 204, 1)",
      barren: "rgba(240, 232, 214, 1)",
      urban_area: "rgba(230, 226, 218, 1)",
      farmland: "rgba(226, 236, 210, 1)",
      glacier: "rgba(255, 255, 255, 1)",
      scrub: "rgba(222, 234, 208, 1)",
      forest: "rgba(196, 222, 190, 1)",
    },
  };
}

const TEXT_SCALE = 1.3;
/** Major roads and highways, with their casings, bridges and tunnels: wider lines. */
const WIDE = /^roads_(bridges_|tunnels_)?(major|highway)/;
const WIDE_SCALE = 1.4;
/** Minor roads, links and service roads: the stock widths are hairlines at z14 on a car screen. */
const MINOR = /^roads_(bridges_|tunnels_)?(minor|link|other)/;
const MINOR_SCALE = 1.8;
/** Label halos: thick enough to read over any road or building. */
const HALO_WIDTH = 2;
/** Road names in the medium weight (Protomaps' fonts include it). */
const ROAD_LABEL_FONT = ["Noto Sans Medium"];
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
    if (layer.type === "symbol" && layer.paint && "text-halo-width" in layer.paint) layer.paint["text-halo-width"] = HALO_WIDTH;
    if (layer.type === "line" && layer.paint) {
      // casings draw around the road with line-gap-width = the road's width: both widen together
      const k = WIDE.test(layer.id) ? WIDE_SCALE : MINOR.test(layer.id) ? MINOR_SCALE : 1;
      for (const p of ["line-width", "line-gap-width"]) if (k !== 1 && p in layer.paint) layer.paint[p] = scaleSize(layer.paint[p], k);
    }
    if (layer.id === "roads_labels_minor" || layer.id === "roads_labels_major") layer.layout["text-font"] = ROAD_LABEL_FONT;
    if (layer.id === "roads_labels_minor") layer.minzoom = Math.min(layer.minzoom ?? 15, 14);
    if (layer.id === "buildings" && layer.paint) layer.paint["fill-opacity"] = 1;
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

const versions = new Map<string, string>();

/**
 * A short content hash of the style as served (FNV-1a, 2 x 32 bits, hex). It goes into the style URLs and the
 * style_versions map of /api/maps/tiles, so Nova keys its cached style by it and picks up a changed style on the next
 * map open, without an app update.
 */
export function styleVersion(name: StyleName, tilesUrl: string): string {
  const key = `${name} ${tilesUrl}`;
  let v = versions.get(key);
  if (!v) {
    const text = JSON.stringify(oceanLiveStyle(name, tilesUrl));
    let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = Math.imul(b ^ c, 0x01000193 + 2) >>> 0;
    }
    v = a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0").slice(0, 4);
    versions.set(key, v);
  }
  return v;
}
