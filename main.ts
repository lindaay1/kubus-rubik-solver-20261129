// Kubus Rubik solver — Kociemba two-phase, written from scratch for
// make.fun rubiks-cube-solver-01-run-20261129.
//
// The whole solver is one file, plain TypeScript with erasable syntax only
// (Node 22 strips the types). No dependency, no network, no clock: the
// search is budgeted by counted nodes, so two runs write the same bytes.
//
// How it works, in brief:
//   * The cube is a cubie model (cp/co for 8 corners, ep/eo for 12 edges).
//     The six quarter turns are DERIVED from 3D geometry at startup: each
//     corner/edge position has 3D coordinates, each face turn is a -90
//     degree rotation about the face's outward normal, and a cubie's
//     orientation follows its stickers' normals through the rotation.
//     Nothing about the moves is copied from any library.
//   * From the cubie model come Kociemba's coordinates (corner twist,
//     edge flip, middle-slice edges, corner/edge permutations, parity),
//     their move tables (built by set -> turn -> get), and pruning tables
//     (breadth-first distances), all computed at startup.
//   * The search is the classic two-phase IDA*: phase 1 reaches the
//     subgroup <U, D, R2, F2, L2, B2> (all edges oriented, all corners
//     oriented, slice edges in the slice), phase 2 finishes inside it.
//     It keeps searching past the first solution until the node budget is
//     spent, keeping the shortest solution found.
//
// Scoring reminder: a cube scrambled in L moves has par L-2 (14..16 here),
// and a solution of `moves` earns 200 + 800 * min(1, par/moves)^2. So every
// move under ~21 counts, and a 15-move answer is worth ~900 points.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ geometry
// Axes: x = R(+1)/L(-1), y = U(+1)/D(-1), z = F(+1)/B(-1).
// Faces: 0=U 1=R 2=F 3=D 4=L 5=B. A facelet index is 9*face + 3*row + col,
// rows/cols read as the face is seen from outside with U up (F at the
// bottom of U's picture, F at the top of D's).

const FACES = 'URFDLB';
const FACE_NORMAL = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
// Facelet row/col of a cubie position (x, y, z) on face f, verified against
// the kit's net: U: row=z+1 col=x+1; R: row=1-y col=1-z; F: row=1-y col=x+1;
// D: row=1-z col=x+1; L: row=1-y col=z+1; B: row=1-y col=1-x.
function faceletIndex(face: number, x: number, y: number, z: number): number {
  let row: number, col: number;
  if (face === 0) { row = z + 1; col = x + 1; }
  else if (face === 1) { row = 1 - y; col = 1 - z; }
  else if (face === 2) { row = 1 - y; col = x + 1; }
  else if (face === 3) { row = 1 - z; col = x + 1; }
  else if (face === 4) { row = 1 - y; col = z + 1; }
  else { row = 1 - y; col = 1 - x; }
  return 9 * face + 3 * row + col;
}

// Corner positions (URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB) and, for each,
// its three faces in a fixed cyclic order: the U/D face first, then the
// other two. A corner's orientation is the index, in this order, of the
// facelet holding the cubie's U/D-coloured sticker.
const CORNER_POS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const CORNER_FACES = [
  [0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
  [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5],
];
// Edge positions (UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR) and faces:
// the first face is the edge's primary face (U/D, or F/B for the slice
// edges). An edge's orientation is 0 when its primary-coloured sticker
// sits on that first face, else 1.
const EDGE_POS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];
const EDGE_FACES = [
  [0, 1], [0, 2], [0, 4], [0, 5],
  [3, 1], [3, 2], [3, 4], [3, 5],
  [2, 1], [2, 4], [5, 4], [5, 1],
];

export const CORNER_FACELET: number[][] = CORNER_POS.map(([x, y, z], p) =>
  CORNER_FACES[p].map((f) => faceletIndex(f, x, y, z)));
export const EDGE_FACELET: number[][] = EDGE_POS.map(([x, y, z], p) =>
  EDGE_FACES[p].map((f) => faceletIndex(f, x, y, z)));

// The colours of the cubie that lives at corner/edge p when solved.
const CORNER_COLORS = CORNER_FACES.map((fs) => fs.map((f) => FACES[f]).join(''));
const EDGE_COLORS = EDGE_FACES.map((fs) => fs.map((f) => FACES[f]).join(''));
// Primary colour of a cubie: 'U'/'D' for U/D corners and U/D edges,
// 'F'/'B' for the four slice edges.
function primaryColor(cubie: number, isCorner: boolean): string {
  if (isCorner) return cubie < 4 ? 'U' : 'D';
  return cubie < 8 ? (cubie < 4 ? 'U' : 'D') : (cubie === 8 || cubie === 9 ? 'F' : 'B');
}

// Rotate a 3D vector by +/-90 degrees about an axis (right-hand rule).
// axis 0=x, 1=y, 2=z; dir +1 is +90, -1 is -90.
function rot90(v: number[], axis: number, dir: number): number[] {
  const [x, y, z] = v;
  if (axis === 0) return dir === 1 ? [x, -z, y] : [x, z, -y];
  if (axis === 1) return dir === 1 ? [z, y, -x] : [-z, y, x];
  return dir === 1 ? [-y, x, z] : [y, -x, z];
}
function vecEq(a: number[], b: number[]): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
function vecKey(v: number[]): string {
  return v[0] + ',' + v[1] + ',' + v[2];
}

