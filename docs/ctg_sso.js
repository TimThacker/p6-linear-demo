// SSO / EMT screen (Aim 3) for the contingency viewer: one event's verdict, why, and the numbers behind it.
// Shared by ctg.js (DC) and ctg_ac.js (AC). ``d`` is an event's ``sso_detail`` from the export
// (ctgsuite.screen.sso.view); ``S`` is the run's ``summary.sso`` (the screen's rule and base case).
// Rule outages_to_radial_v3: how many further outages leave each unit radial to series compensation, judged
// against a published count (ERCOT); modes, participation, k and the radiality index are reported, not judged.

const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
const pct = (x, nd = 1) => (x == null ? "–" : `${(100 * x).toFixed(nd)}%`);
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const REASON = { radial: "radial", n1_radial: "1 outage from radial", within_n: "within policy", torsional: "torsional" };
const top = (units, key) => (units ?? []).reduce((a, u) => ((u[key] ?? 0) > (a?.[key] ?? 0) ? u : a), null);
const nOf = (u) => u.outages_to_radial ?? u.outages_to_radial_at_least ?? null;
const closest = (units) => (units ?? []).reduce((a, u) => (nOf(u) != null && (a == null || nOf(u) < nOf(a)) ? u : a), null);
const nText = (u) => u.outages_to_radial != null ? String(u.outages_to_radial)
  : u.outages_to_radial_at_least != null ? `≥ ${u.outages_to_radial_at_least}` : u.islanded ? "islanded" : "> 8";
// the per-unit "base-case exposure of X persists" lines, folded into one when there are many
const squeeze = (rs) => {
  const keep = rs.filter((r) => !r.startsWith("the base-case exposure of "));
  const n = rs.length - keep.length;
  return n > 3 ? [...keep, `the base-case exposure of ${n} units persists`] : rs;
};
const tight = (rs) => ["radial", "n1_radial", "within_n"].find((t) => rs.includes(t));

export function ssoPill(d) {
  if (!d) return "";
  if (d.status === "emt_required") return `<span class="pill sso" title="SSO screen: the event moves a unit into a tighter radiality tier than the base case">SSO · EMT</span>`;
  if (d.status === "unmapped") return `<span class="pill" title="SSO screen: not representable in the network model">SSO ?</span>`;
  if (d.relieves?.length && !d.base_exposure?.length) return `<span class="pill secure" title="SSO screen: this event removes the base case's exposure">SSO relief</span>`;
  if (d.near_radial?.length) return `<span class="pill" title="SSO screen: the event leaves a unit one outage from radial to series compensation">SSO near radial</span>`;
  return "";
}

// one line for the checks list: [text, ok]
export function ssoCheck(d) {
  if (!d) return null;
  if (d.status === "unmapped") return [`SSO screen: not screened (${d.reasons[0]})`, false];
  if (d.status === "emt_required") return [`SSO screen: EMT study required. ${cap(d.reasons[0])}`, false];
  const r = closest(d.units);
  const tail = r ? `; closest to radial: ${r.gen}, ${nText(r)} outages` : "";
  if (d.base_exposure?.length > 3) return [`SSO screen: no new exposure; the base case's persists (${d.base_exposure.length} units)${tail}`, false];
  if (d.base_exposure?.length) return [`SSO screen: no new exposure, but the base case's persists (${d.base_exposure.join(", ")})${tail}`, false];
  if (d.relieves?.length) return [`SSO screen: cleared, and it relieves the base-case exposure of ${d.relieves.join(", ")}${tail}`, true];
  return [`SSO screen: cleared${tail}`, true];
}

export function ssoMetrics(d, metric) {
  if (!d || d.status === "unmapped") return [];
  const out = [];
  const r = closest(d.units), p = top(d.units, "participation");
  if (r) out.push(metric(`SSO: fewest outages to radial (${r.gen})`, nText(r)));
  if (p) out.push(metric(`SSO: mode participation (${p.gen})`, pct(p.participation), ` at ${p.mode_hz?.toFixed(1)} Hz`));
  return out;
}

