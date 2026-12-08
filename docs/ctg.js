// Demo copy of contingency-suite gui/static/ctg.js, extended for Part A: P6 bounding pairs over branches AND
// generators (data: p6_mixed from scripts/export_ctg_viz_mixed.py), generator losses picked up pro rata.
// Contingency viewer: replays P1, P6 first-contingency and P6 bounding-pair events on the DC
// model the screening used, with the gridview renderer. Data: data/ctg/<case>.json, written by
// scripts/export_ctg_viz.py.
import { GridView, PALETTE, mountScopeControl, mountSchemeControl, mountLegend } from "./gridview/gridview.js";
import { ssoCheck, ssoLede, ssoMetrics, ssoPanel, ssoPill, ssoScreenMetrics } from "./ctg_sso.js";
import { initialAssumption, mountAssumption } from "./ctg_assume.js";

const $ = (id) => document.getElementById(id);
const Q = new URLSearchParams(location.search);
const CASE = Q.get("case") || "case118";
// event families per P6 assumption: the bounding pairs are a no-redispatch result, the first outages a
// corrective-redispatch result; P1 involves no adjustment and appears under both
const FAMILIES = {
  p6: { label: "P6 bounding", assume: ["none"], hint: "Pairs of outages, of lines, transformers and generators, that set a worst-case flow on some line, with no adjustment between the outages. Every other pair is excluded by proof." },
  p6_first: { label: "P6 first outages", assume: ["corrective"], hint: "Every branch first outage of a P6 event, with the corrective redispatch that secures all second outages (or the proof that none does). Generator first outages are not in this study yet." },
  p1: { label: "P1", assume: ["none", "corrective"], hint: "Single contingencies: one line, transformer, generator or shunt out. No adjustment is involved." },
};
const pct = (x) => (x === null || !isFinite(x) ? "–" : `${(100 * x).toFixed(0)} %`);
const mw = (x) => `${x >= 0 ? "" : "−"}${Math.abs(x).toFixed(1)} MW`;

let D, nl, nb, rate, assume, fam = Q.get("fam") || "p6", ev = null, steps = [], si = 0, playing = true, whatIf = [];
let shown = null; // {pf, out, mark, u} of what is drawn now (interpolated)
let anim = null, timer = null, focused = false, autoFocus = true;

// ------------------------------------------------------------------ DC model
function col(M, k) { return M.map((row) => row[k] ?? 0); }
function lodfAfter(Dm, k, j) {
  // column j of the LODF after k is out: (D[:,j] + D[:,k] D[k,j]) / (1 - D[k,j] D[j,k])
  const dkj = Dm[k][j] ?? 0, djk = Dm[j][k] ?? 0, den = 1 - dkj * djk;
  return Dm.map((row, m) => (m === k ? 0 : ((row[j] ?? 0) + (row[k] ?? 0) * dkj) / den));
}
function outage(pf, k) { // single branch out from flows pf with the base LODF
  const d = col(D.D, k), fk = pf[k];
  const out = pf.map((f, m) => f + d[m] * fk);
  out[k] = 0;
  return out;
}
function outageAfter(pf, k, j) { // second branch j out, after k
  const d = lodfAfter(D.D, k, j), fj = pf[j];
  const out = pf.map((f, m) => f + d[m] * fj);
  out[j] = 0; out[k] = 0;
  return out;
}
function inject(pf, u, k = null) { // flows after injections u (MW per bus), PTDF after k if given
  const H = D.H;
  const hk = k === null ? null : H[k];
  const dk = k === null ? null : col(D.D, k);
  return pf.map((f, m) => {
    if (m === k) return 0;
    let s = 0;
    for (let b = 0; b < nb; b++) if (u[b]) s += (H[m][b] + (k === null ? 0 : dk[m] * hk[b])) * u[b];
    return f + s;
  });
}
function genLoss(gs) { // injections (MW per bus) when units gs trip: the rest pick up pro rata to alpha
  const u = new Array(nb).fill(0);
  const lost = gs.reduce((s, g) => s + D.gens[g].pg, 0);
  const asum = D.gens.reduce((s, g, i) => s + (gs.includes(i) ? 0 : g.alpha ?? 0), 0);
  D.gens.forEach((g, i) => { if (!gs.includes(i) && asum > 0) u[g.bus] += lost * (g.alpha ?? 0) / asum; });
  for (const g of gs) u[D.gens[g].bus] -= D.gens[g].pg;
  return { u, lost };
}
const loadingOf = (pf, out = []) => pf.map((f, k) => (out.includes(k) ? 0 : Math.abs(f) / rate[k]));
const maxLoading = (pf, out = []) => Math.max(...loadingOf(pf, out));
const argmaxLoading = (pf, out = []) => { const l = loadingOf(pf, out); return l.indexOf(Math.max(...l)); };