// ------------------------------------------------------------------ the cube
// State: cp[p] = home index of the corner cubie at position p, co[p] its
// orientation (0..2); ep/eo likewise for edges (eo 0/1).

type CubeState = { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array };

export function solvedCube(): CubeState {
  return {
    cp: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
    co: new Int8Array(8),
    ep: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    eo: new Int8Array(12),
  };
}

// A face turn as cubie maps, derived from the geometry above. For face f,
// move[f] = { cp, co, ep, eo } in the "state times move" convention:
//   new.cp[to] = old.cp[move.cp[to]]
//   new.co[to] = (old.co[move.cp[to]] + move.co[to]) % 3
// (and the same shape for edges, mod 2). A clockwise turn seen from
// outside the face is -90 degrees about the face's outward normal.
function deriveFaceTurn(face: number): { cp: number[]; co: number[]; ep: number[]; eo: number[] } {
  const n = FACE_NORMAL[face];
  const axis = n[0] !== 0 ? 0 : n[1] !== 0 ? 1 : 2;
  const dir = n[axis] === 1 ? -1 : 1; // -90 about the outward normal
  const turn = (v: number[]): number[] => rot90(v, axis, dir);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  // Corners: the cubie at p moves to p' = turn(p). In "times move" form,
  // cp[to] is the position the cubie at `to` came from: to = turn(from).
  for (let p = 0; p < 8; p++) {
    const pos = CORNER_POS[p];
    if (pos[axis] !== n[axis]) continue; // not in this face's layer
    const np = turn(pos);
    const to = CORNER_POS.findIndex((q) => vecEq(q, np));
    cp[to] = p;
    // Orientation: the cubie's primary sticker sat on face
    // CORNER_FACES[p][oldCo] with normal N; after the turn its normal is
    // turn(N). At the new position, the orientation is the index of the
    // face whose normal equals turn(N).
    for (let oldCo = 0; oldCo < 3; oldCo++) {
      const before = FACE_NORMAL[CORNER_FACES[p][oldCo]];
      const after = turn(before);
      const j = CORNER_FACES[to].findIndex((f) => vecEq(FACE_NORMAL[f], after));
      // co[to] must satisfy: newCo = (oldCo + co[to]) % 3, i.e. the
      // sticker lands on face index j when oldCo is as given. Store the
      // delta for oldCo = 0; deltas are consistent for all oldCo.
      if (oldCo === 0) co[to] = (j - 0 + 3) % 3;
    }
  }
  for (let p = 0; p < 12; p++) {
    const pos = EDGE_POS[p];
    if (pos[axis] !== n[axis]) continue;
    const np = turn(pos);
    const to = EDGE_POS.findIndex((q) => vecEq(q, np));
    ep[to] = p;
    const before = FACE_NORMAL[EDGE_FACES[p][0]];
    const after = turn(before);
    const j = EDGE_FACES[to].findIndex((f) => vecEq(FACE_NORMAL[f], after));
    eo[to] = j; // 0 when the primary sticker stays on the primary face
  }
  return { cp, co, ep, eo };
}

