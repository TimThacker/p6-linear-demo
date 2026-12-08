# N-1-1 bounding sets: live demo

An interactive, browser-only demo for the paper *N-1-1 Bounding Sets Beyond Branches in Linear Network Models: Injection Elements, Adjustment, and Corrective Redispatch*, on the public IEEE 118-bus test system.

It replays NERC TPL-001 P1 and P6 events on the linear (DC) model the screening used:

- **No redispatch:** the bounding set over pairs of branches *and generators* (Part A: branch–branch, generator–branch and generator–generator), the few pairs that set every worst-case line flow; every other pair is excluded with a certificate. A lost unit's output is picked up by the remaining units pro rata to base output. The export checks the set against a brute force over all 26,491 pairs.
- **Corrective redispatch:** every first outage of a P6 event, proven secure (with the redispatch), proven insecure, or secure with load loss.

The two assumptions are separate result sets and are never shown together. Everything is computed client-side from the exported base flows, LODF and PTDF matrices, so the site is static.

## Layout

- `docs/`: the site GitHub Pages serves (Settings → Pages → Deploy from a branch → `main`, `/docs`).
- `docs/index.html`, `docs/ctg.js`: the page and its viewer, adapted from contingency-suite's viewer and maintained here (generator pairs, pro-rata pickup).
- `build.py`: copies the renderer, the helper modules and the exported case data (`case118_mixed.json`, from contingency-suite `scripts/export_ctg_viz_mixed.py`) from the sibling `gridview` and `contingency-suite` checkouts into `docs/`. `docs/BUILD.txt` records the source commits.

Rebuild after either source changes:

```
python build.py
```

Preview locally:

```
python serve.py 8768
```

three.js is loaded from unpkg, so the page needs an internet connection.
