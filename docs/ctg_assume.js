// The planner's P6 assumption, shared by the DC and AC viewers: outages back to back with no redispatch, or a
// corrective redispatch after the first outage. The two are separate result sets and are never shown together.
export const ASSUME = {
  none: { label: "No redispatch", hint: "The two outages back to back at the base dispatch, as a planner who does not redispatch studies P6. Results: the pairs that set the worst post-contingency value of every violated limit; every other pair is excluded by proof." },
  corrective: { label: "Corrective redispatch", hint: "A generator redispatch within the ramp limit after the first outage, as TPL-001 P6 allows. Results: each first outage proven secure (with the redispatch to apply), proven insecure, or undecided. This study covers every second outage, not only the bounding pairs." },
};

// D.options_table: [{option, value, meaning}], D.studies: {none: bool, corrective: bool}
export function mountAssumption(D, current, onChange) {
  const el = document.getElementById("assume"), hint = document.getElementById("assumeHint");
  const ran = D.studies ?? { none: true, corrective: true };
  el.innerHTML = Object.entries(ASSUME).map(([k, a]) => `<button data-a="${k}" class="${k === current ? "on" : ""}" ${ran[k] ? "" : "disabled title=\"not run in this study\""}>${a.label}</button>`).join("");
  [...el.children].forEach((b) => (b.onclick = () => { if (!b.disabled && b.dataset.a !== current) onChange(b.dataset.a); }));
  hint.textContent = ASSUME[current].hint + (ran[current] ? "" : " Not run in this study.");
  const opt = document.getElementById("options");
  if (opt && D.options_table) opt.innerHTML = `<table>${D.options_table.map((r) => `<tr><td>${r.option}</td><td><b>${r.value}</b></td><td>${r.meaning}</td></tr>`).join("")}</table>`;
}

// the first assumption the study ran, unless the URL asks for another one it ran
export function initialAssumption(D, asked) {
  const ran = D.studies ?? { none: true, corrective: true };
  if (asked && ran[asked]) return asked;
  return ran.none ? "none" : "corrective";
}