// Compose two moves (apply a, then b) in the same convention.
function composeMove(
  a: { cp: number[]; co: number[]; ep: number[]; eo: number[] },
  b: { cp: number[]; co: number[]; ep: number[]; eo: number[] },
): { cp: number[]; co: number[]; ep: number[]; eo: number[] } {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face*3 + power, power 0 = quarter, 1 = half,
// 2 = counter-quarter. MOVES[m] is the move object for it.
export const MOVES: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [];
for (let f = 0; f < 6; f++) {
  const q = deriveFaceTurn(f);
  const h = composeMove(q, q);
  const c = composeMove(h, q);
  MOVES.push(q, h, c);
}
export const moveName = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Per-depth scratch for the best-first child ordering in the search
// (one row per recursion depth, so nested calls never clobber each other).
const _oM: Int8Array[] = Array.from({ length: 64 }, () => new Int8Array(18));
const _oD: Int8Array[] = Array.from({ length: 64 }, () => new Int8Array(18));
const _oFl: Int32Array[] = Array.from({ length: 64 }, () => new Int32Array(18));
const _oTw: Int32Array[] = Array.from({ length: 64 }, () => new Int32Array(18));
const _oSl: Int32Array[] = Array.from({ length: 64 }, () => new Int32Array(18));
const _oUdf: Int32Array[] = Array.from({ length: 64 }, () => new Int32Array(18));
const _oUdlf: Int32Array[] = Array.from({ length: 64 }, () => new Int32Array(18));
const _oFr: Int32Array[] = Array.from({ length: 64 }, () => new Int32Array(18));
const _oPar: Int8Array[] = Array.from({ length: 64 }, () => new Int8Array(18));

// Apply move m to a cube state, in place. Scratch arrays are module-level
// so the hot paths allocate nothing.
const _cp = new Int8Array(8);
const _co = new Int8Array(8);
const _ep = new Int8Array(12);
const _eo = new Int8Array(12);
export function applyMove(s: CubeState, m: number): void {
  const mv = MOVES[m];
  for (let i = 0; i < 8; i++) {
    _cp[i] = s.cp[mv.cp[i]];
    _co[i] = (s.co[mv.cp[i]] + mv.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    _ep[i] = s.ep[mv.ep[i]];
    _eo[i] = (s.eo[mv.ep[i]] + mv.eo[i]) % 2;
  }
  s.cp.set(_cp);
  s.co.set(_co);
  s.ep.set(_ep);
  s.eo.set(_eo);
}

export function isSolved(s: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------------ facelets
export function cubeToFacelets(s: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let p = 0; p < 8; p++) {
    const c = s.cp[p];
    // The cubie's home faces in order hold its colours; its primary colour
    // sits on position facelet co[p], the cyclic order preserved.
    for (let j = 0; j < 3; j++) {
      const homeFace = CORNER_FACES[c][(((j - s.co[p]) % 3) + 3) % 3];
      out[CORNER_FACELET[p][j]] = FACES[homeFace];
    }
  }
  for (let p = 0; p < 12; p++) {
    const e = s.ep[p];
    const homeFaces = EDGE_FACES[e];
    out[EDGE_FACELET[p][0]] = FACES[homeFaces[s.eo[p]]];
    out[EDGE_FACELET[p][1]] = FACES[homeFaces[1 - s.eo[p]]];
  }
  return out.join('');
}

export function cubeFromFacelets(str: string): CubeState | null {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const s = solvedCube();
  const seenC = new Set<number>();
  for (let p = 0; p < 8; p++) {
    const letters = CORNER_FACELET[p].map((ix) => str[ix]).join('');
    const sorted = letters.split('').sort().join('');
    const c = CORNER_COLORS.findIndex((cc) => cc.split('').sort().join('') === sorted);
    if (c < 0 || seenC.has(c)) return null;
    seenC.add(c);
    s.cp[p] = c;
    const prim = primaryColor(c, true);
    s.co[p] = letters.indexOf(prim);
  }
  const seenE = new Set<number>();
  for (let p = 0; p < 12; p++) {
    const a = str[EDGE_FACELET[p][0]];
    const b = str[EDGE_FACELET[p][1]];
    const key = [a, b].sort().join('');
    const e = EDGE_COLORS.findIndex((ec) => ec.split('').sort().join('') === key);
    if (e < 0 || seenE.has(e)) return null;
    seenE.add(e);
    s.ep[p] = e;
    s.eo[p] = a === primaryColor(e, false) ? 0 : 1;
  }
  if (cubeToFacelets(s) !== str) return null;
  return s;
}

// ------------------------------------------------------------------ coordinates
// Kociemba's coordinates. Each has a get (cube -> index) and a set (index
// -> cube with everything else solved); move tables are built by
// set(i) -> turn -> get(). The rankings are standard combinatorial
// (colex for the position part, Lehmer code for the permutation part);
// solved is always 0.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) s = (s * i) / j;
  return s;
}
// Rank of a k-subset of {0..n-1} (member[j] true), counting positions from
// the start: solved (the first k positions) ranks 0.
function combRankStart(member: boolean[], n: number): number {
  let rank = 0;
  let x = 0;
  for (let j = 0; j < n; j++) {
    if (member[j]) {
      rank += cnk(j, x + 1);
      x++;
    }
  }
  return rank;
}
function combUnrankStart(rank: number, n: number, k: number): boolean[] {
  const member = new Array<boolean>(n).fill(false);
  let r = k;
  for (let j = n - 1; j >= 0 && r > 0; j--) {
    const c = cnk(j, r);
    if (rank >= c) {
      member[j] = true;
      rank -= c;
      r--;
    }
  }
  return member;
}
// Same, counting positions from the end: the LAST k positions rank 0.
function combRankEnd(member: boolean[], n: number): number {
  let rank = 0;
  let x = 0;
  for (let j = n - 1; j >= 0; j--) {
    if (member[j]) {
      rank += cnk(n - 1 - j, x + 1);
      x++;
    }
  }
  return rank;
}
function combUnrankEnd(rank: number, n: number, k: number): boolean[] {
  const member = new Array<boolean>(n).fill(false);
  let r = k;
  for (let j = 0; j < n && r > 0; j++) {
    const c = cnk(n - 1 - j, r);
    if (rank >= c) {
      member[j] = true;
      rank -= c;
      r--;
    }
  }
  return member;
}
// Lehmer-code rank of `seq` (k distinct values, in position order) over
// the universe 0..n-1; the sorted sequence ranks 0. Inverse below.
function permRank(seq: number[], k: number, n: number): number {
  const used = new Array<boolean>(n).fill(false);
  let rank = 0;
  for (let i = 0; i < k; i++) {
    let c = 0;
    for (let v = 0; v < seq[i]; v++) if (!used[v]) c++;
    rank = rank * (k - i) + c;
    used[seq[i]] = true;
  }
  return rank;
}
function permUnrank(rank: number, k: number, n: number): number[] {
  const avail: number[] = [];
  for (let v = 0; v < n; v++) avail.push(v);
  const seq = new Array<number>(k);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const c = (rank / f) | 0;
    rank %= f;
    seq[i] = avail[c];
    avail.splice(c, 1);
  }
  return seq;
}

