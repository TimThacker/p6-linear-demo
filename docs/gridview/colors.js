// gridview colour schemes.
//
// A scheme decides the colour, and the 3D glow, of every bus and branch, and the legend rows
// that explain it. GridView asks the active scheme once per element whenever the state changes:
//
//   scheme.line(k, c) -> { color: "#rrggbb", glow: 0..1 }   branch k
//   scheme.bus(i, c)  -> { color: "#rrggbb", glow: 0..1 }   bus i
//   scheme.legend(c)  -> [{ label, swatch, shape, note }]   rows for mountLegend
//
// `c` is the context below (see makeContext): the network, the state, the limits, the theme,
// and helpers for voltage classes and limit status. glow 0 keeps an element matte; above 0 it
// blooms in the dark 3D view, so the built-in schemes glow only what is near or past a limit.
//
// Add a scheme with registerScheme("id", { label, title, line, bus, legend }); it then shows in
// mountSchemeControl and can be chosen with gv.setScheme("id"). GridView itself draws out-of-
// service branches grey and highlighted ("mark") branches in the mark colour when they are
// within limits, and colours buses from state.busValue when a page sends one, whatever the scheme.

// ------------------------------------------------------------------ limits and status

// Loading is a fraction of the branch rating; |V| is in pu. "warn" opens the approaching band
// below the limit; "max" is how far past the limit the colour reaches its darkest red.
export const DEFAULT_LIMITS = {
  loading: { warn: 0.9, viol: 1.0, max: 1.5 },
  vm: { lo: 0.95, hi: 1.05, warn: 0.01, max: 0.05 },
};

// approaching a limit: yellow to orange; past it: light red to dark red
export const STATUS = {
  dark: { warn0: "#ffd84d", warn1: "#ff8a1f", viol0: "#ff8a8a", viol1: "#c1121f" },
  light: { warn0: "#d9a900", warn1: "#ea6c00", viol0: "#f26b6b", viol1: "#8f0b16" },
};

// Severity: null within limits; 0..1 across the approaching band; 1..2 from the limit to "max".
export function loadingSeverity(ld, L) {
  if (ld == null || !(ld >= L.warn)) return null;
  if (ld <= L.viol) return Math.min(0.999, (ld - L.warn) / Math.max(1e-9, L.viol - L.warn)); // at the limit is not past it
  return 1 + clamp01((ld - L.viol) / Math.max(1e-9, L.max - L.viol));
}

// ``V.lo`` and ``V.hi`` are numbers (one band for every bus) or arrays over the buses (a band per bus,
// as from an N-1 calibration); a bus whose entry is null is not monitored (e.g. PV and slack buses).
export function voltageSeverity(vm, V, i) {
  if (vm == null) return null;
  const lo = Array.isArray(V.lo) ? V.lo[i] : V.lo, hi = Array.isArray(V.hi) ? V.hi[i] : V.hi;
  if (lo == null || hi == null) return null;
  const d = Math.max(lo - vm, vm - hi); // > 0 outside the band
  if (d < -V.warn) return null;
  if (d <= 0) return Math.min(0.999, (d + V.warn) / Math.max(1e-9, V.warn));
  return 1 + clamp01(d / Math.max(1e-9, V.max));
}

export function statusColor(sev, theme) {
  const s = STATUS[theme] ?? STATUS.dark;
  return sev < 1 ? mix(s.warn0, s.warn1, sev) : mix(s.viol0, s.viol1, sev - 1);
}

export const statusGlow = (sev) => (sev < 1 ? 0.3 + 0.3 * sev : 0.75 + 0.25 * (sev - 1));

// ------------------------------------------------------------------ voltage classes

