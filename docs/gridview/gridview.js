// GridView: a reusable three.js network renderer with three views of the same network.
//
//   3D        substations on a dark floor, lines on pylons, transformers, generators, loads,
//             power dots along every line, bloom glow on elements near or past a limit
//   2D        top-down: bus discs, line ribbons whose width is loading, generator and load glyphs
//   One-line  buses snapped to a grid as busbars, orthogonal routing, the same glyphs
//
// Usage:
//   const gv = new GridView(container, { onHover })
//   gv.setNetwork({ buses:[{x,y,kv,type,pd,label}], branches:[{f,t,xfmr}], gens:[{bus}] })
//   gv.setMode("3d" | "2d" | "oneline")
//   gv.setState({ vm:[], pf:[], loading:[] })     // per bus / per branch, any time
//   gv.setState({ ..., out:[k], mark:[k] })        // branches out of service (grey, no flow) / highlighted
//   gv.setState({ ..., busValue:[], busHalf })     // diverging bus colour from any signed value instead of |V|
//   gv.setReveal(p)                               // 0..1: build-in animation of the network
//   gv.setVoltageScale(halfWidth)                 // |V| colour: 1 ± halfWidth spans the map
//   gv.focus([busIndex, ...])                     // glide the camera onto these buses; gv.fit() for all
//   gv.setAutoRotate(on, speed)                   // slow turntable in 3D (default on, off for reduced motion)
//   gv.setScope(busIndex, hops)                   // draw only buses within `hops` branches of one bus; null for all
//   mountScopeControl(el, gv)                     // a bus picker and a hops input that drive setScope
//   gv.setScheme("hybrid" | "gray" | "kv" | "pu")    // colour scheme (colors.js; add your own with registerScheme)
//   gv.setLimits({ loading: {warn, viol, max}, vm: {lo, hi, warn, max} })  // what "nearing" and "violation" mean
//   mountSchemeControl(el, gv), mountLegend(el, gv, { extra })  // scheme bar and a legend that follows it
//
// Bus positions are any 2D layout (e.g. Kamada-Kawai); the one-line view snaps them to a grid.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { SCHEMES, DEFAULT_SCHEME, DEFAULT_LIMITS, makeContext } from "./colors.js";

export { SCHEMES, registerScheme, DEFAULT_LIMITS, KV_CLASSES, KV_UNKNOWN, STATUS, mix, statusLegend } from "./colors.js";

export const PALETTE = {
  dark: { bg: "#0b1016", floor: "#1b2836", floor2: "#121b25", grid: "#1f3044", gridMajor: "#30485f", line: "#3fd0bf", lineDim: "#1d6f68",
          over: "#ff5d6c", dot: "#e8fffb", pylon: "#5d6b7e", xfmr: "#9b8cff", gen: "#4ade80",
          load: "#c9c2b0", house: "#efe6cf", label: "#8a96a8", vlow: "#5b8def", vmid: "#eef1f6",
          vhigh: "#f2788a", out: "#7d8796", mark: "#f0abfc" },
  light: { bg: "#eef2f6", floor: "#c9d3de", floor2: "#dde4ec", grid: "#cfd8e2", gridMajor: "#b0bfcf", line: "#0f9e8e", lineDim: "#7cc9bf",
           over: "#e5384b", dot: "#0b5d55", pylon: "#7b8797", xfmr: "#7a68f0", gen: "#16a34a",
           load: "#8c8270", house: "#b9a57a", label: "#5b6576", vlow: "#3b6fd8", vmid: "#9aa5b5",
           vhigh: "#e0516a", out: "#9aa4b2", mark: "#a21caf" },
};

const WORLD = 100; // the layout is scaled to this span for ~14 buses, growing as sqrt(n)
const SPIN_IDLE = 3000; // ms after pointer activity before the 3D turntable resumes
const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3();
const tmpP = new THREE.Vector3(), tmpC = new THREE.Color(), XAXIS = new THREE.Vector3(1, 0, 0);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