// twist: base-3 number of co[0..6] (co[7] follows from the sum mod 3).
export const N_TWIST = 2187;
export function getTwist(s: CubeState): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + s.co[i];
  return v;
}
export function setTwist(s: CubeState, v: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    s.co[i] = v % 3;
    sum += s.co[i];
    v = (v / 3) | 0;
  }
  s.co[7] = (3 - (sum % 3)) % 3;
}
// flip: base-2 number of eo[0..10].
export const N_FLIP = 2048;
export function getFlip(s: CubeState): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + s.eo[i];
  return v;
}
export function setFlip(s: CubeState, v: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    s.eo[i] = v % 2;
    sum += s.eo[i];
    v = (v / 2) | 0;
  }
  s.eo[11] = (2 - (sum % 2)) % 2;
}
// FRtoBR (0..11879): which 4 of the 12 edge positions hold the slice edges
// (FR, FL, BL, BR, i.e. ep 8..11), ranked from the end, times 24, plus the
// Lehmer rank of those 4 edges in position order.
export const N_FRTOBR = 11880;
export const N_SLICE = 495;
export function getFRtoBR(s: CubeState): number {
  const member = new Array<boolean>(12).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 12; j++) {
    if (s.ep[j] >= 8) {
      member[j] = true;
      seq.push(s.ep[j] - 8);
    }
  }
  return combRankEnd(member, 12) * 24 + permRank(seq, 4, 4);
}
export function setFRtoBR(s: CubeState, v: number): void {
  const comb = (v / 24) | 0;
  const perm = v % 24;
  const member = combUnrankEnd(comb, 12, 4);
  // The permutation part ranks the 4 slice edges (8..11) in position order.
  const seq = permUnrank(perm, 4, 4).map((x) => x + 8);
  s.ep.fill(-1);
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (member[j]) s.ep[j] = seq[k++];
  }
}
// URFtoDLF (0..20159): which 6 of the 8 corner positions hold corners
// 0..5, ranked from the start, times 720, plus their Lehmer rank.
export const N_URFTODLF = 20160;
export function getURFtoDLF(s: CubeState): number {
  const member = new Array<boolean>(8).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 8; j++) {
    if (s.cp[j] >= 0 && s.cp[j] <= 5) {
      member[j] = true;
      seq.push(s.cp[j]);
    }
  }
  return combRankStart(member, 8) * 720 + permRank(seq, 6, 6);
}
export function setURFtoDLF(s: CubeState, v: number): void {
  const comb = (v / 720) | 0;
  const perm = v % 720;
  const member = combUnrankStart(comb, 8, 6);
  const seq = permUnrank(perm, 6, 6);
  s.cp.fill(-1);
  let k = 0;
  for (let j = 0; j < 8; j++) {
    if (member[j]) s.cp[j] = seq[k++];
  }
}
// URtoDF (0..20159): the same for edges 0..5. Only meaningful (index
// < 20160) when those edges sit inside the 8 U/D positions, which is
// exactly the phase-2 subgroup: phase-1 moves keep them there, and the
// phase-2 search only ever reads this coordinate there.
export const N_URTODF = 20160;
export function getURtoDF(s: CubeState): number {
  const member = new Array<boolean>(12).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 12; j++) {
    if (s.ep[j] >= 0 && s.ep[j] <= 5) {
      member[j] = true;
      seq.push(s.ep[j]);
    }
  }
  return combRankStart(member, 12) * 720 + permRank(seq, 6, 6);
}
export function setURtoDF(s: CubeState, v: number): void {
  const comb = (v / 720) | 0;
  const perm = v % 720;
  const member = combUnrankStart(comb, 12, 6);
  const seq = permUnrank(perm, 6, 6);
  s.ep.fill(-1);
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (member[j]) s.ep[j] = seq[k++];
  }
}
// URtoUL / UBtoDF (0..1319): edges 0..2 / 3..5 among the 12 positions.
// Inside the subgroup they sit in the 8 U/D positions, so their value is
// < 336 there; the merge table below is built over that range.
const N_URTOUL = 1320;
const N_UBTODF = 1320;
const N_MERGE = 336;
export function getURtoUL(s: CubeState): number {
  const member = new Array<boolean>(12).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 12; j++) {
    if (s.ep[j] >= 0 && s.ep[j] <= 2) {
      member[j] = true;
      seq.push(s.ep[j]);
    }
  }
  return combRankStart(member, 12) * 6 + permRank(seq, 3, 3);
}
export function setURtoUL(s: CubeState, v: number): void {
  const comb = (v / 6) | 0;
  const perm = v % 6;
  const member = combUnrankStart(comb, 12, 3);
  const seq = permUnrank(perm, 3, 3);
  s.ep.fill(-1);
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (member[j]) s.ep[j] = seq[k++];
  }
}
export function getUBtoDF(s: CubeState): number {
  const member = new Array<boolean>(12).fill(false);
  const seq: number[] = [];
  for (let j = 0; j < 12; j++) {
    if (s.ep[j] >= 3 && s.ep[j] <= 5) {
      member[j] = true;
      seq.push(s.ep[j] - 3);
    }
  }
  return combRankStart(member, 12) * 6 + permRank(seq, 3, 3);
}
export function setUBtoDF(s: CubeState, v: number): void {
  const comb = (v / 6) | 0;
  const perm = v % 6;
  const member = combUnrankStart(comb, 12, 3);
  const seq = permUnrank(perm, 3, 3).map((x) => x + 3);
  s.ep.fill(-1);
  let k = 0;
  for (let j = 0; j < 12; j++) {
    if (member[j]) s.ep[j] = seq[k++];
  }
}