// the mode strip: subsynchronous network modes, base above the axis, post-event below; filled = series-capacitor
// mode, radius by the largest unit participation
function strip(d, S) {
  const W = 760, H = 130, M = { l: 52, r: 16 }, [lo, hi] = S.band_hz, x = (f) => M.l + ((f - lo) / (hi - lo)) * (W - M.l - M.r);
  const yb = 34, ya = 84;
  let h = "";
  for (let f = Math.ceil(lo / 5) * 5; f <= hi; f += 5) h += `<line x1="${x(f)}" x2="${x(f)}" y1="${H - 22}" y2="${H - 18}" stroke="var(--mute)"/><text x="${x(f)}" y="${H - 6}" text-anchor="middle" fill="var(--mute)">${f}</text>`;
  h += `<line x1="${M.l}" x2="${W - M.r}" y1="${H - 22}" y2="${H - 22}" stroke="var(--line)"/>`;
  const dot = (m, y, when) => {
    const u = m.units?.[0], r = 3 + 14 * Math.sqrt(u?.share ?? 0);
    const col = m.series_cap ? "var(--warn)" : "var(--mute)";
    let s = `<circle cx="${x(m.f_hz)}" cy="${y}" r="${r}" fill="${m.series_cap ? col : "none"}" fill-opacity="0.55" stroke="${col}" stroke-width="1.4"><title>${m.f_hz.toFixed(3)} Hz ${when}: ${pct(m.cap_share, 0)} of its capacitive energy in series capacitors${(m.units ?? []).map((v) => `; ${v.gen} ${pct(v.share)}`).join("")}</title></circle>`;
    if (u && u.share >= S.thresholds.report_min) s += `<text x="${x(m.f_hz)}" y="${y - r - 3}" text-anchor="middle" fill="${col}">${u.gen} ${pct(u.share, 0)}</text>`;
    return s;
  };
  h += `<text x="${M.l - 8}" y="${yb + 4}" text-anchor="end" fill="var(--mute)">Base</text>`;
  for (const m of S.base_modes) h += dot(m, yb, "in the base case");
  if (d?.modes) {
    h += `<text x="${M.l - 8}" y="${ya + 4}" text-anchor="end" fill="var(--mute)">After</text>`;
    for (const m of d.modes) h += dot(m, ya, "after the event");
  }
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;font-size:11px">${h}</svg>`;
}

const bar = (v) => v == null ? "–" : `<span style="display:inline-block;width:60px;height:8px;background:var(--line);vertical-align:middle;position:relative"><span style="position:absolute;left:0;top:0;bottom:0;width:${Math.min(1, v) * 60}px;background:var(--accent)"></span></span> ${v.toFixed(2)}`;
const topo = (u, T) => {
  if (u.islanded) return "islanded";
  const n = nText(u), col = u.radial || u.near_radial ? "var(--bad)" : nOf(u) != null && nOf(u) <= T.n_outages ? "var(--warn)" : "inherit";
  const cut = u.radial_cut?.length ? ` (${u.radial_cut.join(", ")})` : "";
  return `<b style="color:${col}">${u.radial ? "radial" : n}</b>${u.radial ? "" : cut}${u.radial_cap ? ` <span style="color:var(--mute)">behind ${u.radial_cap}</span>` : ""}${u.radial_bound ? " (lower bound)" : ""}`;
};
const was = (b, a, f) => (b == null || b === a ? "" : ` <span style="color:var(--mute)">(base ${f(b)})</span>`);