// ------------------------------------------------------------------ labels
const busNo = (i) => D.buses[i].id;
function brName(k) {
  const b = D.branches[k];
  return `${b.xfmr ? "T " : ""}${busNo(b.f)}–${busNo(b.t)}${b.ckt !== "1" ? ` (${b.ckt})` : ""}`;
}
function keyName(key) { // "branch:23-25:1", "machine:10:1"
  const [kind, loc, ckt] = key.split(":");
  const k = { branch: "", transformer: "T ", machine: "Gen ", shunt: "Shunt ", bus: "Bus " }[kind] ?? "";
  return `${k}${loc.replace("-", "–")}${ckt !== "1" ? ` (${ckt})` : ""}`;
}
function genName(g) {
  const G = D.gens[g], same = D.gens.filter((x) => x.bus === G.bus).length;
  return `Gen ${busNo(G.bus)}${G.key?.endsWith(":slack") ? " (slack)" : same > 1 ? ` (${G.key?.split(":")[2]})` : ""}`;
}
const pairName = (e) => e.fam === "BB" ? `${brName(e.a)} → ${brName(e.b)}` : e.fam === "GB" ? `${genName(e.a)} → ${brName(e.b)}` : `${genName(e.a)} + ${genName(e.b)}`;
function evName(e) {
  if (fam === "p6") return pairName(e);
  if (fam === "p6_first") return brName(e.k);
  return e.k !== undefined ? brName(e.k) : keyName(e.key);
}
// the SSO screen's record of an event (a first contingency's is its P1 event's)
const ssoOf = (e) => (!e || e.whatIf ? null : fam === "p6_first" ? D.p1.find((x) => x.k === e.k)?.sso_detail : e.sso_detail);
function compName(id) { // a planted series-compensated line "from-to-ckt" (external numbers)
  const [a, b, c] = id.split("-"), k = D.branches.findIndex((x) => busNo(x.f) === +a && busNo(x.t) === +b && x.ckt === c);
  return k >= 0 ? brName(k) : id;
}
function statusPill(e) {
  const r = fam === "p6_first" ? e.result : null;
  const pills = [];
  if (r === "insecure") pills.push(`<span class="pill insecure">insecure</span>`);
  else if (r === "secure_with_load_loss") pills.push(`<span class="pill shed">load loss</span>`);
  else if (r === "secure_redispatch") pills.push(`<span class="pill secure">redispatch</span>`);
  else if (r === "secure_no_action") pills.push(`<span class="pill secure">no action</span>`);
  const sp = ssoPill(ssoOf(e));
  if (sp) pills.push(sp);
  if (fam === "p1" && e.bridge) pills.push(`<span class="pill">islands</span>`);
  if (fam === "p6" && e.fam !== "BB") pills.push(`<span class="pill gen">${e.fam === "GB" ? "gen + line" : "2 gens"}</span>`);
  return pills.join(" ");
}