export function cornerParity(s: CubeState): number {
  let inv = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) if (s.cp[j] > s.cp[i]) inv++;
  }
  return inv % 2;
}

// ------------------------------------------------------------------ tables
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
export const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// After a move of face `last`, the next move may not repeat the face, and
// an opposite face may only follow in the order U D, R L, F B (never the
// reverse): this canonical order keeps each sequence counted once.
function nextMoves(last: number, phase2: boolean): number[] {
  const out: number[] = [];
  const pool = phase2 ? MOVES2 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  for (const m of pool) {
    const face = (m / 3) | 0;
    if (last === 6) {
      out.push(m);
    } else if (face !== last && face !== last - 3) {
      out.push(m);
    }
  }
  return out;
}
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
for (let last = 0; last <= 6; last++) {
  NEXT1.push(nextMoves(last, false));
  NEXT2.push(nextMoves(last, true));
}

export const T: Record<string, Int32Array | Uint8Array> = {};
let TABLES_READY = false;

// Build a move table for one coordinate: rows are coordinate values, the
// 18 columns are the moves. A scratch cube is re-set for each row, then
// turned face by face (4 quarter turns per face restore it).
function buildMoveTable(
  size: number,
  set: (s: CubeState, v: number) => void,
  get: (s: CubeState) => number,
): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = solvedCube();
  for (let i = 0; i < size; i++) {
    // Reset the whole cube to solved, then set only this coordinate.
    cube.cp.set([0, 1, 2, 3, 4, 5, 6, 7]);
    cube.co.fill(0);
    cube.ep.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    cube.eo.fill(0);
    set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyMove(cube, f * 3);
        table[i * 18 + f * 3 + k] = get(cube);
      }
      applyMove(cube, f * 3); // fourth quarter turn restores the row's cube
    }
  }
  return table;
}

// Breadth-first distances from 0 over `size` states, `moves` allowed, with
// `next(state, move)` giving the neighbour. Queue-based: each state is
// expanded once.
function buildPruningTable(
  size: number,
  moves: number[],
  next: (state: number, m: number) => number,
): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur] + 1;
    for (let k = 0; k < moves.length; k++) {
      const nb = next(cur, moves[k]);
      if (nb >= 0 && nb < size && table[nb] === 255) {
        table[nb] = d;
        queue[tail++] = nb;
      }
    }
  }
  return table;
}

const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

