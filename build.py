"""Assemble the static demo site in docs/ from the sibling repos.

    python build.py

Copies, without changing the sources:
- gridview's renderer (gridview.js, colors.js, gridview.css) into docs/gridview/;
- contingency-suite's viewer helper modules (ctg_assume.js, ctg_sso.js) into docs/;
- the exported case118 data with the Part A mixed bounding set (contingency-suite
  gui/static/data/ctg/case118_mixed.json, from scripts/export_ctg_viz_mixed.py) into
  docs/data/ctg/case118.json, with the SSO screen's fields removed (that screen is separate work,
  not part of the linear paper).

docs/index.html and docs/ctg.js are maintained here by hand, adapted from contingency-suite
gui/static/ctg.html and ctg.js (c225036): ctg.js adds generator-branch and generator-generator pairs
and the pro-rata generator pickup. Their gridview import is relative, for the Pages sub-path.
docs/BUILD.txt records the source commits.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEV = HERE.parent
GRIDVIEW = DEV / "gridview" / "src" / "gridview" / "static"
SUITE = DEV / "contingency-suite"
VIEWER = SUITE / "gui" / "static"
OUT = HERE / "docs"
CASE = "case118"


def commit(repo: Path) -> str:
    try:
        sha = subprocess.run(["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
                             capture_output=True, text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "-C", str(repo), "status", "--porcelain"],
                               capture_output=True, text=True, check=True).stdout.strip()
        return sha + (" (with uncommitted changes)" if dirty else "")
    except (subprocess.CalledProcessError, FileNotFoundError):
        return "unknown"


def strip_sso(d: dict) -> dict:
    for fam in ("p1", "p6", "p6_first"):
        for e in d.get(fam, []):
            e.pop("sso", None)
            e.pop("sso_detail", None)
    d.get("summary", {}).pop("sso", None)
    d["options_table"] = [r for r in d.get("options_table", []) if not r["option"].startswith("SSO")]
    return d


def main() -> None:
    (OUT / "gridview").mkdir(parents=True, exist_ok=True)
    (OUT / "data" / "ctg").mkdir(parents=True, exist_ok=True)

    for name in ("gridview.js", "colors.js", "gridview.css"):
        shutil.copy2(GRIDVIEW / name, OUT / "gridview" / name)

    for name in ("ctg_assume.js", "ctg_sso.js"):
        text = (VIEWER / name).read_text(encoding="utf-8")
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")

    d = json.loads((VIEWER / "data" / "ctg" / f"{CASE}_mixed.json").read_text(encoding="utf-8"))
    if "p6_mixed" not in d:
        raise RuntimeError("run contingency-suite scripts/export_ctg_viz_mixed.py first")
    d = strip_sso(d)
    for row in d["options_table"]:  # the suite's run covers branches; the mixed export adds generators
        if row["option"] == "Elements":
            row.update(value="branches and generators",
                       meaning="P1: every branch, generator and shunt. P6 with no redispatch: pairs of branches "
                               "and generators (Part A); a lost unit's output is picked up by the others pro "
                               "rata to base output. P6 corrective: branch first outages")
    (OUT / "data" / "ctg" / f"{CASE}.json").write_text(json.dumps(d, separators=(",", ":")), encoding="utf-8")

    (OUT / ".nojekyll").write_text("", encoding="utf-8")
    (OUT / "BUILD.txt").write_text(
        f"gridview          {commit(DEV / 'gridview')}\n"
        f"contingency-suite {commit(SUITE)}\n"
        f"data              contingency-suite gui/static/data/ctg/{CASE}_mixed.json, SSO fields removed\n"
        f"viewer            docs/ctg.js and docs/index.html maintained here (from contingency-suite c225036)\n",
        encoding="utf-8", newline="\n")
    print(f"built {OUT}")


if __name__ == "__main__":
    main()