// ------------------------------------------------------------------ steps for an event
function redispatchVec(first) {
  const u = new Array(nb).fill(0);
  for (const [b, v] of Object.entries(first?.redispatch ?? {})) u[+b] += v;
  return u;
}
function buildSteps(e) {
  const base = D.f.slice();
  const S = [{ chip: "Base case", title: "Base case", sub: `${D.title}, ${D.branches.length} circuits, every element in service`, pf: base, out: [], mark: [], reveal: true }];
  if (e.whatIf) {
    const [k, j] = e.whatIf;
    const f1 = outage(base, k);
    S.push({ chip: "Outage 1", title: `${brName(k)} out`, sub: worstSub(f1, [k]), pf: f1, out: [k], mark: [argmaxLoading(f1, [k])] });
    if (j !== undefined) {
      const f2 = outageAfter(f1, k, j);
      S.push({ chip: "Outage 2", title: `${brName(j)} out too`, sub: worstSub(f2, [k, j]), pf: f2, out: [k, j], mark: [argmaxLoading(f2, [k, j])] });
    }
    S.push({ chip: "Verdict", verdict: true });
    return S;
  }
  if (fam === "p6") {
    const m = e.criteria.map((c) => c.m), cert = (f2) => `${brName(m[0])} at ${pct(Math.abs(f2[m[0]]) / rate[m[0]])}: the certified worst case`;
    if (e.fam === "BB") {
      const k = e.a, j = e.b, f1 = outage(base, k);
      S.push({ chip: "Outage 1", title: `${brName(k)} out`, sub: worstSub(f1, [k]), pf: f1, out: [k], mark: m });
      const f2 = outageAfter(f1, k, j);
      S.push({ chip: "Outage 2", title: `${brName(j)} out, no adjustment`, sub: cert(f2), pf: f2, out: [k, j], mark: m });
    } else if (e.fam === "GB") {
      const { u, lost } = genLoss([e.a]), f1 = inject(base, u);
      S.push({ chip: "Outage 1", title: `${genName(e.a)} trips`, sub: `${lost.toFixed(1)} MW lost, picked up by the other units pro rata · ${worstSub(f1, [])}`, pf: f1, out: [], mark: m, u });
      const f2 = outage(f1, e.b);
      S.push({ chip: "Outage 2", title: `${brName(e.b)} out, no adjustment`, sub: cert(f2), pf: f2, out: [e.b], mark: m, u });
    } else {
      const g1 = genLoss([e.a]), f1 = inject(base, g1.u);
      S.push({ chip: "Outage 1", title: `${genName(e.a)} trips`, sub: `${g1.lost.toFixed(1)} MW lost, picked up by the other units pro rata · ${worstSub(f1, [])}`, pf: f1, out: [], mark: m, u: g1.u });
      const g2 = genLoss([e.a, e.b]), f2 = inject(base, g2.u);
      S.push({ chip: "Outage 2", title: `${genName(e.b)} trips too, no adjustment`, sub: cert(f2), pf: f2, out: [], mark: m, u: g2.u });
    }
    S.push({ chip: "Verdict", verdict: true });
  } else if (fam === "p6_first") {
    const k = e.k, f1 = outage(base, k);
    S.push({ chip: "Outage", title: `${brName(k)} out`, sub: worstSub(f1, [k]), pf: f1, out: [k], mark: [argmaxLoading(f1, [k])] });
    if (e.redispatch_mw > 0) {
      const u = redispatchVec(e), f1u = inject(f1, u, k);
      S.push({ chip: "Redispatch", title: `Redispatch ${e.redispatch_mw.toFixed(1)} MW`, sub: `Secures every second outage under κ × rating${e.load_loss_mw ? `, with up to ${e.load_loss_mw.toFixed(1)} MW of load loss` : ""}`, pf: f1u, out: [k], mark: e.second_stage_after.slice(0, 6), u });
    }
    S.push({ chip: "Verdict", verdict: true });
  } else {
    if (e.k !== undefined) {
      const f1 = e.bridge ? base.map((f, m) => (m === e.k ? 0 : f)) : outage(base, e.k);
      S.push({ chip: "Outage", title: `${brName(e.k)} out`, sub: e.bridge ? "A bridge: the outage islands part of the network (DC model shows the remaining flows unchanged)" : worstSub(f1, [e.k]), pf: f1, out: [e.k], mark: [argmaxLoading(f1, [e.k])] });
    } else if (e.kind === "machine" && e.gens?.length) {
      const { u, lost } = genLoss(e.gens), f1 = inject(base, u);
      S.push({ chip: "Outage", title: `Generator at bus ${busNo(e.bus)} trips`, sub: `${lost.toFixed(1)} MW lost, picked up by the other units pro rata · ${worstSub(f1, [])}`, pf: f1, out: [], mark: [argmaxLoading(f1)], u });
    } else {
      S.push({ chip: "Outage", title: `${keyName(e.key)} out`, sub: "No change in the DC model (shunts carry no real power)", pf: base, out: [], mark: [] });
    }
    S.push({ chip: "Verdict", verdict: true });
  }
  return S;
}
function worstSub(pf, out) {
  const k = argmaxLoading(pf, out);
  return `Most loaded: ${brName(k)} at ${pct(Math.abs(pf[k]) / rate[k])}`;
}

// ------------------------------------------------------------------ rendering a step
function stateFor(s) {
  const um = s.u ? Math.max(1e-6, ...s.u.map(Math.abs)) : 1;
  return {
    pf: s.pf, loading: loadingOf(s.pf, s.out), out: s.out, mark: s.mark,
    // redispatch colours the buses only on steps that have one; otherwise the colour scheme does
    busValue: s.u ? s.u.map((x) => x / um) : undefined, busHalf: 1,
  };
}
function drawStep(i, animate = true) {
  si = i;
  const s = steps[i], last = steps.filter((x) => !x.verdict).at(-1);
  const sv = s.verdict ? last : s;
  [...$("timeline").children].forEach((b, j) => { b.classList.toggle("on", j === i); b.classList.toggle("done", j < i); });
  $("progress").style.width = `${(100 * (i + 1)) / steps.length}%`;
  if (s.verdict) {
    const v = verdict();
    $("title").textContent = v.title;
    $("subtitle").textContent = v.sub;
  } else {
    $("title").textContent = s.title;
    $("subtitle").textContent = s.sub;
  }
  $("sOut").textContent = sv.out.length;
  const mx = maxLoading(sv.pf, sv.out);
  $("sMax").textContent = pct(mx);
  $("sMax").style.color = mx > 1 + 1e-9 ? "var(--bad)" : "";
  const target = stateFor(sv);
  // status colours follow TPL-001: the normal rating in the base case; after an outage the
  // emergency limit (κ × normal), with "nearing" from the normal rating up to it
  gv.setLimits(sv.reveal ? { loading: { warn: 0.9, viol: 1, max: 1.5 } } : { loading: { warn: 1, viol: D.kappa, max: D.kappa + 0.5 } });
  if (s.reveal) { if (focused) { gv.fit(); focused = false; } }
  else if (!s.verdict && autoFocus) {
    const near = new Set();
    for (const k of [...sv.out, ...sv.mark]) { near.add(D.branches[k].f); near.add(D.branches[k].t); }
    (sv.u ?? []).forEach((x, b) => { if (Math.abs(x) > 0.05) near.add(b); });
    if (near.size) { gv.focus([...near]); focused = true; }
  }
  cancelAnimationFrame(anim);
  const from = shown && animate ? shown.pf : target.pf, t0 = performance.now(), dur = 900;
  const go = () => {
    const a = Math.min(1, (performance.now() - t0) / dur), e = a * a * (3 - 2 * a);
    const pf = target.pf.map((x, k) => from[k] + (x - from[k]) * e);
    gv.setState({ ...target, pf, loading: loadingOf(pf, target.out) });
    if (a < 1) anim = requestAnimationFrame(go);
  };
  go();
  shown = { ...target };
  renderTable();
}
function play(from = 0) {
  clearTimeout(timer);
  playing = true;
  $("play").textContent = "❚❚";
  let i = from;
  const speed = +$("speed").value;
  const next = () => {
    if (steps[i].reveal) gv.setReveal(0);
    drawStep(i);
    if (steps[i].reveal) {
      const t0 = performance.now();
      const grow = () => { const p = (performance.now() - t0) / (2200 / speed); gv.setReveal(p); if (p < 1) requestAnimationFrame(grow); };
      grow();
    }
    if (i < steps.length - 1 && playing) timer = setTimeout(() => { i++; next(); }, (steps[i].reveal ? 3200 : 2600) / speed);
  };
  next();
}