// Cool hues only, so no class reads as a warning. `min` is the lowest nominal kV in the class.
export const KV_CLASSES = [
  { min: 600, label: "765 kV", dark: "#d8b4fe", light: "#7e22ce", grey: 0 },
  { min: 400, label: "500 kV", dark: "#a78bfa", light: "#5b21b6", grey: 1 },
  { min: 300, label: "345 kV", dark: "#60a5fa", light: "#1d4ed8", grey: 2 },
  { min: 200, label: "230 kV", dark: "#4ade80", light: "#15803d", grey: 3 },
  { min: 100, label: "115–161 kV", dark: "#2dd4bf", light: "#0f766e", grey: 4 },
  { min: 1e-6, label: "below 100 kV", dark: "#94a3b8", light: "#475569", grey: 5 },
];
export const KV_UNKNOWN = { label: "kV not in case", dark: "#7dd3c7", light: "#0f9e8e", grey: 3 };
const GREYS = {
  dark: ["#eef1f5", "#d2d7df", "#b5bcc7", "#99a1ad", "#7f8794", "#68707c"],
  light: ["#1f252d", "#353c46", "#4b535e", "#626a76", "#79818c", "#9099a4"],
};

export function kvClass(kv) {
  return KV_CLASSES.find((c) => kv >= c.min) ?? KV_UNKNOWN;
}

// ------------------------------------------------------------------ colour helpers

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const rgbCache = new Map();
function rgb(hex) {
  let v = rgbCache.get(hex);
  if (!v) {
    const n = parseInt(hex.slice(1), 16);
    v = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    rgbCache.set(hex, v);
  }
  return v;
}
const hex2 = (x) => Math.round(x).toString(16).padStart(2, "0");

// a + (b - a) t, in sRGB
export function mix(a, b, t) {
  const p = rgb(a), q = rgb(b);
  t = clamp01(t);
  return `#${hex2(p[0] + (q[0] - p[0]) * t)}${hex2(p[1] + (q[1] - p[1]) * t)}${hex2(p[2] + (q[2] - p[2]) * t)}`;
}

// ------------------------------------------------------------------ the context a scheme sees

// GridView builds one per state change. Schemes should read through it, not GridView itself.
export function makeContext({ net, state, limits, theme, pal, vHalf }) {
  const kvOf = net.buses.map((b) => (b.kv > 0 ? b.kv : 0));
  const c = {
    net, state, limits, theme, pal,
    hasVm: !!state?.vm,
    hasLoading: !!state?.loading,
    loading: (k) => state?.loading?.[k],
    vm: (i) => state?.vm?.[i],
    busKv: (i) => kvOf[i],
    // a branch's class is its higher-voltage end (a transformer takes its HV side)
    lineKv: (k) => Math.max(kvOf[net.branches[k].f], kvOf[net.branches[k].t]),
    kvClass: (kv) => (kv > 0 ? kvClass(kv) : KV_UNKNOWN),
    kvColor: (kv) => c.kvClass(kv)[theme] ?? c.kvClass(kv).dark,
    greyFor: (kv) => GREYS[theme][c.kvClass(kv).grey],
    // limit status of an element as { color, glow }, or null when it is within limits
    lineStatus: (k) => c.status(loadingSeverity(c.loading(k), limits.loading)),
    busStatus: (i) => c.status(voltageSeverity(c.vm(i), limits.vm, i)),
    status: (sev) => (sev == null ? null : { color: statusColor(sev, theme), glow: statusGlow(sev) }),
    // fade a colour toward the background (0 = unchanged, 1 = background)
    dim: (hex, t) => mix(hex, pal.bg, t),
    // diverging |V| colour: low blue, 1 pu neutral, high pink, spanning 1 ± vHalf
    vColor: (vm) => {
      const s = Math.max(-1, Math.min(1, (vm - 1) / vHalf));
      return s < 0 ? mix(pal.vmid, pal.vlow, -s) : mix(pal.vmid, pal.vhigh, s);
    },
    mix,
    // voltage classes present in the network, highest first, for legends
    classesPresent: () => {
      const seen = new Map();
      for (const kv of kvOf) { const k = c.kvClass(kv); seen.set(k.label, k); }
      return [...KV_CLASSES, KV_UNKNOWN].filter((k) => seen.has(k.label));
    },
  };
  return c;
}

// ------------------------------------------------------------------ legend rows shared by schemes

const pct = (x) => `${Math.round(x * 100)} %`;

