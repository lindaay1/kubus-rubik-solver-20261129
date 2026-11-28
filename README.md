# Kubus Rubik Solver — make.fun rubiks-cube-solver-01-run-20261129

A from-scratch Kociemba two-phase solver in a single TypeScript file
(`main.ts`, no dependencies). It reads the 10 scrambled cubes of a set
from `/input/<id>/cube.txt` and writes a move string for each to
`/output/<id>/solution.txt`.

## How it works

- **Cube model derived from 3D geometry.** Corner/edge positions have 3D
  coordinates; each face turn is a -90° rotation about the face's outward
  normal, and a cubie's orientation follows its stickers' normals through
  the rotation. The six quarter turns are computed from this at startup —
  no move table is copied from any library. The model is cross-checked
  against the kit's `cube.mjs` (facelets after every move and random
  sequences match exactly).
- **Kociemba coordinates** (corner twist, edge flip, middle-slice edges,
  corner/edge permutations, parity), their move tables (built by
  set → turn → get), and pruning tables (breadth-first distances), all
  computed at startup in ~2 s.
- **Search:** two-phase IDA* — phase 1 reaches the subgroup
  <U, D, R2, F2, L2, B2>, phase 2 finishes inside it. Child moves are
  tried best-first (smallest heuristic distance first). The search keeps
  going after the first solution until its node budget is spent, keeping
  the shortest solution found.
- **Three axes:** the same cube is solved with the subgroup on the U/D,
  R/L and F/B axes (whole-cube rotations) and the shortest answer wins;
  every answer is replayed on the original cube before being written.
- **Deterministic:** the search is budgeted by counted nodes, never the
  wall clock, so two runs write identical bytes. Total budget 200M nodes
  for the set (~28 s on this machine, well inside the 60 s wall).

## Results (practice set, kit scorer)

| instance | par | moves | points |
|----------|-----|-------|--------|
| i001 | 14 | 16 | 812 |
| i002 | 15 | 19 | 699 |
| i003 | 14 | 20 | 592 |
| i004 | 14 | 20 | 592 |
| i005 | 16 | 17 | 909 |
| i006 | 14 | 20 | 592 |
| i007 | 14 | 20 | 592 |
| i008 | 15 | 19 | 699 |
| i009 | 16 | 20 | 712 |
| i010 | 15 | 20 | 650 |

**Score 684,838** (house baseline two-phase 1.0.0 scores 564,967 on the
same set). All 10 instances answered; two runs produce identical output.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=kit/kit/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Files

- `main.ts` — the whole solver + driver (the entry).
- `LICENSE` — MIT.
- `SUBMIT_STATUS.md` — build notes for the finisher (not part of the
  scored program logic, just status).