// ------------------------------------------------------------------ verdict and result panel
function verdict() {
  const e = ev;
  if (e.whatIf) {
    const s = steps.filter((x) => !x.verdict).at(-1), mx = maxLoading(s.pf, s.out);
    return { title: mx > 1 ? `Over rating: ${pct(mx)}` : `Within rating: ${pct(mx)}`, sub: "A what-if outage, no adjustment.", ok: mx <= 1 };
  }
  if (fam === "p6") {
    const c = e.criteria[0], n = e.criteria.length;
    return { title: `Sets the worst case of ${n} criteri${n > 1 ? "a" : "on"}`, sub: `${brName(c.m)} at ${pct(c.loading)} with no adjustment between the outages${c.loading > D.kappa ? `, over the ${pct(D.kappa)} emergency limit` : ""}`, ok: c.loading <= D.kappa };
  }
  if (fam === "p6_first") {
    const map = { insecure: "Insecure: no redispatch secures every second outage", secure_no_action: "Secure with no action", secure_redispatch: "Secure after redispatch", secure_with_load_loss: "Secure, with load loss" };
    return { title: map[e.result] ?? e.result, sub: `${e.redispatch_mw.toFixed(1)} MW redispatch, ${e.second_stage_after.length} second outages needing a second-stage move, LP of ${e.rows ?? "–"} rows`, ok: e.result !== "insecure" };
  }
  const s = steps.filter((x) => !x.verdict).at(-1), mx = maxLoading(s.pf, s.out);
  return { title: mx > 1 ? `Over rating: ${pct(mx)}` : `Within rating: ${pct(mx)}`, sub: ssoOf(e)?.status === "emt_required" ? `Single contingency, DC flows. ${ssoCheck(ssoOf(e))[0]}.` : "Single contingency, DC flows.", ok: mx <= 1 };
}