// the two status rows, worded from the limits in force
export function statusLegend(c) {
  const s = STATUS[c.theme] ?? STATUS.dark, L = c.limits.loading, V = c.limits.vm;
  const band = Array.isArray(V.lo) || Array.isArray(V.hi) ? "its bus's band" : `${V.lo}–${V.hi}`;
  const vNear = c.hasVm ? ` · |V| within ${V.warn} pu of ${band}` : "";
  const vOut = c.hasVm ? ` · |V| outside ${band}` : "";
  return [
    { label: "nearing limit", shape: "grad", swatch: `linear-gradient(90deg,${s.warn0},${s.warn1})`, note: `${pct(L.warn)}–${pct(L.viol)}${vNear}` },
    { label: "violation", shape: "grad", swatch: `linear-gradient(90deg,${s.viol0},${s.viol1})`, note: `${pct(L.viol)} → ${pct(L.max)}+${vOut}` },
  ];
}

function kvLegend(c, colorOf) {
  return c.classesPresent().map((k) => ({ label: k.label, shape: "bar", swatch: colorOf(k) }));
}

// ------------------------------------------------------------------ the built-in schemes

export const SCHEMES = {};

export function registerScheme(id, scheme) {
  for (const f of ["line", "bus", "legend"]) {
    if (typeof scheme[f] !== "function") throw new Error(`gridview scheme "${id}" needs a ${f}() function`);
  }
  SCHEMES[id] = { label: id, title: "", ...scheme };
  return SCHEMES[id];
}

// Voltage-class hues, dimmed, so the problems stand out in full colour and glow.
registerScheme("hybrid", {
  label: "Hybrid",
  title: "Voltage classes dimmed; elements near or past a limit in full colour and glowing",
  line: (k, c) => c.lineStatus(k) ?? { color: c.dim(c.kvColor(c.lineKv(k)), 0.4), glow: 0 },
  bus: (i, c) => c.busStatus(i) ?? { color: c.dim(c.kvColor(c.busKv(i)), 0.25), glow: 0 },
  legend: (c) => [...kvLegend(c, (k) => c.dim(k[c.theme], 0.4)), ...statusLegend(c)],
});

// High-performance HMI (ISA-101 style): greys by voltage class, colour only for a problem.
registerScheme("gray", {
  label: "Gray",
  title: "Grays by voltage class; the only colour is a limit problem (ISA-101 style)",
  line: (k, c) => c.lineStatus(k) ?? { color: c.greyFor(c.lineKv(k)), glow: 0 },
  bus: (i, c) => c.busStatus(i) ?? { color: c.greyFor(c.busKv(i)), glow: 0 },
  legend: (c) => [...kvLegend(c, (k) => GREYS[c.theme][k.grey]), ...statusLegend(c)],
});

// Voltage-class hues at full strength, as on a utility system map.
registerScheme("kv", {
  label: "kV",
  title: "Each voltage class in its own colour; limit status replaces it",
  line: (k, c) => c.lineStatus(k) ?? { color: c.kvColor(c.lineKv(k)), glow: 0 },
  bus: (i, c) => c.busStatus(i) ?? { color: c.kvColor(c.busKv(i)), glow: 0 },
  legend: (c) => [...kvLegend(c, (k) => k[c.theme]), ...statusLegend(c)],
});

// Per-unit studies: voltage class ignored. Lines brighten with loading, buses show |V|.
registerScheme("pu", {
  label: "p.u.",
  title: "Per unit: voltage class ignored; line brightness is loading, bus colour is |V|",
  line: (k, c) => c.lineStatus(k) ?? { color: c.mix(c.pal.lineDim, c.pal.line, 0.3 + 0.7 * clamp01((c.loading(k) ?? 0.25) / c.limits.loading.warn)), glow: 0 },
  bus: (i, c) => c.busStatus(i) ?? { color: c.vColor(c.vm(i) ?? 1), glow: 0 },
  legend: (c) => [
    { label: "line loading", shape: "grad", swatch: `linear-gradient(90deg,${c.pal.lineDim},${c.pal.line})`, note: `0–${pct(c.limits.loading.warn)}` },
    ...(c.hasVm ? [{ label: "|V| low", shape: "grad", swatch: `linear-gradient(90deg,${c.pal.vlow},${c.pal.vmid},${c.pal.vhigh})`, right: "high" }] : []),
    ...statusLegend(c),
  ],
});

export const DEFAULT_SCHEME = "hybrid";