// the SSO tab
export function ssoPanel(d, S, compName = (id) => id) {
  if (!S) return `<div class="empty">The SSO screen did not run for this case (it needs the sso extra and the SSO repo's case data).</div>`;
  const parts = [];
  const T = S.thresholds;
  if (S.base_status === "emt_required") {
    const near = S.base_reasons.slice(0, 3);
    parts.push(`<p><b style="color:var(--bad)">Base case: EMT study required</b> for ${S.base_exposed.length} of ${S.units_total} units, within ${T.n_outages} outages of radial. Closest: ${esc(near.join("; "))}${S.base_reasons.length > 3 ? "; …" : ""}. The base study covers the outage sets within each unit's tier; the event verdict below is relative to it.</p>`);
  }
  if (!d) parts.push(`<p>This event was not screened.</p>`);
  else if (d.status === "unmapped") parts.push(`<p><b>Not screened.</b> ${esc(d.reasons.join("; "))}. It is not cleared: study it as if flagged.</p>`);
  else {
    const head = d.status === "emt_required" ? "EMT study required" : d.base_exposure?.length ? "No new exposure; the base case's persists" : "Cleared by the screen";
    parts.push(`<p><b>${head}.</b> ${esc(cap(squeeze(d.reasons).join("; ")))}.</p>`);
    if (!d.dense_agrees) parts.push(`<p>Note: the dense eigenvalues disagree with the certified mode count; the count decides.</p>`);
  }
  const ok = d && d.status !== "unmapped";
  parts.push(strip(ok ? d : null, S));
  const units = ok ? d.units : S.base_units;
  const base = Object.fromEntries(S.base_units.map((u) => [u.gen, u]));
  const rows = [...units].sort((a, b) => (nOf(a) ?? 99) - (nOf(b) ?? 99) || (b.rho ?? 0) - (a.rho ?? 0)).map((u) => {
    const b = ok ? base[u.gen] : null;
    const comp = u.complements.map((c) => `${c.complement_hz.toFixed(1)}`).join(", ") || "–";
    return `<tr><td>${u.gen}${u.ibr ? " (IBR)" : ""}</td><td>${u.bus}</td><td>${topo(u, T)}${was(b?.outages_to_radial, u.outages_to_radial, String)}</td><td>${bar(u.rho)}${was(b?.rho, u.rho, (v) => v.toFixed(2))}</td>
      <td>${pct(u.participation)}${u.mode_hz ? ` at ${u.mode_hz.toFixed(2)} Hz` : ""}${was(b?.participation, u.participation, pct)}</td><td>${u.k == null ? "–" : pct(u.k)}${was(b?.k, u.k, pct)}</td>
      <td>${comp}</td><td>${u.reasons.length ? `<b style="color:var(--bad)">${[tight(u.reasons), u.reasons.includes("torsional") ? "torsional" : null].filter(Boolean).map((r) => REASON[r]).join(", ")}</b>` : "–"}</td></tr>`;
  }).join("");
  parts.push(`<table><tr><th>Unit</th><th>Bus</th><th>Outages to radial (cut, capacitor)</th><th>Radiality index ρ</th><th>Participation in a series-capacitor mode</th><th>Reactance cancelled k</th><th>f₀ − f of its modes (Hz)</th><th>Exposed</th></tr>${rows}</table>`);
  const loads = ok ? d.loads ?? [] : S.base_loads;
  if (loads.length) parts.push(`<p style="font-size:12px"><b>Load buses</b> (radiality index, reported only): ${loads.map((l) => `${l.bus}: ${l.rho == null ? "–" : l.rho.toFixed(2)}`).join(" · ")}</p>`);
  parts.push(`<p style="color:var(--mute);font-size:12px">
    <b>Rule</b> (${esc(S.rule)}): ${esc(S.rule_text)}<br>
    <b>Outages to radial</b>: the fewest circuit outages after which the unit reaches the bulk system (the side holding more than half the other units' Pmax) only through series capacitors; islanding the unit does not count. Exact (branch and bound over minimum cuts); ≥ n means the event cannot move the unit into a tighter tier, so it was not recounted (n is a lower bound; the count can also rise after an outage). Sources: ${(S.sources ?? []).map(esc).join("; ")}.<br>
    <b>Reported, not judged</b>: radiality index ρ = 1 − X<sub>closed</sub> / X<sub>open</sub> (the share of the bus's 60 Hz connection to the system that runs through the compensated branches); participation (share of a series-capacitor mode's inductive energy in the unit's subtransient reactance; such a mode keeps at least ${pct(T.cap_share_min, 0)} of its capacitive energy in series capacitors); k = 1 − X<sub>with caps</sub> / X<sub>without</sub>; f₀ − f, the shaft frequencies each unit's modes would excite. No general threshold exists for these without damping data.<br>
    <b>Assumptions.</b> Policy count ${T.n_outages} outages (ERCOT's, applied to every unit). Torsional data: ${esc(S.torsional_source)}. Compensation: ${esc(S.compensation)}: ${S.planted_compensation.map(compName).join(", ")}. Damping is not judged.</p>`);
  return parts.join("");
}

// summary metrics for "the screen that found it"
export function ssoScreenMetrics(S, metric) {
  if (!S) return [];
  const t = S.base_tiers ?? {};
  return [metric("SSO, base case", S.base_status === "emt_required" ? `EMT study: ${S.base_exposed.length} of ${S.units_total} units` : "cleared",
      S.base_status === "emt_required" ? ` (${t.radial ?? 0} radial, ${t.n1_radial ?? 0} one outage from radial, ${t.within_n ?? 0} within ${S.thresholds.n_outages})` : ""),
    metric("SSO: events needing EMT", S.emt_required, ` of ${S.events_screened} screened`),
    metric("SSO: base exposure kept / relieved", `${S.base_exposure_persists} / ${S.relieves_base}`),
    metric("SSO: events leaving a unit 1 outage from radial", S.near_radial_events)];
}

// one sentence for the page's lede
export function ssoLede(S) {
  if (!S) return "";
  const base = S.base_status === "emt_required" ? ` The base case itself needs an EMT study: ${S.base_exposed.length} of ${S.units_total} units are within ${S.thresholds.n_outages} outages of radial to series compensation.` : "";
  return ` SSO screen: ${S.emt_required} of ${S.events_screened} events move a unit into a tighter radiality tier than the base case (EMT study required).${base}`;
}