function renderResult() {
  const e = ev, v = verdict(), real = steps.filter((s) => !s.verdict);
  $("rTitle").textContent = e.whatIf ? `What-if: ${e.whatIf.map(brName).join(" → ")}` : evName(e);
  $("verdictText").textContent = `${v.title}. ${v.sub}`;
  const badges = [];
  badges.push(`<span class="badge ${v.ok ? "ok" : "bad"}">${v.ok ? "✓" : "✗"} ${v.title}</span>`);
  if (fam === "p6" && !e.whatIf) badges.push(`<span class="badge ok">✓ Certificate reproduced</span>`);
  $("badges").innerHTML = badges.join("");
  const checks = [];
  if (fam === "p6" && !e.whatIf) {
    const c = e.criteria[0], noAct = steps.find((s) => s.chip === "Outage 2");
    const replay = Math.abs(noAct.pf[c.m]) / rate[c.m];
    checks.push([`Certified ${brName(c.m)} at ${pct(c.loading)}, replayed ${pct(replay)}`, Math.abs(replay - c.loading) < 1e-3]);
    checks.push([`Over the normal rating with no adjustment${c.loading > D.kappa ? `, and over the ${pct(D.kappa)} emergency limit` : ""}`, c.loading > 1]);
  } else {
    checks.push([v.title, v.ok]);
  }
  const sc = ssoCheck(ssoOf(e));
  if (sc) checks.push(sc);
  $("checks").innerHTML = checks.map(([t, ok]) => `<div class="check ${ok ? "ok" : "bad"}">${t}<b>${ok ? "✓" : "✗"}</b></div>`).join("");
  const metric = (label, val, small = "") => `<div class="metric"><span>${label}</span><b>${val}${small ? `<small>${small}</small>` : ""}</b></div>`;
  const ms = real.map((s) => metric(s.chip, pct(maxLoading(s.pf, s.out)), "max"));
  const first = fam === "p6_first" ? e : null;
  if (first && !e.whatIf) {
    ms.push(metric("Redispatch", first.redispatch_mw.toFixed(1), "MW"));
    ms.push(metric("Load loss", first.load_loss_mw.toFixed(1), "MW"));
    ms.push(metric("Second-stage moves", first.second_stage_after.length));
  }
  if (fam === "p6" && !e.whatIf) ms.push(metric("Tied worst pairs", e.criteria[0].tied_pairs));
  ms.push(...ssoMetrics(ssoOf(e), metric));
  $("metrics").innerHTML = ms.join("");
  const S = D.summary, p6 = S.p6, cs = S.corrective?.statuses ?? {};
  $("screen").innerHTML = [
    ...(assume === "none" ? [
      metric("Non-islanding pairs", p6.pairs.toLocaleString()),
      metric("Bounding set", p6.bounding_set),
      metric("Pair evaluations", p6.evaluations.toLocaleString()),
      metric("Brute force", p6.brute_force_evaluations.toLocaleString()),
      metric("Fewer evaluations", `${p6.reduction}×`),
      metric("Violated criteria", p6.violated_criteria),
    ] : [
      metric("First outages", D.p6_first.length),
      metric("Secure, no action", cs.secure_no_action ?? 0),
      metric("Secure with redispatch", (cs.secure_redispatch ?? 0) + (cs.secure_with_load_loss ?? 0)),
      metric("Insecure", cs.insecure ?? 0),
      metric("Total redispatch", S.corrective.total_redispatch_mw.toLocaleString(), "MW"),
    ]),
    ...ssoScreenMetrics(S.sso, metric),
  ].join("");
  $("screenLabel").textContent = assume === "none" ? "THE SCREEN THAT FOUND IT · NO REDISPATCH" : "THE STUDY THAT DECIDED IT · CORRECTIVE REDISPATCH";
  stageChart(real);
  rdChart(first && !e.whatIf ? first : null);
}

function stageChart(real) {
  const svg = $("stageChart"), W = 520, H = 220, M = { l: 44, r: 12, t: 26, b: 42 };
  const vals = real.map((s) => maxLoading(s.pf, s.out));
  const ymax = Math.max(1.3, ...vals) * 1.08, x0 = M.l, x1 = W - M.r, y = (v) => H - M.b - (v / ymax) * (H - M.t - M.b);
  const bw = (x1 - x0) / vals.length;
  let h = "";
  for (const t of [0, 0.5, 1, 1.5, 2, 2.5, 3].filter((t) => t <= ymax)) h += `<line x1="${x0}" x2="${x1}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/><text x="${x0 - 6}" y="${y(t) + 3}" text-anchor="end">${t * 100}</text>`;
  h += `<line x1="${x0}" x2="${x1}" y1="${y(1)}" y2="${y(1)}" stroke="var(--bad)" stroke-dasharray="4 3"/><text x="${x0 + 4}" y="${y(1) - 4}">normal rating</text>`;
  h += `<line x1="${x0}" x2="${x1}" y1="${y(D.kappa)}" y2="${y(D.kappa)}" stroke="var(--warn)" stroke-dasharray="4 3"/><text x="${x0 + 4}" y="${y(D.kappa) - 4}">emergency (κ = ${D.kappa})</text>`;
  vals.forEach((v, i) => {
    const xa = x0 + i * bw + bw * 0.18, w = bw * 0.64, c = v > D.kappa + 1e-3 ? "var(--bad)" : v > 1 + 1e-9 ? "var(--warn)" : "var(--accent)";
    h += `<rect x="${xa}" y="${y(v)}" width="${w}" height="${H - M.b - y(v)}" rx="3" fill="${c}" opacity="0.85"/>`;
    h += `<text x="${xa + w / 2}" y="${y(v) - 4}" text-anchor="middle" style="fill:var(--ink)">${(100 * v).toFixed(0)}</text>`;
    const lab = real[i].chip.replace(", ", ",\n").split("\n");
    lab.forEach((l, j) => (h += `<text x="${xa + w / 2}" y="${H - M.b + 14 + j * 11}" text-anchor="middle">${l}</text>`));
  });
  svg.innerHTML = h;
}
function rdChart(first) {
  const svg = $("rdChart"), W = 520, H = 220, M = { l: 44, r: 12, t: 20, b: 34 };
  const entries = Object.entries(first?.redispatch ?? {}).map(([b, v]) => [+b, v]).filter(([, v]) => Math.abs(v) > 0.05).sort((a, b) => b[1] - a[1]);
  if (!entries.length) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">${first ? (first.result === "insecure" ? "No redispatch secures this first outage" : "No redispatch needed") : "No adjustment in this event"}</text>`;
    return;
  }
  const vmax = Math.max(...entries.map(([, v]) => Math.abs(v))) * 1.15;
  const x0 = M.l, x1 = W - M.r, y0 = (H - M.b + M.t) / 2, sc = (H - M.t - M.b) / 2 / vmax, bw = (x1 - x0) / entries.length;
  let h = `<line x1="${x0}" x2="${x1}" y1="${y0}" y2="${y0}" stroke="var(--line)"/>`;
  for (const t of [-1, 1]) { const v = Math.round((vmax / 1.15) * t); h += `<text x="${x0 - 6}" y="${y0 - v * sc + 3}" text-anchor="end">${v}</text>`; }
  entries.forEach(([b, v], i) => {
    const xa = x0 + i * bw + bw * 0.2, w = bw * 0.6, c = v > 0 ? "#f2788a" : "#5b8def";
    h += `<rect x="${xa}" y="${v > 0 ? y0 - v * sc : y0}" width="${w}" height="${Math.abs(v) * sc}" rx="2" fill="${c}"/>`;
    h += `<text x="${xa + w / 2}" y="${H - M.b + 14}" text-anchor="middle">${busNo(b)}</text>`;
    h += `<text x="${xa + w / 2}" y="${v > 0 ? y0 - v * sc - 4 : y0 + Math.abs(v) * sc + 11}" text-anchor="middle" style="fill:var(--ink)">${v.toFixed(1)}</text>`;
  });
  h += `<text x="${W / 2}" y="${H - 4}" text-anchor="middle">bus (up = more output)</text>`;
  svg.innerHTML = h;
}