export function initTables(): void {
  if (TABLES_READY) return;
  T.twist = buildMoveTable(N_TWIST, setTwist, getTwist);
  T.flip = buildMoveTable(N_FLIP, setFlip, getFlip);
  T.frtobr = buildMoveTable(N_FRTOBR, setFRtoBR, getFRtoBR);
  T.urftodlf = buildMoveTable(N_URFTODLF, setURFtoDLF, getURFtoDLF);
  T.urtodf = buildMoveTable(N_URTODF, setURtoDF, getURtoDF);
  T.urtoul = buildMoveTable(N_URTOUL, setURtoUL, getURtoUL);
  T.ubtodf = buildMoveTable(N_UBTODF, setUBtoDF, getUBtoDF);
  // Merge: (URtoUL, UBtoDF) inside the subgroup -> URtoDF. Both coordinates
  // are < 336 there, so the table is 336 x 336.
  const merge = new Int32Array(N_MERGE * N_MERGE);
  const a = solvedCube();
  const b = solvedCube();
  for (let x = 0; x < N_MERGE; x++) {
    for (let y = 0; y < N_MERGE; y++) {
      a.cp.set([0, 1, 2, 3, 4, 5, 6, 7]);
      a.co.fill(0);
      a.ep.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      a.eo.fill(0);
      b.cp.set([0, 1, 2, 3, 4, 5, 6, 7]);
      b.co.fill(0);
      b.ep.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      b.eo.fill(0);
      setURtoUL(a, x);
      setUBtoDF(b, y);
      // Combine: take the placed edges of a, then of b; the rest stay -1
      // only where neither placed, which cannot happen for valid pairs.
      const ep = new Int8Array(12).fill(-1);
      for (let i = 0; i < 12; i++) {
        if (a.ep[i] !== -1) ep[i] = a.ep[i];
      }
      let bad = false;
      for (let i = 0; i < 12; i++) {
        if (b.ep[i] !== -1) {
          if (ep[i] !== -1 && ep[i] !== b.ep[i]) {
            bad = true;
            break;
          }
          ep[i] = b.ep[i];
        }
      }
      if (bad) {
        merge[x * N_MERGE + y] = -1;
        continue;
      }
      const c = solvedCube();
      c.ep.set(ep);
      merge[x * N_MERGE + y] = getURtoDF(c);
    }
  }
  T.merge = merge;
  const twist = T.twist as Int32Array;
  const flip = T.flip as Int32Array;
  const frtobr = T.frtobr as Int32Array;
  const urftodlf = T.urftodlf as Int32Array;
  const urtodf = T.urtodf as Int32Array;
  // Phase-1 pruning: (slice, twist) and (slice, flip). The slice part of a
  // move depends only on the slice combination, so row slice*24 (perm 0)
  // gives it: new slice = frtobr[(slice*24)*18 + m] / 24.
  T.sliceTwist = buildPruningTable(N_SLICE * N_TWIST, ALL18, (i, m) => {
    const slice = i % N_SLICE;
    const tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = buildPruningTable(N_SLICE * N_FLIP, ALL18, (i, m) => {
    const slice = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + ((frtobr[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: (slice perm 0..23, corner perm, parity) and
  // (slice perm, edge perm, parity). A quarter turn flips corner parity,
  // a half turn does not.
  const parityAfter = (parity: number, m: number): number =>
    (m % 3 === 1 ? parity : parity ^ 1);
  T.sliceURFtoDLFParity = buildPruningTable(24 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % 24;
    const c = ((i / 2 / 24) | 0);
    const ns = frtobr[slice * 18 + m] % 24;
    return (urftodlf[c * 18 + m] * 24 + ns) * 2 + parityAfter(parity, m);
  });
  T.sliceURtoDFParity = buildPruningTable(24 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % 24;
    const c = ((i / 2 / 24) | 0);
    const ns = frtobr[slice * 18 + m] % 24;
    return (urtodf[c * 18 + m] * 24 + ns) * 2 + parityAfter(parity, m);
  });
  TABLES_READY = true;
}

// ------------------------------------------------------------------ the search
// Two-phase IDA*: phase 1 walks to the subgroup <U, D, R2, F2, L2, B2> by
// iterative deepening; every phase-1 path that lands in the subgroup is
// finished by a phase-2 search inside the moves left. The search keeps
// going after the first solution until its node budget is spent, keeping
// the shortest solution found. It counts nodes, never the clock, so two
// runs on the same cubes write the same bytes.

export type SolveResult = { moves: number[] | null; nodes: number };

export const SEARCH_STATS = { phase1: 0, phase2: 0, attempts: 0 };

export function solveCube(cube: CubeState, opts: { maxLength?: number; nodes?: number; first?: boolean; stopAt?: number } = {}): SolveResult {
  initTables();
  const maxLength = opts.maxLength ?? 22;
  const nodeBudget = opts.nodes ?? Infinity;
  const first = opts.first ?? false;
  const stopAt = opts.stopAt ?? 0;
  const twist = T.twist as Int32Array;
  const flip = T.flip as Int32Array;
  const frtobr = T.frtobr as Int32Array;
  const urftodlf = T.urftodlf as Int32Array;
  const urtodf = T.urtodf as Int32Array;
  const urtoul = T.urtoul as Int32Array;
  const ubtodf = T.ubtodf as Int32Array;
  const merge = T.merge as Int32Array;
  const sliceTwist = T.sliceTwist as Uint8Array;
  const sliceFlip = T.sliceFlip as Uint8Array;
  const sliceURFtoDLFParity = T.sliceURFtoDLFParity as Uint8Array;
  const sliceURtoDFParity = T.sliceURtoDFParity as Uint8Array;

  const flip0 = getFlip(cube);
  const twist0 = getTwist(cube);
  const frtobr0 = getFRtoBR(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = getURFtoDLF(cube);
  const urtoul0 = getURtoUL(cube);
  const ubtodf0 = getUBtoDF(cube);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;
  // Per-level node cap (kept off: sampling depths instead of exhausting
  // them scored worse — the good solutions turn up late in a level's
  // enumeration, so levels are searched exhaustively now).
  let levelLimit = Infinity;
  let levelDone = false;
  const useLevelCap = false;

  const dist1 = (fl: number, tw: number, sl: number): number => {
    const a = sliceFlip[N_SLICE * fl + sl];
    const b = sliceTwist[N_SLICE * tw + sl];
    return a > b ? a : b;
  };
  // In phase 2 the cube is in the subgroup, so the FRtoBR coordinate is
  // just its slice permutation (0..23): the combination part is 0 there.
  const dist2 = (udf: number, udlf: number, fr: number, par: number): number => {
    const a = sliceURtoDFParity[(24 * udf + fr) * 2 + par];
    const b = sliceURFtoDLFParity[(24 * udlf + fr) * 2 + par];
    return a > b ? a : b;
  };

  function phase2(
    depth: number, togo: number,
    udf: number, udlf: number, fr: number, par: number, last: number,
  ): boolean {
    if (++spent > nodeBudget) {
      stop = true;
      return false;
    }
    if (spent > levelLimit) {
      levelDone = true;
      return false;
    }
    SEARCH_STATS.phase2++;
    if (togo === 0) return dist2(udf, udlf, fr, par) === 0;
    if (dist2(udf, udlf, fr, par) > togo) return false;
    const next = NEXT2[last];
    // Best-first: try the moves that leave the smallest phase-2 distance
    // first. The order is deterministic (insertion sort, stable).
    const n = next.length;
    for (let k = 0; k < n; k++) {
      const m = next[k];
      _oM[depth][k] = m;
      _oUdf[depth][k] = urtodf[udf * 18 + m];
      _oUdlf[depth][k] = urftodlf[udlf * 18 + m];
      _oFr[depth][k] = frtobr[fr * 18 + m];
      _oPar[depth][k] = m % 3 === 1 ? par : par ^ 1;
      _oD[depth][k] = dist2(_oUdf[depth][k], _oUdlf[depth][k], _oFr[depth][k], _oPar[depth][k]);
    }
    for (let i = 1; i < n; i++) {
      const m = _oM[depth][i];
      const a = _oUdf[depth][i];
      const b = _oUdlf[depth][i];
      const c = _oFr[depth][i];
      const p = _oPar[depth][i];
      const d = _oD[depth][i];
      let j = i - 1;
      while (j >= 0 && _oD[depth][j] > d) {
        _oM[depth][j + 1] = _oM[depth][j];
        _oUdf[depth][j + 1] = _oUdf[depth][j];
        _oUdlf[depth][j + 1] = _oUdlf[depth][j];
        _oFr[depth][j + 1] = _oFr[depth][j];
        _oPar[depth][j + 1] = _oPar[depth][j];
        _oD[depth][j + 1] = _oD[depth][j];
        j--;
      }
      _oM[depth][j + 1] = m;
      _oUdf[depth][j + 1] = a;
      _oUdlf[depth][j + 1] = b;
      _oFr[depth][j + 1] = c;
      _oPar[depth][j + 1] = p;
      _oD[depth][j + 1] = d;
    }
    for (let k = 0; k < n; k++) {
      const m = _oM[depth][k];
      path[depth] = m;
      if (
        phase2(
          depth + 1, togo - 1,
          _oUdf[depth][k], _oUdlf[depth][k], _oFr[depth][k], _oPar[depth][k],
          (m / 3) | 0,
        )
      ) return true;
      if (stop || levelDone) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let udlf = urftodlf0;
    let fr = frtobr0;
    let par = parity0;
    let uul = urtoul0;
    let ubdf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      udlf = urftodlf[udlf * 18 + m];
      fr = frtobr[fr * 18 + m];
      par = m % 3 === 1 ? par : par ^ 1;
      uul = urtoul[uul * 18 + m];
      ubdf = ubtodf[ubdf * 18 + m];
    }
    const udf = merge[uul * N_MERGE + ubdf];
    if (udf < 0) return; // cannot happen for a real subgroup cube
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(udf, udlf, fr, par);
    SEARCH_STATS.attempts++;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, udf, udlf, fr, par, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first || bestLen <= stopAt) stop = true;
        return;
      }
      if (stop || levelDone) return;
    }
  }

  function phase1(
    depth: number, togo: number,
    fl: number, tw: number, sl: number, last: number,
  ): void {
    if (++spent > nodeBudget) {
      stop = true;
      return;
    }
    if (spent > levelLimit) {
      levelDone = true;
      return;
    }
    SEARCH_STATS.phase1++;
    if (togo === 0) {
      // In the subgroup, and the last move is not itself a phase-2 move
      // (that path is also reached at a shorter depth): finish it.
      if (dist1(fl, tw, sl) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    // Best-first: try the moves that leave the smallest phase-1 distance
    // first (stable insertion sort, deterministic).
    const n = next.length;
    for (let k = 0; k < n; k++) {
      const m = next[k];
      _oM[depth][k] = m;
      _oFl[depth][k] = flip[fl * 18 + m];
      _oTw[depth][k] = twist[tw * 18 + m];
      _oSl[depth][k] = (frtobr[sl * 24 * 18 + m] / 24) | 0;
      _oD[depth][k] = dist1(_oFl[depth][k], _oTw[depth][k], _oSl[depth][k]);
    }
    for (let i = 1; i < n; i++) {
      const m = _oM[depth][i];
      const a = _oFl[depth][i];
      const b = _oTw[depth][i];
      const c = _oSl[depth][i];
      const d = _oD[depth][i];
      let j = i - 1;
      while (j >= 0 && _oD[depth][j] > d) {
        _oM[depth][j + 1] = _oM[depth][j];
        _oFl[depth][j + 1] = _oFl[depth][j];
        _oTw[depth][j + 1] = _oTw[depth][j];
        _oSl[depth][j + 1] = _oSl[depth][j];
        _oD[depth][j + 1] = _oD[depth][j];
        j--;
      }
      _oM[depth][j + 1] = m;
      _oFl[depth][j + 1] = a;
      _oTw[depth][j + 1] = b;
      _oSl[depth][j + 1] = c;
      _oD[depth][j + 1] = d;
    }
    for (let k = 0; k < n; k++) {
      const m = _oM[depth][k];
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        _oFl[depth][k], _oTw[depth][k], _oSl[depth][k], (m / 3) | 0,
      );
      if (stop || levelDone) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    levelLimit = useLevelCap ? spent + Math.max(1000, Math.floor((nodeBudget - spent) / 4)) : Infinity;
    levelDone = false;
    phase1(0, d1, flip0, twist0, slice0, 6);
    // A level that hit its cap just moves on to the next depth; only the
    // global budget or a found optimum stops the search.
    levelDone = false;
    levelLimit = Infinity;
  }
  return { moves: best, nodes: Math.min(spent, nodeBudget) };
}

// A plain first-solution search (maxLength 24) as a safety net, used only
// if the budgeted search somehow finds nothing.
function firstSolution(cube: CubeState): number[] | null {
  const r = solveCube(cube, { maxLength: 24, nodes: 500000, first: true });
  return r.moves;
}

// ------------------------------------------------------------------
// Whole-cube rotations: solve the same physical cube with the two-phase
// subgroup on each of the three axes (U/D, R/L, F/B) and keep the
// shortest answer. A rotation phi relabels the cube as
//   newString[phi(p)] = phi_letter(oldString[p])
// (positions permuted by phi, colour names renamed by phi), and a move of
// face g on the relabelled cube is a move of face phi^-1(g) on the
// original, same power: rotations preserve clockwise-ness.

export function faceletCoords(face: number, row: number, col: number): number[] {
  if (face === 0) return [col - 1, 1, row - 1];
  if (face === 1) return [1, 1 - row, 1 - col];
  if (face === 2) return [col - 1, 1 - row, 1];
  if (face === 3) return [col - 1, -1, 1 - row];
  if (face === 4) return [-1, 1 - row, col - 1];
  return [1 - col, 1 - row, -1];
}

type AxisRot = { axis: number; dir: number } | null;
export const AXES: AxisRot[] = [
  null, // U/D axis, as given
  { axis: 2, dir: -1 }, // about F: the R/L axis becomes the phase-1 axis
  { axis: 0, dir: 1 }, // about R: the F/B axis becomes the phase-1 axis
];

function axisMaps(rot: AxisRot): { posPerm: number[]; letterMap: string[]; invLetter: number[] } {
  const posPerm = new Array<number>(54);
  const letterMap = new Array<string>(6);
  const invLetter = new Array<number>(6);
  const faceOfNormal = (n: number[]): number =>
    FACE_NORMAL.findIndex((m) => vecEq(m, n));
  for (let f = 0; f < 6; f++) {
    const nf = rot === null ? f : faceOfNormal(rot90(FACE_NORMAL[f], rot.axis, rot.dir));
    letterMap[f] = FACES[nf];
    invLetter[nf] = f;
  }
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0;
    const rem = i % 9;
    const row = (rem / 3) | 0;
    const col = rem % 3;
    if (rot === null) {
      posPerm[i] = i;
      continue;
    }
    const pos = faceletCoords(face, row, col);
    const np = rot90(pos, rot.axis, rot.dir);
    const nn = rot90(FACE_NORMAL[face], rot.axis, rot.dir);
    const nf = faceOfNormal(nn);
    posPerm[i] = faceletIndex(nf, np[0], np[1], np[2]);
  }
  return { posPerm, letterMap, invLetter };
}

export function relabelString(str: string, rot: AxisRot): string {
  if (rot === null) return str;
  const { posPerm, letterMap } = axisMaps(rot);
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) {
    out[posPerm[i]] = letterMap[FACES.indexOf(str[i])];
  }
  return out.join('');
}

// A move list for the relabelled cube, translated back to the original
// cube's faces (same powers).
export function translateMovesBack(moves: number[], rot: AxisRot): number[] {
  if (rot === null) return moves.slice();
  const { invLetter } = axisMaps(rot);
  return moves.map((m) => invLetter[(m / 3) | 0] * 3 + (m % 3));
}

// Solve on every axis with a share of the node budget; keep the shortest
// solution that replays to solved on the original cube.
export function solveCubeBest(
  cube: CubeState,
  opts: { maxLength?: number; nodes?: number } = {},
): SolveResult {
  initTables();
  const nodeBudget = opts.nodes ?? 30000000;
  const maxLength = opts.maxLength ?? 22;
  let best: number[] | null = null;
  let bestLen = maxLength + 1;
  let spentTotal = 0;
  const axes = AXES.length;
  for (let a = 0; a < axes; a++) {
    if (best !== null && bestLen <= 14) break; // 14 moves is 1000 points for any par here
    const share = Math.max(1000, Math.floor((nodeBudget - spentTotal) / (axes - a)));
    const str = relabelString(cubeToFacelets(cube), AXES[a]);
    const rc = cubeFromFacelets(str);
    if (rc === null) continue;
    const r = solveCube(rc, { maxLength, nodes: share, stopAt: 14 });
    spentTotal += r.nodes;
    if (r.moves === null) continue;
    const back = translateMovesBack(r.moves, AXES[a]);
    // Verify by replaying on the original cube with our own model.
    const probe = solvedCube();
    probe.cp.set(cube.cp);
    probe.co.set(cube.co);
    probe.ep.set(cube.ep);
    probe.eo.set(cube.eo);
    for (const m of back) applyMove(probe, m);
    if (!isSolved(probe)) continue;
    if (back.length < bestLen) {
      best = back;
      bestLen = back.length;
    }
  }
  return { moves: best, nodes: Math.min(spentTotal, nodeBudget) };
}

// ------------------------------------------------------------------ driver
// Budget: counted nodes, shared across the set. Each cube gets an equal
// share of what is left; a cube solved to 14 moves (1000 points for any
// par here) stops early and leaves its share to the cubes after it. The
// whole run is deterministic: the same cubes always cost the same nodes.
export const TOTAL_NODE_BUDGET = 200000000;

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  const ids = readdirSync(I).sort();
  let pool = TOTAL_NODE_BUDGET;
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const budget = Math.max(1000, Math.floor(pool / (ids.length - k)));
    const r = solveCubeBest(cube, { maxLength: 22, nodes: budget });
    pool -= r.nodes;
    let moves = r.moves;
    if (moves === null) moves = firstSolution(cube);
    if (moves === null) {
      // Last resort: an empty (valid, worth 0) answer rather than no file.
      moves = [];
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

// Run the driver only when this file is executed directly (not when a test
// imports it for its functions).
if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) {
  main();
}