function glyphTexture(kind, color) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.strokeStyle = g.fillStyle = color;
  g.lineWidth = 9;
  if (kind === "gen") {
    g.beginPath(); g.arc(64, 64, 52, 0, Math.PI * 2); g.stroke();
    g.beginPath();
    for (let i = 0; i <= 40; i++) {
      const x = 30 + (68 * i) / 40, y = 64 - 16 * Math.sin((i / 40) * Math.PI * 2);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.lineWidth = 7; g.stroke();
  } else if (kind === "load") { // arrow pointing +x (rotated into place)
    g.beginPath(); g.moveTo(124, 64); g.lineTo(60, 22); g.lineTo(60, 106); g.closePath(); g.fill();
  } else if (kind === "xfmr") {
    g.lineWidth = 8;
    g.beginPath(); g.arc(46, 64, 32, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(82, 64, 32, 0, Math.PI * 2); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function towerGeometry() {
  const mast = new THREE.CylinderGeometry(0.07, 0.32, 2.4, 4, 1, true);
  mast.translate(0, 1.2, 0);
  const arm = new THREE.BoxGeometry(1.3, 0.07, 0.07);
  arm.translate(0, 2.25, 0);
  const arm2 = new THREE.BoxGeometry(0.9, 0.06, 0.06);
  arm2.translate(0, 1.85, 0);
  return mergeGeometries([mast.toNonIndexed(), arm.toNonIndexed(), arm2.toNonIndexed()]);
}

export class GridView {
  constructor(container, opts = {}) {
    this.el = container;
    this.opts = opts;
    this.theme = "dark";
    this.mode = "3d";
    this.reveal = 1;
    this.vHalf = 0.05;
    this.schemeId = SCHEMES[opts.scheme] ? opts.scheme : DEFAULT_SCHEME;
    this.limits = structuredClone(DEFAULT_LIMITS);
    this.listeners = new Set(); // legend and scheme controls
    this.state = null;
    this.labelsOn = "auto";
    this.scope = null; this.shown = null; this.stub = new Set(); this.stubLabels = [];

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);
    this.labels = new CSS2DRenderer();
    Object.assign(this.labels.domElement.style, { position: "absolute", inset: "0", pointerEvents: "none" });
    container.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x0b1016, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(40, 90, 30);
    this.scene.add(sun);

    this.persp = new THREE.PerspectiveCamera(38, 1, 0.5, 2000);
    this.ortho = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
    this.camera = this.persp;
    this.controls = new OrbitControls(this.persp, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.enableZoom = false; // zoom with Ctrl/pinch or the buttons; the page scrolls
    this.controls.maxPolarAngle = Math.PI * 0.47;
    // turntable in 3D: on unless the user prefers reduced motion; pauses while the pointer is busy
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    this.spin = opts.autoRotate ?? !still;
    this.controls.autoRotateSpeed = opts.autoRotateSpeed ?? 0.5; // OrbitControls units: 2 = one turn in 30 s
    this.idleAt = 0; // pointer activity time; the turntable waits SPIN_IDLE ms after it

    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.persp);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.42, 0.45, 0.55);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.floor = new THREE.Group();
    this.scene.add(this.floor);
    this.dots = null;
    this.clock = new THREE.Clock();
    this.ray = new THREE.Raycaster();
    this.mouse = new THREE.Vector2(-9, -9);

    const dom = this.renderer.domElement;
    dom.addEventListener("wheel", (e) => {
      if (!(e.ctrlKey || e.metaKey)) { opts.onWheelHint?.(); return; }
      e.preventDefault();
      this.zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });
    dom.addEventListener("pointermove", (e) => {
      const r = dom.getBoundingClientRect();
      this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      this.mouseXY = [e.clientX - r.left, e.clientY - r.top];
      this.hoverDirty = true;
      this.idleAt = performance.now();
    });
    dom.addEventListener("pointerleave", () => { this.mouse.set(-9, -9); this.hoverDirty = true; this.idleAt = 0; });
    let down = null;
    dom.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; this.idleAt = performance.now(); });
    dom.addEventListener("wheel", () => { this.idleAt = performance.now(); }, { passive: true });
    dom.addEventListener("pointerup", (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || !opts.onPick) return;
      const r = dom.getBoundingClientRect();
      this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const h = this.pick();
      if (h) opts.onPick(h);
    });
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  // ------------------------------------------------------------------ public API
  setTheme(theme) {
    this.theme = theme;
    if (this.net) this.build();
    this.emit();
  }

  // colour scheme: an id from SCHEMES (see colors.js; add more with registerScheme)
  setScheme(id) {
    if (!SCHEMES[id]) throw new Error(`gridview: no colour scheme "${id}"`);
    this.schemeId = id;
    this.applyState();
    this.emit();
  }
  get scheme() { return this.schemeId; }

  // limits behind the status colours; partial, e.g. { loading: { viol: 1.2, warn: 1.0 } }
  setLimits(lim = {}) {
    const next = { loading: { ...this.limits.loading, ...lim.loading }, vm: { ...this.limits.vm, ...lim.vm } };
    if (JSON.stringify(next) === JSON.stringify(this.limits)) return;
    this.limits = next;
    this.applyState();
    this.emit();
  }
  getLimits() { return structuredClone(this.limits); }

  // the active scheme's legend rows: [{ label, shape: "bar" | "dot" | "grad", swatch, note, right }]
  legendItems() {
    if (!this.net) return [];
    return SCHEMES[this.schemeId].legend(this.colorContext());
  }

  // call fn() whenever the legend may change (scheme, theme, limits, network); returns an unsubscribe
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(this); }

  setNetwork(net) {
    this.net = net;
    const xs = net.buses.map((b) => b.x), ys = net.buses.map((b) => b.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1;
    this.world = WORLD * Math.max(1, Math.sqrt(net.buses.length / 14));
    this.base = net.buses.map((b) => new THREE.Vector2(((b.x - cx) / span) * this.world, ((b.y - cy) / span) * this.world));
    this.adj = net.buses.map(() => []);
    net.branches.forEach((br, k) => { this.adj[br.f].push(k); this.adj[br.t].push(k); });
    // build-in order: breadth first from the slack (or bus 0)
    const start = Math.max(0, net.buses.findIndex((b) => b.type === "slack"));
    const order = new Array(net.buses.length).fill(-1);
    const q = [start]; order[start] = 0; let n = 0;
    while (q.length) {
      const i = q.shift(); order[i] = n++;
      for (const k of this.adj[i]) {
        const j = net.branches[k].f === i ? net.branches[k].t : net.branches[k].f;
        if (order[j] < 0 && !q.includes(j)) { order[j] = -2; q.push(j); }
      }
    }
    this.order = order.map((o) => (o < 0 ? n++ : o)).map((o) => o / Math.max(1, net.buses.length - 1));
    this.state = null;
    this.scope = null;
    this.computeScope();
    this.build();
    this.fit();
    this.scopeUI?.refresh();
    this.emit();
  }

  setMode(mode) {
    this.mode = mode;
    if (this.net) { this.build(); this.fit(); }
  }

  setVoltageScale(half) { this.vHalf = Math.max(0.005, half); this.applyState(); }

  setReveal(p) { this.reveal = clamp01(p); this.applyState(); }

  setState(st) {
    const hadVm = !!this.state?.vm;
    this.state = st;
    this.applyState();
    if (hadVm !== !!st?.vm) this.emit(); // the legend words voltage rows only when |V| is shown
  }

  colorContext() {
    return makeContext({ net: this.net, state: this.state, limits: this.limits, theme: this.theme, pal: this.pal ?? PALETTE[this.theme], vHalf: this.vHalf });
  }

  // a scheme colour into the scene: in the bloomed 3D view, matte elements stay under the bloom
  // threshold and glowing ones are pushed over it
  sceneColor(hex, glow, out) {
    out.set(hex);
    if (!this.bloom.enabled) return out;
    const L = 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b; // linear luminance
    // just enough over the threshold (0.55) to bloom, so the hue survives tone mapping
    if (glow > 0) return out.multiplyScalar(Math.min(6, Math.max(1.15, (0.6 + 0.35 * glow) / Math.max(L, 0.02))));
    return L > 0.36 ? out.multiplyScalar(0.36 / L) : out;
  }

  // Slow turntable rotation in 3D. speed in OrbitControls units (2 = one turn in 30 s).
  setAutoRotate(on, speed) {
    this.spin = !!on;
    if (speed !== undefined) this.controls.autoRotateSpeed = speed;
  }

  get autoRotate() { return this.spin; }

  // Draw only the buses within `hops` branches of bus `center` (an index into buses), the branches
  // between them, and a short stub for each branch that leaves the area, labelled with its far bus.
  // setScope(null) draws everything. The one-line view lays the area out on its own, smaller grid.
  setScope(center, hops = 2) {
    if (!this.net) return;
    const ok = center !== null && center !== undefined && center >= 0 && center < this.net.buses.length;
    this.scope = ok ? { center, hops: Math.max(0, Math.floor(hops)) } : null;
    this.computeScope();
    this.build();
    this.fit();
  }

  // {center, hops, buses: [indices shown]} or null when everything is shown
  getScope() { return this.scope && { ...this.scope, buses: [...this.shown] }; }

  computeScope() {
    const net = this.net;
    if (!this.scope) { this.shown = null; this.stub = new Set(); return; }
    const dist = new Map([[this.scope.center, 0]]), q = [this.scope.center];
    while (q.length) {
      const i = q.shift(), d = dist.get(i);
      if (d >= this.scope.hops) continue;
      for (const k of this.adj[i]) {
        const j = net.branches[k].f === i ? net.branches[k].t : net.branches[k].f;
        if (!dist.has(j)) { dist.set(j, d + 1); q.push(j); }
      }
    }
    if (dist.size === net.buses.length) { this.shown = null; this.stub = new Set(); return; }
    this.shown = new Set(dist.keys());
    this.stub = new Set();
    net.branches.forEach((br, k) => { if (this.shown.has(br.f) !== this.shown.has(br.t)) this.stub.add(k); });
  }

  busIn(i) { return !this.shown || this.shown.has(i); }
  // branch drawn: both ends in the area, or a stub leaving it
  branchIn(k) { return !this.shown || this.stub.has(k) || (this.shown.has(this.net.branches[k].f) && this.shown.has(this.net.branches[k].t)); }
  // for a stub, [inside bus, outside bus]
  stubEnds(k) { const br = this.net.branches[k]; return this.shown.has(br.f) ? [br.f, br.t] : [br.t, br.f]; }

  zoomBy(f) {
    if (this.camera.isOrthographicCamera) {
      this.camera.zoom = Math.max(0.3, Math.min(12, this.camera.zoom * f));
      this.camera.updateProjectionMatrix();
    } else {
      const c = this.controls.target, p = this.camera.position;
      const d = p.clone().sub(c);
      const len = Math.max(8, Math.min(this.world * 6, d.length() / f));
      p.copy(c).add(d.setLength(len));
    }
  }

  fit() {
    if (!this.net) return;
    cancelAnimationFrame(this.focusAnim);
    this.focused = false; // the turntable runs again on the whole-network view
    const pts = this.pos.filter((_, i) => this.busIn(i));
    const box = new THREE.Box2().setFromPoints(pts.concat(this.extraPts || []));
    const size = box.getSize(new THREE.Vector2()), ctr = box.getCenter(new THREE.Vector2());
    const r = Math.max(size.x, size.y) / 2 + 8;
    this.controls.target.set(ctr.x, 0, ctr.y);
    if (this.mode === "3d") {
      this.camera = this.persp;
      this.persp.position.set(ctr.x, r * 2.05, ctr.y + r * 1.9);
      this.persp.up.set(0, 1, 0);
      this.controls.object = this.persp;
      this.controls.enableRotate = true;
      this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    } else {
      this.camera = this.ortho;
      this.ortho.position.set(ctr.x, 200, ctr.y + 0.001);
      this.ortho.up.set(0, 0, -1);
      this.ortho.zoom = 1;
      this.orthoHalf = (Math.max(size.x / this.aspect, size.y) / 2) * 1.12 + 12;
      this.controls.object = this.ortho;
      this.controls.enableRotate = false;
      this.controls.screenSpacePanning = true;
      this.controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      this.resize();
    }
    this.renderPass.camera = this.camera;
    this.controls.update();
  }

  // Glide the camera so the given buses (and a margin) fill the view, keeping the view direction.
  focus(buses, { margin = 14, ms = 900 } = {}) {
    if (!this.net || !buses?.length) return;
    // hold the camera still on a close-up: turning about it would swing the event out of view
    this.focused = true;
    const box = new THREE.Box2().setFromPoints(buses.map((i) => this.pos[i]));
    const size = box.getSize(new THREE.Vector2()), ctr = box.getCenter(new THREE.Vector2());
    const r = Math.max(size.x, size.y) / 2 + margin;
    const t0 = performance.now(), cam = this.camera, from = this.controls.target.clone();
    const to = new THREE.Vector3(ctr.x, 0, ctr.y);
    if (this.mode === "3d") {
      const off0 = cam.position.clone().sub(from);
      const off1 = off0.clone().setLength(Math.max(30, r * 2.8));
      const step = () => {
        const a = Math.min(1, (performance.now() - t0) / ms), e = a * a * (3 - 2 * a);
        this.controls.target.lerpVectors(from, to, e);
        cam.position.copy(this.controls.target).add(off0.clone().lerp(off1, e));
        if (a < 1) this.focusAnim = requestAnimationFrame(step);
      };
      cancelAnimationFrame(this.focusAnim); step();
    } else {
      // flat views: a wider margin, and at most 3x, so ribbons and busbars keep their proportions
      const rr = r * (this.mode === "oneline" ? 1.8 : 1.4);
      const z0 = cam.zoom, z1 = Math.max(1, Math.min(3, (this.orthoHalf || 50) / Math.max(rr, rr / this.aspect)));
      const p0 = cam.position.clone();
      const step = () => {
        const a = Math.min(1, (performance.now() - t0) / ms), e = a * a * (3 - 2 * a);
        this.controls.target.lerpVectors(from, to, e);
        cam.position.set(p0.x + (to.x - p0.x) * e, p0.y, p0.z + (to.z + 0.001 - p0.z) * e);
        cam.zoom = z0 + (z1 - z0) * e; cam.updateProjectionMatrix();
        if (a < 1) this.focusAnim = requestAnimationFrame(step);
      };
      cancelAnimationFrame(this.focusAnim); step();
    }
  }

  // ------------------------------------------------------------------ layout
  layout() {
    const net = this.net, n = net.buses.length;
    let pos = this.base.map((p) => p.clone());
    if (this.mode === "oneline") {
      const snapped = this.snapToGrid(pos.filter((_, i) => this.busIn(i)), [...Array(n).keys()].filter((i) => this.busIn(i)));
      pos = pos.map((p, i) => snapped.get(i) ?? p);
    }
    this.pos = pos;
    // direction away from neighbours, for generators and loads
    this.away = pos.map((p, i) => {
      const nb = this.adj[i].map((k) => (net.branches[k].f === i ? net.branches[k].t : net.branches[k].f));
      const m = new THREE.Vector2();
      nb.forEach((j) => m.add(pos[j]));
      if (nb.length) m.divideScalar(nb.length);
      const d = p.clone().sub(m);
      if (d.lengthSq() < 1e-6) d.set(0, 1);
      return d.normalize();
    });
    // busbar widths (one-line) and branch paths
    const deg = this.adj.map((a) => a.length);
    this.barW = deg.map((d) => Math.min(16, 5 + 1.6 * d));
    this.paths = net.branches.map((br, k) => this.branchPath(br, k));
    this.extraPts = [];
    this.genAt = new Map(); this.loadAt = new Map();
    const gensAt = new Set(net.gens.map((g) => g.bus));
    for (let i = 0; i < n; i++) {
      const b = net.buses[i];
      if (!this.busIn(i)) continue;
      if (this.mode === "oneline") {
        const w = this.barW[i];
        if (gensAt.has(i)) this.genAt.set(i, new THREE.Vector2(pos[i].x - w / 4, pos[i].y + 6.5));
        if (b.pd > 0) this.loadAt.set(i, new THREE.Vector2(pos[i].x + w / 4, pos[i].y + 6));
      } else {
        const a = this.away[i], d = this.mode === "3d" ? 7 : 6;
        const rot = (v, ang) => new THREE.Vector2(v.x * Math.cos(ang) - v.y * Math.sin(ang), v.x * Math.sin(ang) + v.y * Math.cos(ang));
        const both = gensAt.has(i) && b.pd > 0;
        if (gensAt.has(i)) this.genAt.set(i, pos[i].clone().add(rot(a, both ? 0.5 : 0).multiplyScalar(d)));
        if (b.pd > 0) this.loadAt.set(i, pos[i].clone().add(rot(a, both ? -0.5 : 0).multiplyScalar(d)));
      }
    }
    this.extraPts.push(...this.genAt.values(), ...this.loadAt.values());
  }

  // pos: positions of the buses `idx`; returns Map bus -> grid position
  snapToGrid(pos, idx) {
    const n = pos.length, cols = Math.max(2, Math.ceil(Math.sqrt(n * 1.5))), rows = Math.max(2, Math.ceil(n / cols) + 1);
    const GX = 22, GZ = 17;
    const xs = pos.map((p) => p.x), ys = pos.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const want = pos.map((p) => [((p.x - x0) / (x1 - x0 || 1)) * (cols - 1), ((p.y - y0) / (y1 - y0 || 1)) * (rows - 1)]);
    const taken = new Set(), cell = new Array(n);
    const ord = [...Array(n).keys()].sort((a, b) => this.adj[idx[b]].length - this.adj[idx[a]].length);
    for (const i of ord) {
      const [wx, wy] = want[i];
      let best = null, bd = Infinity;
      for (let c = 0; c < cols + 2; c++) for (let r = 0; r < rows + 2; r++) {
        if (taken.has(c + "," + r)) continue;
        const d = (c - wx) ** 2 + 1.3 * (r - wy) ** 2;
        if (d < bd) { bd = d; best = [c, r]; }
      }
      taken.add(best.join(",")); cell[i] = best;
    }
    return new Map(cell.map(([c, r], m) => [idx[m], new THREE.Vector2((c - cols / 2) * GX, (r - rows / 2) * GZ)]));
  }

  branchPath(br, k) {
    const A = this.pos[br.f], B = this.pos[br.t];
    if (this.stub.has(k)) return this.stubPath(k);
    if (this.mode !== "oneline") return [A.clone(), B.clone()];
    return this.onelinePath(br, k);
  }

  // where branch k leaves bus i, for ordering taps: the far bus, or for a stub a point far off
  // toward the outside bus's layout position
  farX(k, i) {
    const br = this.net.branches[k], o = br.f === i ? br.t : br.f;
    if (this.busIn(o)) return this.pos[o].x;
    return this.pos[i].x + Math.sign(this.base[o].x - this.base[i].x) * 1e3;
  }

  // a stub from the inside bus toward the outside one: straight in 2D/3D, a short vertical drop in one-line
  stubPath(k) {
    const [i, o] = this.stubEnds(k), A = this.pos[i];
    if (this.mode !== "oneline") {
      const d = this.base[o].clone().sub(this.base[i]);
      const L = Math.min(14, d.length() * 0.45);
      return [A.clone(), A.clone().add(d.normalize().multiplyScalar(Math.max(5, L)))];
    }
    const x = this.tapX(i, k), dir = this.base[o].y >= this.base[i].y ? 1 : -1;
    return [new THREE.Vector2(x, A.y), new THREE.Vector2(x, A.y + dir * 9)];
  }

  tapX(i, k) {
    const ks = this.adj[i].slice().sort((a, b) => this.farX(a, i) - this.farX(b, i) || a - b);
    const w = this.barW[i] * 0.8, m = ks.length, j = ks.indexOf(k);
    return this.pos[i].x + (m > 1 ? -w / 2 + (w * j) / (m - 1) : 0);
  }

  onelinePath(br, k) {
    const A = this.pos[br.f], B = this.pos[br.t];
    // taps along each busbar, ordered by where the far end lies
    const ax = this.tapX(br.f, k), bx = this.tapX(br.t, k);
    const lane = ((k * 7) % 5) - 2;
    if (Math.abs(A.y - B.y) < 1) {
      const mz = A.y - 5 - Math.abs(lane) * 1.3;
      return [new THREE.Vector2(ax, A.y), new THREE.Vector2(ax, mz), new THREE.Vector2(bx, mz), new THREE.Vector2(bx, B.y)];
    }
    const mz = (A.y + B.y) / 2 + lane * 1.1;
    return [new THREE.Vector2(ax, A.y), new THREE.Vector2(ax, mz), new THREE.Vector2(bx, mz), new THREE.Vector2(bx, B.y)];
  }

  // ------------------------------------------------------------------ scene build
  clearGroup(g) {
    g.traverse((o) => { o.geometry?.dispose?.(); if (o.material && !o.material.shared) o.material.dispose?.(); if (o.isCSS2DObject) o.element.remove(); });
    g.clear();
  }

  build() {
    const pal = PALETTE[this.theme];
    this.pal = pal;
    this.clearGroup(this.root);
    this.clearGroup(this.floor);
    this.scene.background = new THREE.Color(pal.bg);
    this.scene.fog = this.mode === "3d" ? new THREE.Fog(pal.bg, this.world * 1.8, this.world * 4.5) : null;
    this.bloom.enabled = this.mode === "3d" && this.theme === "dark";
    this.layout();
    const is3d = this.mode === "3d", flat = !is3d, net = this.net;

    // floor grid
    if (is3d) {
      // graph paper: fine lines, and a brighter major line every fifth; dim enough not to bloom
      const span = this.world * 9;
      const minor = new THREE.GridHelper(span, 90, pal.grid, pal.grid);
      const major = new THREE.GridHelper(span, 18, pal.gridMajor, pal.gridMajor);
      minor.position.y = -0.03;
      major.position.y = -0.02;
      for (const g of [minor, major]) { g.material.transparent = true; g.material.opacity = 0.9; this.floor.add(g); }
    } else {
      const grid = new THREE.GridHelper(this.world * 9, 180, pal.floor, pal.floor2);
      grid.position.y = -0.02;
      grid.material.transparent = true;
      grid.material.opacity = 0.35;
      this.floor.add(grid);
    }

    // ---- branch geometry: segments (InstancedMesh) along each path, plus pylons in 3D
    const segs = []; // {k, a:Vector3, b:Vector3, from0:fraction along path}
    const pylons = [];
    this.paths3 = net.branches.map((br, k) => {
      const p2 = this.paths[k];
      let pts;
      if (is3d && !br.xfmr) {
        const A = p2[0], B = p2[1], L = A.distanceTo(B);
        const nt = Math.max(1, Math.round(L / 7));
        pts = [new THREE.Vector3(A.x, 0.75, A.y)];
        for (let i = 1; i < nt; i++) {
          const t = i / nt, x = A.x + (B.x - A.x) * t, z = A.y + (B.y - A.y) * t;
          pts.push(new THREE.Vector3(x, 2.3, z));
          pylons.push({ x, z, ang: Math.atan2(B.y - A.y, B.x - A.x), k });
        }
        pts.push(new THREE.Vector3(B.x, 0.75, B.y));
      } else {
        pts = p2.map((p) => new THREE.Vector3(p.x, is3d ? 0.75 : 0.05, p.y));
      }
      // cumulative length
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
      for (let i = 1; i < pts.length; i++) segs.push({ k, a: pts[i - 1], b: pts[i], c0: cum[i - 1] / cum.at(-1), c1: cum[i] / cum.at(-1) });
      return { pts, cum, len: cum.at(-1) };
    });
    const segGeo = is3d ? new THREE.CylinderGeometry(1, 1, 1, 10, 1).rotateZ(Math.PI / 2)
                        : new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.segMesh = new THREE.InstancedMesh(segGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), segs.length);
    this.segMesh.setColorAt(0, tmpC.set(0xffffff));
    // instance matrices change every frame (reveal, loading), so a cached bounding sphere goes stale
    this.segMesh.frustumCulled = false;
    this.segs = segs;
    this.root.add(this.segMesh);

    if (is3d && pylons.length) {
      const pm = new THREE.InstancedMesh(towerGeometry(), new THREE.MeshStandardMaterial({ color: pal.pylon, metalness: 0.3, roughness: 0.6 }), pylons.length);
      pylons.forEach((p, i) => {
        tmpM.compose(tmpP.set(p.x, 0, p.z), tmpQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -p.ang + Math.PI / 2), tmpS.set(1, 1, 1));
        pm.setMatrixAt(i, tmpM);
      });
      pm.frustumCulled = false;
      this.pylonMesh = pm; this.pylons = pylons;
      this.root.add(pm);
    } else { this.pylonMesh = null; this.pylons = []; }

    // ---- buses
    this.busMesh = net.buses.map((b, i) => {
      let m;
      const hv = b.kv >= 200;
      if (is3d) {
        const r = hv ? 1.9 : 1.5;
        m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.08, 0.7, 40), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1, emissiveIntensity: 0.12 }));
        m.position.set(this.pos[i].x, 0.35, this.pos[i].y);
        const ring = new THREE.Mesh(new THREE.RingGeometry(r * 1.15, r * 1.3, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: pal.floor, transparent: true, opacity: 0.8 }));
        ring.position.y = -0.33;
        m.add(ring);
      } else if (this.mode === "2d") {
        const r = (hv ? 1.9 : 1.3) + Math.min(1.2, Math.sqrt(Math.max(0, b.pd)) / 12);
        m = new THREE.Mesh(new THREE.CircleGeometry(r, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ toneMapped: false }));
        m.position.set(this.pos[i].x, 0.3, this.pos[i].y);
      } else {
        m = new THREE.Mesh(new THREE.PlaneGeometry(this.barW[i], 1.1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ toneMapped: false }));
        m.position.set(this.pos[i].x, 0.3, this.pos[i].y);
      }
      m.userData.bus = i;
      this.root.add(m);
      return m;
    });

    // ---- labels
    const nShown = this.shown ? this.shown.size : net.buses.length;
    const showLabels = this.mode === "oneline" || (nShown <= 30 && (this.mode === "2d" || this.shown));
    this.labelObjs = [];
    if (showLabels) net.buses.forEach((b, i) => {
      const d = document.createElement("div");
      d.className = "gv-label";
      d.textContent = b.label ?? String(i + 1);
      d.style.color = pal.label;
      const o = new CSS2DObject(d);
      if (this.mode === "oneline") o.position.set(this.pos[i].x - this.barW[i] / 2 - 2.2, 0.3, this.pos[i].y);
      else o.position.set(this.pos[i].x + 2.6, 0.3, this.pos[i].y - 2.2);
      this.root.add(o);
      this.labelObjs.push(o);
    });
    // stubs leaving the area end in the far bus's name
    this.stubLabels = [];
    const labelled = new Set(); // parallel circuits to the same outside bus share one label
    for (const k of this.stub) {
      const [i0, o] = this.stubEnds(k), end = this.paths[k].at(-1);
      if (labelled.has(i0 + ">" + o)) continue;
      labelled.add(i0 + ">" + o);
      const d = document.createElement("div");
      d.className = "gv-label gv-stub";
      d.textContent = "→ " + (net.buses[o].label ?? String(o + 1));
      Object.assign(d.style, { color: pal.label, opacity: "0.75" });
      const lo = new CSS2DObject(d);
      lo.position.set(end.x, is3d ? 1.2 : 0.3, end.y + (this.mode === "oneline" ? Math.sign(end.y - this.pos[this.stubEnds(k)[0]].y) * 2 : 0));
      this.root.add(lo);
      this.stubLabels.push({ obj: lo, k });
    }

    // ---- transformers, generators, loads
    this.attach = []; // {obj, bus, k} for reveal
    const glyph = (kind, color, size) => {
      const mat = new THREE.MeshBasicMaterial({ map: glyphTexture(kind, color), transparent: true, depthWrite: false, toneMapped: false });
      return new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), mat);
    };
    const connector = (a, b, y, color) => {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(a.x, y, a.y), new THREE.Vector3(b.x, y, b.y)]);
      return new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }));
    };
    net.branches.forEach((br, k) => {
      if (!br.xfmr) return;
      const P = this.paths3[k], mid = this.pointAt(k, 0.5, new THREE.Vector3());
      let o;
      if (is3d) {
        o = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.3, 1.5), new THREE.MeshStandardMaterial({ color: pal.xfmr, emissive: pal.xfmr, emissiveIntensity: 0.35, roughness: 0.4 }));
        o.position.set(mid.x, 0.9, mid.z);
        const fins = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.25, 0.3), new THREE.MeshStandardMaterial({ color: pal.xfmr }));
        fins.position.y = 0.4; o.add(fins);
      } else {
        o = glyph("xfmr", pal.xfmr, 4.2);
        o.position.set(mid.x, 0.4, mid.z);
        const seg = P.pts.findIndex((p, i) => i > 0 && P.cum[i] / P.len >= 0.5);
        const a = P.pts[seg - 1], b = P.pts[seg];
        o.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
      }
      this.root.add(o);
      this.attach.push({ obj: o, k });
    });
    for (const [i, at] of this.genAt) {
      let o;
      if (is3d) {
        o = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.2, 1.5), new THREE.MeshStandardMaterial({ color: pal.gen, emissive: pal.gen, emissiveIntensity: 0.4, roughness: 0.35 }));
        body.position.y = 0.6; o.add(body);
        const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.3, 1.2, 12), new THREE.MeshStandardMaterial({ color: "#b8c4d2" }));
        stack.position.set(0.7, 1.6, 0); o.add(stack);
        o.position.set(at.x, 0, at.y);
        o.rotation.y = -Math.atan2(at.y - this.pos[i].y, at.x - this.pos[i].x);
      } else {
        o = glyph("gen", pal.gen, this.mode === "oneline" ? 4.2 : 3.6);
        o.position.set(at.x, 0.4, at.y);
      }
      const ln = connector(this.mode === "oneline" ? new THREE.Vector2(at.x, this.pos[i].y) : this.pos[i], at, is3d ? 0.6 : 0.1, pal.gen);
      this.root.add(o, ln);
      this.attach.push({ obj: o, bus: i }, { obj: ln, bus: i });
    }
    for (const [i, at] of this.loadAt) {
      let o;
      if (is3d) {
        o = new THREE.Group();
        const mat = new THREE.MeshStandardMaterial({ color: pal.house, roughness: 0.7 });
        [[0, 0, 1.1], [1.15, 0.4, 0.8], [-0.2, 1.1, 0.7]].forEach(([x, z, h]) => {
          const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, h, 0.9), mat);
          box.position.set(x - 0.4, h / 2, z - 0.4);
          o.add(box);
        });
        o.position.set(at.x, 0, at.y);
      } else {
        o = glyph("load", pal.load, 2.8);
        o.position.set(at.x + (this.mode === "oneline" ? 0 : 0), 0.4, at.y);
        const dir = this.mode === "oneline" ? Math.PI / 2 : Math.atan2(at.y - this.pos[i].y, at.x - this.pos[i].x);
        o.rotation.y = -dir;
      }
      const from = this.mode === "oneline" ? new THREE.Vector2(at.x, this.pos[i].y) : this.pos[i];
      const ln = connector(from, at, is3d ? 0.4 : 0.1, pal.load);
      this.root.add(o, ln);
      this.attach.push({ obj: o, bus: i }, { obj: ln, bus: i });
    }

    // ---- power dots
    this.dotSlots = [];
    net.branches.forEach((br, k) => {
      const n = Math.max(2, Math.round(this.paths3[k].len / (is3d ? 3.2 : 2.6)));
      for (let j = 0; j < n; j++) this.dotSlots.push({ k, u: j / n });
    });
    const dg = is3d ? new THREE.SphereGeometry(0.26, 10, 8) : new THREE.CircleGeometry(0.42, 12).rotateX(-Math.PI / 2);
    this.dots = new THREE.InstancedMesh(dg, new THREE.MeshBasicMaterial({ color: pal.dot, toneMapped: false }), this.dotSlots.length);
    this.dots.renderOrder = 3;
    this.dots.frustumCulled = false;
    this.root.add(this.dots);

    this.applyState();
  }

  pointAt(k, u, out) {
    const P = this.paths3[k];
    const s = clamp01(u) * P.len;
    let i = 1;
    while (i < P.cum.length - 1 && P.cum[i] < s) i++;
    const a = P.pts[i - 1], b = P.pts[i], L = P.cum[i] - P.cum[i - 1] || 1;
    return out.copy(a).lerp(b, (s - P.cum[i - 1]) / L);
  }

  // ------------------------------------------------------------------ state
  // 0..1 how far bus i / branch k has been built in; 0 outside the scope
  busReveal(i) { return this.busIn(i) ? clamp01((this.reveal - this.order[i] * 0.7) / 0.18) : 0; }
  branchReveal(k) {
    if (!this.branchIn(k)) return 0;
    const br = this.net.branches[k];
    const t0 = (this.stub.has(k) ? this.order[this.stubEnds(k)[0]] : Math.max(this.order[br.f], this.order[br.t])) * 0.7 + 0.06;
    return clamp01((this.reveal - t0) / 0.24);
  }

  vColor(vm, out, half = this.vHalf) {
    const p = this.pal, s = Math.max(-1, Math.min(1, (vm - 1) / half));
    out.set(p.vmid);
    return s < 0 ? out.lerp(tmpC.set(p.vlow), -s) : out.lerp(tmpC.set(p.vhigh), s);
  }

  applyState() {
    if (!this.net || !this.segMesh) return;
    const st = this.state, p = this.pal, is3d = this.mode === "3d";
    const col = new THREE.Color();
    const scheme = SCHEMES[this.schemeId], cx = this.colorContext();
    // buses: the page's busValue when it sends one, otherwise the scheme
    this.busMesh.forEach((m, i) => {
      let glow = 0;
      if (st?.busValue) this.vColor(1 + (st.busValue[i] ?? 0), col, st.busHalf || 1);
      else { const c = scheme.bus(i, cx); glow = c.glow ?? 0; col.set(c.color); }
      m.material.color.copy(col);
      if (m.material.emissive) { m.material.emissive.copy(col); m.material.emissiveIntensity = 0.12 + (this.bloom.enabled ? 0.75 * glow : 0); }
      const r = this.busReveal(i);
      m.scale.setScalar(Math.max(1e-3, r));
      m.visible = r > 0;
    });
    this.labelObjs.forEach((o, i) => (o.visible = this.busReveal(i) > 0.5));
    this.stubLabels.forEach((s) => (s.obj.visible = this.branchReveal(s.k) > 0.9));
    // segments: width (2D, one-line) or radius (3D) and colour from loading
    // branch colours from the scheme, once per branch; out of service and highlighted on top
    const lineCol = this.net.branches.map((_, k) => scheme.line(k, cx));
    this.outSet = new Set(st?.out ?? []);
    const outKey = [...this.outSet].sort().join(",");
    if (outKey !== this.outKey || !this.outMarks?.parent) {
      this.outKey = outKey;
      if (this.outMarks) this.clearGroup(this.outMarks);
      this.outMarks = new THREE.Group();
      this.root.add(this.outMarks);
      for (const k of this.outSet) {
        if (!this.branchIn(k)) continue;
        const d = document.createElement("div");
        d.className = "gv-out";
        d.textContent = "✕";
        Object.assign(d.style, { color: p.over, font: "700 15px system-ui, sans-serif", textShadow: `0 0 6px ${p.bg}` });
        const o = new CSS2DObject(d);
        o.position.copy(this.pointAt(k, 0.5, new THREE.Vector3()));
        o.position.y += is3d ? 1.2 : 0.5;
        this.outMarks.add(o);
      }
    }
    const markSet = new Set(st?.mark ?? []);
    this.segs.forEach((s, i) => {
      const isOut = this.outSet.has(s.k), isMark = markSet.has(s.k);
      const ld = isOut ? 0 : st?.loading?.[s.k] ?? 0.25;
      const rv = this.branchReveal(s.k);
      const grow = clamp01((rv - s.c0) / Math.max(1e-6, s.c1 - s.c0));
      const a = s.a, b = tmpP.copy(s.b).sub(s.a).multiplyScalar(grow).add(s.a);
      const L = a.distanceTo(b);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      let w = is3d ? 0.09 + 0.22 * clamp01(ld) : 0.28 + 1.25 * clamp01(ld);
      if (isOut) w = is3d ? 0.07 : 0.22;
      else if (isMark) w *= 1.6;
      if (L < 1e-4) tmpM.makeScale(0, 0, 0);
      else {
        const dir = b.clone().sub(a).normalize();
        tmpQ.setFromUnitVectors(XAXIS, dir);
        tmpM.compose(mid, tmpQ, tmpS.set(L, w, w));
      }
      this.segMesh.setMatrixAt(i, tmpM);
      const lc = lineCol[s.k];
      if (isOut) col.set(p.out);
      else if (isMark && !(lc.glow > 0)) this.sceneColor(p.mark, 0.3, col); // within limits: the mark colour
      else this.sceneColor(lc.color, lc.glow ?? 0, col);
      this.segMesh.setColorAt(i, col);
    });
    this.segMesh.instanceMatrix.needsUpdate = true;
    if (this.segMesh.instanceColor) this.segMesh.instanceColor.needsUpdate = true;
    // pylons and attachments follow the reveal
    if (this.pylonMesh) {
      this.pylons.forEach((py, i) => {
        const r = this.branchReveal(py.k);
        // a flattened (y = 0) pylon still draws, with NaN normals that bloom smears over the frame
        if (r < 1e-3) tmpM.makeScale(0, 0, 0);
        else tmpM.compose(tmpP.set(py.x, 0, py.z), tmpQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -py.ang + Math.PI / 2), tmpS.set(1, r, 1));
        this.pylonMesh.setMatrixAt(i, tmpM);
      });
      this.pylonMesh.instanceMatrix.needsUpdate = true;
    }
    for (const a of this.attach) {
      const r = a.k !== undefined ? this.branchReveal(a.k) : this.busReveal(a.bus);
      a.obj.visible = r > 0.6;
    }
    // dot speeds: |P| relative to the largest flow
    const pf = st?.pf;
    const pmax = pf ? Math.max(1e-6, ...pf.map(Math.abs)) : 1;
    this.flow = this.net.branches.map((_, k) => (pf && !this.outSet.has(k) ? pf[k] / pmax : 0));
  }

  // ------------------------------------------------------------------ frame loop
  tick() {
    const dt = Math.min(0.05, this.clock.getDelta());
    if (this.dots && this.flow) {
      const v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
      this.dotSlots.forEach((d, i) => {
        const f = this.flow[d.k], rv = this.branchReveal(d.k);
        if (Math.abs(f) < 0.02 || rv < 1) { tmpM.makeScale(0, 0, 0); this.dots.setMatrixAt(i, tmpM); return; }
        const speed = 3 + 22 * Math.abs(f); // world units per second
        d.u = (d.u + (Math.sign(f) * speed * dt) / this.paths3[d.k].len + 1) % 1;
        this.pointAt(d.k, d.u, v);
        v.y += this.mode === "3d" ? 0 : 0.2;
        const sc = 0.75 + 0.6 * Math.abs(f);
        tmpM.compose(v, tmpQ.identity(), tmpS.copy(one).multiplyScalar(sc));
        this.dots.setMatrixAt(i, tmpM);
      });
      this.dots.instanceMatrix.needsUpdate = true;
    }
    const turning = this.spin && this.mode === "3d" && !this.focused && performance.now() - this.idleAt > SPIN_IDLE;
    this.controls.autoRotate = turning;
    this.controls.update(dt);
    if (turning && this.mouse.x > -2) this.hoverDirty = true; // the scene moves under a still pointer
    if (this.hoverDirty) this.hover();
    if (this.bloom.enabled) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  }

  // {bus} or {branch} under the mouse, buses first; null for none
  pick() {
    if (!this.busMesh) return null;
    this.ray.setFromCamera(this.mouse, this.camera);
    const hb = this.ray.intersectObjects(this.busMesh.filter((m) => m.visible), false)[0];
    if (hb) return { bus: hb.object.userData.bus };
    // branches: the nearest segment on screen within 8 px (thin lines are hard to hit with a ray)
    const r = this.renderer.domElement.getBoundingClientRect();
    const mx = ((this.mouse.x + 1) / 2) * r.width, my = ((1 - this.mouse.y) / 2) * r.height;
    const scr = (v) => { tmpP.copy(v).project(this.camera); return [((tmpP.x + 1) / 2) * r.width, ((1 - tmpP.y) / 2) * r.height, tmpP.z]; };
    let best = null, bd = 8;
    for (const sg of this.segs) {
      if (this.branchReveal(sg.k) < 1) continue;
      const [ax, ay, az] = scr(sg.a), [bx, by, bz] = scr(sg.b);
      if (az > 1 || bz > 1) continue;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((mx - ax) * dx + (my - ay) * dy) / L2));
      const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
      if (d < bd) { bd = d; best = sg.k; }
    }
    return best === null ? null : { branch: best };
  }

  hover() {
    this.hoverDirty = false;
    if (!this.opts.onHover || !this.busMesh) return;
    const h = this.pick();
    this.opts.onHover(h?.bus ?? null, this.mouseXY, h?.branch ?? null);
  }

  resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.aspect = w / h;
    this.renderer.setSize(w, h);
    this.composer?.setSize(w, h);
    this.labels.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    const H = this.orthoHalf || 50;
    Object.assign(this.ortho, { left: -H * this.aspect, right: H * this.aspect, top: H, bottom: -H });
    this.ortho.updateProjectionMatrix();
  }
}