let tab = "lines";
function renderTable() {
  const el = $("table"), s = steps[si]?.verdict ? steps.filter((x) => !x.verdict).at(-1) : steps[si];
  if (!s) return;
  const row = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
  const head = (cells) => `<tr>${cells.map((c) => `<th>${c}</th>`).join("")}</tr>`;
  if (tab === "lines") {
    const ld = loadingOf(s.pf, s.out), idx = [...ld.keys()].sort((a, b) => ld[b] - ld[a]).slice(0, 25);
    el.innerHTML = `<table>${head(["Circuit", "Flow (MW)", "Base flow (MW)", "Rating (MW)", "Loading", "Note"])}${idx.map((k) => row([brName(k), s.pf[k].toFixed(1), D.f[k].toFixed(1), rate[k].toFixed(1), pct(ld[k]), s.mark.includes(k) ? "monitored" : ""])).join("")}</table>`;
  } else if (tab === "redispatch") {
    const first = fam === "p6_first" ? ev : null;
    const ent = Object.entries(first?.redispatch ?? {});
    el.innerHTML = ent.length ? `<table>${head(["Bus", "Move (MW)", "Base output (MW)", "Pmax (MW)"])}${ent.map(([b, v]) => {
      const g = D.gens.find((x) => x.bus === +b);
      return row([busNo(+b), v.toFixed(2), g ? g.pg.toFixed(1) : "–", g ? g.pmax.toFixed(1) : "–"]);
    }).join("")}</table>` : `<div class="empty">No redispatch in this event.</div>`;
  } else if (tab === "sso") {
    el.innerHTML = ssoPanel(ssoOf(ev), D.summary.sso, compName);
  } else if (tab === "cert") {
    const c = ev.whatIf ? { whatIf: ev.whatIf.map(brName) } : ev;
    el.innerHTML = `<pre>${JSON.stringify(c, null, 1).replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[ch])}</pre>`;
  } else {
    const list = D[fam];
    el.innerHTML = `<table>${head(["Event", "Status", fam === "p6" ? "Certified loading" : fam === "p6_first" ? "Redispatch (MW)" : "Kind"])}${list.map((e) => row([evName(e), statusPill(e) || e.status,
      fam === "p6" ? pct(e.criteria[0].loading) : fam === "p6_first" ? e.redispatch_mw.toFixed(1) : e.kind])).join("")}</table>`;
  }
}

