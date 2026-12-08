"""Assemble the static demo site in docs/ from the sibling repos.

    python build.py

Copies, without changing the sources:
- gridview's renderer (gridview.js, colors.js, gridview.css) into docs/gridview/;
- contingency-suite's DC viewer modules (ctg.js, ctg_assume.js, ctg_sso.js) into docs/, with the
  renderer import made relative so the site works under a GitHub Pages sub-path;
- the exported case118 data (contingency-suite gui/static/data/ctg/case118.json) into docs/data/ctg/,
  with the SSO screen's fields removed (that screen is separate work, not part of the linear paper).

docs/index.html is maintained here by hand (adapted from contingency-suite gui/static/ctg.html).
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

    for name in ("ctg.js", "ctg_assume.js", "ctg_sso.js"):
        text = (VIEWER / name).read_text(encoding="utf-8")
        text = text.replace('from "/gridview/gridview.js"', 'from "./gridview/gridview.js"')
        assert "/gridview/" not in text.replace("./gridview/", ""), f"absolute gridview path left in {name}"
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")

    d = json.loads((VIEWER / "data" / "ctg" / f"{CASE}.json").read_text(encoding="utf-8"))
    d = strip_sso(d)
    (OUT / "data" / "ctg" / f"{CASE}.json").write_text(json.dumps(d, separators=(",", ":")), encoding="utf-8")

    (OUT / ".nojekyll").write_text("", encoding="utf-8")
    (OUT / "BUILD.txt").write_text(
        f"gridview          {commit(DEV / 'gridview')}\n"
        f"contingency-suite {commit(SUITE)}\n"
        f"data              contingency-suite gui/static/data/ctg/{CASE}.json, SSO fields removed\n",
        encoding="utf-8", newline="\n")
    print(f"built {OUT}")


if __name__ == "__main__":
    main()