// A bus picker and a hops input that drive gv.setScope. The bus box is a small combobox of its own
// (a native <datalist> is unreliable in embedded browsers): type to filter, click or use the arrow
// keys and Enter to choose, or type a label or id and press Enter. An empty bus shows the whole
// network. Mount it once; it follows setNetwork.
export function mountScopeControl(el, gv, { hops = 2 } = {}) {
  el.classList.add("gv-scope");
  el.innerHTML = `<span class="gv-field">Around bus <span class="gv-combo"><input class="gv-bus" placeholder="all" autocomplete="off" spellcheck="false"
      role="combobox" aria-expanded="false" aria-autocomplete="list"><button class="gv-open" tabindex="-1" title="Choose a bus">▾</button>
      <div class="gv-opts" role="listbox" hidden></div></span></span>`
    + `<label>within <input class="gv-hops" type="number" min="0" max="99" step="1" value="${hops}"> hops</label>`
    + `<button class="gv-all" title="Show the whole network">All</button><span class="gv-n"></span>`;
  const bus = el.querySelector(".gv-bus"), hop = el.querySelector(".gv-hops"), n = el.querySelector(".gv-n");
  const opts = el.querySelector(".gv-opts"), combo = el.querySelector(".gv-combo");
  const labelOf = (b, i) => String(b.label ?? i + 1);
  const MAX = 300;
  let shown = [], cur = -1;
  const find = (txt) => {
    const t = txt.trim().toLowerCase();
    if (!t) return null;
    const bs = gv.net?.buses ?? [];
    let i = bs.findIndex((b, j) => labelOf(b, j).toLowerCase() === t);
    if (i < 0) i = bs.findIndex((b) => String(b.id ?? "").toLowerCase() === t);
    return i < 0 ? -1 : i;
  };
  const status = () => {
    const sc = gv.getScope(), N = gv.net?.buses.length ?? 0;
    n.textContent = sc ? `${sc.buses.length} of ${N} buses` : bus.value.trim() ? "" : `all ${N} buses`;
  };
  const apply = () => {
    const i = find(bus.value);
    bus.classList.toggle("bad", i === -1);
    if (i === -1) { n.textContent = "no such bus"; return; }
    gv.setScope(i, Number(hop.value) || 0);
    status();
  };
  // ---- the list
  const close = () => { opts.hidden = true; bus.setAttribute("aria-expanded", "false"); cur = -1; };
  const highlight = (c) => {
    cur = c;
    [...opts.children].forEach((o, j) => o.classList.toggle("cur", j === c));
    opts.children[c]?.scrollIntoView({ block: "nearest" });
  };
  const open = (filter = true) => {
    const bs = gv.net?.buses ?? [], t = filter ? bus.value.trim().toLowerCase() : "";
    const all = bs.map((b, i) => [labelOf(b, i), i]);
    const starts = all.filter(([l]) => l.toLowerCase().startsWith(t));
    const has = t ? all.filter(([l]) => !l.toLowerCase().startsWith(t) && l.toLowerCase().includes(t)) : [];
    shown = starts.concat(has);
    const more = shown.length - MAX;
    shown = shown.slice(0, MAX);
    opts.innerHTML = shown.length
      ? shown.map(([l]) => `<div role="option">${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</div>`).join("")
        + (more > 0 ? `<div class="gv-more">${more} more; type to narrow</div>` : "")
      : `<div class="gv-more">no match</div>`;
    opts.hidden = false;
    opts.scrollTop = 0;
    bus.setAttribute("aria-expanded", "true");
    highlight(shown.length && t ? 0 : -1);
  };
  const choose = (j) => { bus.value = shown[j][0]; close(); apply(); };
  opts.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the box
  opts.addEventListener("click", (e) => {
    const o = e.target.closest("[role=option]");
    if (o) choose([...opts.children].indexOf(o));
  });
  el.querySelector(".gv-open").onclick = (e) => {
    e.preventDefault();
    if (opts.hidden) { open(false); bus.focus(); } else close();
  };
  bus.addEventListener("click", () => opts.hidden && open(false));
  // (the bus box is not in a <label>: a click on an option would be forwarded to the box and reopen the list)
  bus.addEventListener("input", () => open());
  bus.addEventListener("blur", () => setTimeout(close, 120));
  bus.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (opts.hidden) open(false);
      const m = shown.length;
      if (m) highlight(e.key === "ArrowDown" ? (cur + 1) % m : (cur - 1 + m) % m);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!opts.hidden && cur >= 0) choose(cur);
      else { close(); apply(); }
    } else if (e.key === "Escape") close();
  });
  document.addEventListener("pointerdown", (e) => { if (!combo.contains(e.target)) close(); });
  hop.addEventListener("change", () => { if (bus.value.trim()) apply(); });
  el.querySelector(".gv-all").onclick = () => { bus.value = ""; bus.classList.remove("bad"); close(); gv.setScope(null); status(); };
  const ctl = {
    refresh() { bus.value = ""; bus.classList.remove("bad"); close(); status(); },
    set(busIndex, h) { if (h !== undefined) hop.value = h; bus.value = busIndex === null ? "" : labelOf(gv.net.buses[busIndex], busIndex); apply(); },
  };
  gv.scopeUI = ctl;
  ctl.refresh();
  return ctl;
}