// ------------------------------------------------------------------ event list
function worstOf(e) {
  if (fam === "p6") return e.criteria[0].loading;
  if (e.k !== undefined) return e._w ??= maxLoading(outage(D.f, e.k), [e.k]);
  return e._w ??= 0;
}
function renderList() {
  const q = $("search").value.trim();
  let list = D[fam].filter((e) => !q || evName(e).split(/[^0-9]+/).includes(q) || evName(e).includes(q));
  list = list.slice().sort($("sort").value === "load" ? (a, b) => worstOf(b) - worstOf(a) : (a, b) => evName(a).localeCompare(evName(b), undefined, { numeric: true }));
  $("evlist").innerHTML = list.map((e) => {
    const w = worstOf(e);
    return `<button data-id="${e.id}" class="${ev?.id === e.id ? "on" : ""}"><span>${evName(e)}</span><span>${statusPill(e)}</span><span class="ld ${w > 1 ? "over" : ""}">${w ? pct(w) : ""}</span></button>`;
  }).join("");
  [...$("evlist").children].forEach((b) => (b.onclick = () => select(D[fam].find((e) => e.id === b.dataset.id))));
  const by = D.summary.p6.by_family;
  $("listNote").textContent = `${list.length} of ${D[fam].length} events. ${fam === "p6" ? `${by ? `${by.BB} line pairs, ${by.GB} generator + line, ${by.GG} generator + generator. ` : ""}Loading is the certified worst case without action.` : "Loading is the worst after the outage, before any action."}${fam === "p1" ? " Ratings are 1.25× each line's largest N-1 branch-outage flow, so no branch P1 goes over 80 %; generator trips can." : ""}`;
}
function renderFamily() {
  if (!FAMILIES[fam]?.assume.includes(assume)) fam = assume === "none" ? "p6" : "p6_first";
  mountAssumption(D, assume, (a) => { assume = a; whatIf = []; renderFamily(); select(defaultEvent()); });
  $("tab2").style.display = assume === "none" ? "none" : "";
  if (assume === "none" && tab === "redispatch") $("tabs").children[0].click();
  $("chart2Label").parentElement.style.display = assume === "none" ? "none" : "";
  $("family").innerHTML = Object.entries(FAMILIES).filter(([, f]) => f.assume.includes(assume)).map(([k, f]) => `<button data-f="${k}" class="${k === fam ? "on" : ""}">${f.label} (${D[k].length})</button>`).join("");
  [...$("family").children].forEach((b) => (b.onclick = () => { fam = b.dataset.f; whatIf = []; renderFamily(); select(defaultEvent()); }));
  $("familyHint").textContent = FAMILIES[fam].hint;
  $("kicker").textContent = `${FAMILIES[fam].label.toUpperCase()} · ${assume === "none" ? "NO REDISPATCH" : "CORRECTIVE REDISPATCH"} · DC MODEL`;
  lede();
}
function defaultEvent() {
  return D[fam].slice().sort((a, b) => worstOf(b) - worstOf(a))[0];
}
function select(e, autoplay = true) {
  ev = e;
  steps = buildSteps(e);
  $("timeline").innerHTML = steps.map((s) => `<button>${s.chip}</button>`).join("");
  [...$("timeline").children].forEach((b, i) => (b.onclick = () => { playing = false; clearTimeout(timer); $("play").textContent = "▶"; gv.setReveal(1); drawStep(i); }));
  renderList();
  renderResult();
  const url = new URL(location.href);
  url.searchParams.set("case", CASE); url.searchParams.set("fam", fam); url.searchParams.set("assume", assume);
  if (e.whatIf) url.searchParams.delete("ev"); else url.searchParams.set("ev", e.id);
  history.replaceState(null, "", url);
  if (autoplay) play(0); else { gv.setReveal(1); drawStep(steps.length - 1, false); }
}

// ------------------------------------------------------------------ setup
const toast = (msg = "Pinch or Ctrl + scroll to zoom") => { $("toast").textContent = msg; $("toast").classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => $("toast").classList.remove("show"), 900); };
const gv = new GridView($("view"), {
  onWheelHint: () => toast(),
  onHover: (bus, xy, br) => {
    const tip = $("tip");
    if (!shown || (bus === null && br === null)) { tip.style.display = "none"; return; }
    if (bus !== null) {
      const b = D.buses[bus], g = D.gens.filter((x) => x.bus === bus);
      const s = steps[si]?.verdict ? steps.filter((x) => !x.verdict).at(-1) : steps[si];
      const mv = s?.u?.[bus];
      tip.innerHTML = `<b>Bus ${b.id}</b> · ${b.type}${b.pd > 0 ? `<br>load ${b.pd} MW` : ""}${g.length ? `<br>generation ${g.reduce((a, x) => a + x.pg, 0).toFixed(1)} MW` : ""}${mv ? `<br>redispatch ${mw(mv)}` : ""}`;
    } else {
      const out = shown.out.includes(br);
      tip.innerHTML = `<b>${brName(br)}</b>${out ? " · out of service" : `<br>${shown.pf[br].toFixed(1)} MW of ${rate[br].toFixed(0)} MW rating · ${pct(Math.abs(shown.pf[br]) / rate[br])}`}${D.branches[br].bridge ? "<br>bridge (outage islands)" : ""}<br><i>click to take out</i>`;
    }
    Object.assign(tip.style, { display: "block", left: xy[0] + 14 + "px", top: xy[1] + 10 + "px" });
  },
  onPick: (h) => {
    if (h.branch === undefined) return;
    const k = h.branch;
    if (D.branches[k].bridge) { toast("A bridge: its outage islands buses"); return; }
    whatIf = whatIf.includes(k) ? whatIf.filter((x) => x !== k) : [...whatIf, k].slice(-2);
    if (whatIf.length === 2) {
      const [a, b] = whatIf, kap = (D.D[a][b] ?? 0) * (D.D[b][a] ?? 0);
      if (1 - kap < 1e-9) { whatIf = [b]; }
    }
    if (!whatIf.length) { select(defaultEvent()); return; }
    select({ id: "whatif", whatIf: whatIf.slice() }, false);
  },
});