const escHTML = (x) => String(x).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

// A small segmented bar with one button per registered colour scheme (SCHEMES, in registration
// order). The choice is kept in localStorage under `store` (pass store: null to not keep it).
export function mountSchemeControl(el, gv, { store = "gridview-scheme" } = {}) {
  try {
    const saved = store && localStorage.getItem(store);
    if (saved && SCHEMES[saved] && saved !== gv.scheme) gv.setScheme(saved);
  } catch { /* storage blocked: start from the default */ }
  el.classList.add("seg", "small", "gv-schemes");
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", "Colour scheme");
  const draw = () => {
    el.innerHTML = Object.entries(SCHEMES).map(([id, s]) =>
      `<button type="button" data-s="${escHTML(id)}" title="${escHTML(s.title)}" aria-pressed="${id === gv.scheme}"${id === gv.scheme ? ' class="on"' : ""}>${escHTML(s.label)}</button>`).join("");
  };
  el.onclick = (e) => {
    const b = e.target.closest("button[data-s]");
    if (!b) return;
    gv.setScheme(b.dataset.s);
    try { if (store) localStorage.setItem(store, b.dataset.s); } catch { /* not kept */ }
  };
  gv.onChange(() => {
    for (const b of el.children) { const on = b.dataset.s === gv.scheme; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); }
  });
  draw();
  return { refresh: draw };
}

// Fills `el` (a .legend) with the active scheme's rows, then the page's own `extra` rows (HTML,
// or a function of gv returning HTML), and redraws them when the scheme, theme, limits or
// network change. Returns { refresh } for pages whose extra rows change on their own.
export function mountLegend(el, gv, { extra = "" } = {}) {
  const row = (r) => {
    const sw = r.shape === "grad" ? `<i class="grad" style="background:${r.swatch}"></i>`
      : `<i${r.shape === "bar" ? ' class="bar"' : ""} style="background:${r.swatch}"></i>`;
    const note = r.note ? `<span class="gv-note">${escHTML(r.note)}</span>` : "";
    return `<div title="${escHTML(r.note ?? "")}">${escHTML(r.label)}${note}${sw}${r.right ? escHTML(r.right) : ""}</div>`;
  };
  const draw = () => {
    const more = typeof extra === "function" ? extra(gv) : extra;
    el.innerHTML = gv.legendItems().map(row).join("") + (more ? `<hr class="gv-sep">${more}` : "");
  };
  gv.onChange(draw);
  draw();
  return { refresh: draw };
}