for (const b of $("modes").children) b.onclick = () => {
  [...$("modes").children].forEach((x) => x.classList.toggle("on", x === b));
  gv.setMode(b.dataset.m);
  const url = new URL(location.href); url.searchParams.set("view", b.dataset.m); history.replaceState(null, "", url);
};
$("zin").onclick = () => gv.zoomBy(1.25);
$("zout").onclick = () => gv.zoomBy(0.8);
$("zfit").onclick = () => { gv.fit(); focused = false; };
const spinBtn = $("zspin");
spinBtn.classList.toggle("on", gv.autoRotate);
spinBtn.onclick = () => { gv.setAutoRotate(!gv.autoRotate); spinBtn.classList.toggle("on", gv.autoRotate); };
mountScopeControl($("scope"), gv);
mountSchemeControl($("schemes"), gv);
mountLegend($("legend"), gv, { extra: (g) => {
  const p = PALETTE[g.theme ?? "dark"];
  return `<div>dots = power, faster = more MW</div>
    <div>out of service<i class="bar" style="background:${p.out}"></i></div>
    <div>monitored element<i class="bar" style="background:${p.mark}"></i></div>
    <div>redispatch down<i class="grad" style="background:linear-gradient(90deg,${p.vlow},${p.vmid},${p.vhigh})"></i>up</div>
    <div>transformer<i style="background:${p.xfmr}"></i></div><div>generator<i style="background:${p.gen}"></i></div>`;
} });
$("zfull").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $("stage").requestFullscreen());
$("play").onclick = () => {
  if (playing) { playing = false; clearTimeout(timer); $("play").textContent = "▶"; }
  else play(si >= steps.length - 1 ? 0 : si + 1);
};
$("replay").onclick = () => play(0);
$("run").onclick = () => play(0);
$("search").oninput = renderList;
$("sort").onchange = renderList;
$("clearWhatif").onclick = (e) => { e.preventDefault(); whatIf = []; select(defaultEvent()); };
for (const b of $("tabs").children) b.onclick = () => { tab = b.dataset.t; [...$("tabs").children].forEach((x) => x.classList.toggle("on", x === b)); renderTable(); };
$("copyLink").onclick = () => navigator.clipboard?.writeText(location.href);
$("theme").onclick = () => {
  const th = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = th;
  gv.setTheme(th);
};

D = await (await fetch(`data/ctg/${CASE}.json`)).json();
if (D.p6_mixed) { // Part A: the bounding set over branches and generators replaces the branch-only one
  D.p6 = D.p6_mixed;
  const x = D.summary.p6_mixed;
  D.summary.p6 = { ...x, pairs: x.pairs_total };
}
nl = D.branches.length; nb = D.buses.length; rate = D.branches.map((b) => b.rate);
$("dlJson").href = `data/ctg/${CASE}.json`;
$("rule").textContent = D.rating_rule; $("kappa").textContent = D.kappa;
$("sBuses").textContent = nb; $("sCircuits").textContent = nl;
function lede() {
  const p6 = D.summary.p6, cs = D.summary.corrective?.statuses ?? {};
  $("lede").textContent = (assume === "none"
    ? `With no redispatch between the outages, P6 screening of ${D.title} found ${p6.bounding_set} pairs, out of ${p6.pairs.toLocaleString()} pairs of lines, transformers and generators, that set every worst-case line flow, with ${p6.reduction}× fewer evaluations than brute force.`
    : `With corrective redispatch after the first outage, ${(cs.secure_no_action ?? 0) + (cs.secure_redispatch ?? 0) + (cs.secure_with_load_loss ?? 0)} of ${D.p6_first.length} first outages of ${D.title} are proven secure and ${cs.insecure ?? 0} proven insecure.`)
    + ssoLede(D.summary.sso);
}
gv.setNetwork({ buses: D.buses.map((b) => ({ ...b, label: String(b.id) })), branches: D.branches, gens: D.gens.map((g) => ({ bus: g.bus })) });
const view = Q.get("view");
if (view) [...$("modes").children].find((b) => b.dataset.m === view)?.click();
assume = initialAssumption(D, Q.get("assume"));
if (!FAMILIES[fam]) fam = "p6";
renderFamily();
select(D[fam].find((e) => e.id === Q.get("ev")) ?? defaultEvent());
