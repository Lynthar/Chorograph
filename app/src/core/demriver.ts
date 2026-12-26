/* 从高程推河：从图幅边与海往里淹，照地面高低一格一格来，每格流向已淹到的邻格里最陡的那个。
   洼地里的河因此沿原来的谷走到溢出口，不会在填平的地方拉直线。只在导入高程时跑，结果是普通的河。 */
import { simplifyLine, smoothNet } from "./gen2.ts";

/** 行 0 在南；z 是陆格的高程（米，格内最低点最好：细谷才不被抹掉）；wet：0 陆、1 海、2 湖；格宽按公里；px 是一格一边几个像素 */
export interface RiverIn { cols: number; rows: number; z: Float32Array; wet: Uint8Array; kmy: number; kmx(r: number): number; px: number }
/** 一条河，从上游到下游：P 是格坐标 x、y 交错（整数＝格心），W 是逐点水面宽（米） */
export interface DemRiver { P: number[]; W: number[] }

/** 走水的网格至多这么多格：再多只是更慢，河的位置照样落在原来的格上 */
const FLOW_CELLS = 2e6;
/** cells 格的图每格还能分几乘几块来走水 */
export const flowSplit = (cells: number): number => Math.max(1, Math.floor(Math.sqrt(FLOW_CELLS / cells)));
/** 内流盆：在一格罩住 SINK_PX 个像素的网格上仍低过溢出口 SINK_M 米、淹得满 SINK_CELLS 格。再浅再小的多半是峡谷、坝与桥被像素抹平 */
const SINK_PX = 8, SINK_M = 150, SINK_CELLS = 100;
/** 约一公里见方的块里高差不到 FLAT_M·√块宽 的地看不出坡：汇水里有坡的地不到门槛的 FED，画出来的是高程噪声，不是河 */
const FLAT_M = 12, FED = 0.3;
/** 水面宽（米）＝WIDTH_K·√汇水面积（平方公里） */
const WIDTH_K = 0.75;
/** 河线抽稀的容差（走水网格的格） */
const LINE_TOL = 0.3;

const DC = [1, 1, 0, -1, -1, -1, 0, 1], DR = [0, 1, 1, 1, 0, -1, -1, -1];

/** 走水的网格；at 是每格在原网格上落在哪一格（格里最低的那个） */
interface Mesh extends RiverIn { at: Int32Array }

/** 每 q×q 格并成一格，高程取最低的陆格；水过半的算水 */
function shrink(g: Mesh, q: number): Mesh {
  if (q <= 1) return g;
  const cols = Math.ceil(g.cols / q), rows = Math.ceil(g.rows / q), N = cols * rows, z = new Float32Array(N), wet = new Uint8Array(N), at = new Int32Array(N);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const n = [0, 0, 0], low = [-1, -1, -1];
    for (let y = r * q; y < Math.min(g.rows, r * q + q); y++) for (let i = y * g.cols + c * q; i < y * g.cols + Math.min(g.cols, c * q + q); i++) {
      const k = g.wet[i]; n[k]++;
      if (low[k] < 0 || g.z[i] < g.z[low[k]]) low[k] = i;
    }
    const k = n[1] + n[2] <= n[0] ? 0 : n[1] >= n[2] ? 1 : 2, i = r * cols + c;
    z[i] = g.z[low[k]]; wet[i] = k; at[i] = g.at[low[k]];
  }
  return { cols, rows, z, wet, at, kmy: g.kmy * q, kmx: r => g.kmx(Math.min(g.rows - 1, Math.floor((r + 0.5) * q))) * q, px: g.px * q };
}

/** 海取 0、湖取岸上最低的那格：河从湖里过，照水面走 */
function waterLevels(g: RiverIn): Float32Array {
  const { cols, rows, wet } = g, z = g.z.slice(), seen = new Uint8Array(z.length);
  for (let s = 0; s < z.length; s++) {
    if (wet[s] === 1) z[s] = 0;
    if (wet[s] !== 2 || seen[s]) continue;
    const comp = [s]; let lo = Infinity; seen[s] = 1;
    for (let k = 0; k < comp.length; k++) {
      const r = (comp[k] / cols) | 0, c = comp[k] - r * cols;
      for (let q = 0; q < 8; q++) {
        const y = r + DR[q], x = c + DC[q], j = y * cols + x;
        if (y < 0 || x < 0 || y >= rows || x >= cols) continue;
        if (wet[j] !== 2) lo = Math.min(lo, wet[j] ? 0 : g.z[j]);
        else if (!seen[j]) { seen[j] = 1; comp.push(j); }
      }
    }
    for (const i of comp) z[i] = lo < Infinity ? lo : 0;
  }
  return z;
}

/** order：淹到的先后（下游在前）；rcv：流向哪一格，−1＝到头；lev：淹到这一格时水面有多高 */
interface Flow { order: Int32Array; rcv: Int32Array; lev: Float32Array; z: Float32Array }

/** 流向。出口＝图幅边、海与 sinks */
function flood(g: RiverIn, sinks: number[]): Flow {
  const { cols, rows, wet, kmy } = g, N = cols * rows, z = waterLevels(g), st = new Uint8Array(N), rcv = new Int32Array(N).fill(-1), order = new Int32Array(N), lev = z.slice();
  const hk = new Float32Array(N), hv = new Int32Array(N); let hn = 0, no = 0;
  const push = (v: number): void => {   // 二叉堆，低的先出、一样高的号小的先出
    let i = hn++; const k = z[v];
    while (i > 0) { const p = (i - 1) >> 1; if (hk[p] < k || (hk[p] === k && hv[p] < v)) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
    hk[i] = k; hv[i] = v; st[v] = 1;
  };
  const pop = (): number => {
    const top = hv[0], k = hk[--hn], v = hv[hn]; let i = 0;
    for (let c = 1; c < hn; c = 2 * i + 1) {
      if (c + 1 < hn && (hk[c + 1] < hk[c] || (hk[c + 1] === hk[c] && hv[c + 1] < hv[c]))) c++;
      if (k < hk[c] || (k === hk[c] && v < hv[c])) break;
      hk[i] = hk[c]; hv[i] = hv[c]; i = c;
    }
    hk[i] = k; hv[i] = v;
    return top;
  };
  for (let i = 0; i < N; i++) { const c = i % cols; if (wet[i] === 1 || c === 0 || c === cols - 1 || i < cols || i >= N - cols) push(i); }
  for (const i of sinks) if (!st[i]) push(i);
  while (hn) {
    const i = pop(), r = (i / cols) | 0, c = i - r * cols, kx = g.kmx(r), out = rcv[i] < 0; let best = 0;
    st[i] = 2; order[no++] = i;
    for (let q = 0; q < 8; q++) {
      const y = r + DR[q], x = c + DC[q], j = y * cols + x;
      if (y < 0 || x < 0 || y >= rows || x >= cols) continue;
      if (!st[j]) { rcv[j] = i; lev[j] = Math.max(z[j], lev[i]); push(j); }
      else if (st[j] === 2 && !out) { const s = (z[i] - z[j]) / Math.hypot(DC[q] * kx, DR[q] * kmy); if (s > best) { best = s; rcv[i] = j; } }
    }
  }
  return { order, rcv, lev, z };
}

/** 内流盆的盆底（原网格的格号） */
function closedBasins(g: Mesh): number[] {
  const m = shrink(g, Math.ceil(SINK_PX / g.px)), { lev, z } = flood(m, []), N = z.length, seen = new Uint8Array(N), out: number[] = [];
  for (let s = 0; s < N; s++) {
    if (seen[s] || !(lev[s] > z[s])) continue;
    const comp = [s]; let low = s; seen[s] = 1;
    for (let k = 0; k < comp.length; k++) {
      const i = comp[k], c = i % m.cols;
      if (z[i] < z[low]) low = i;
      for (const j of [c > 0 ? i - 1 : -1, c < m.cols - 1 ? i + 1 : -1, i - m.cols, i + m.cols]) if (j >= 0 && j < N && !seen[j] && lev[j] === lev[s] && z[j] < lev[j]) { seen[j] = 1; comp.push(j); }
    }
    if (comp.length >= SINK_CELLS && lev[low] - z[low] >= SINK_M) out.push(m.at[low]);
  }
  return out;
}

/** 看不出坡的地 */
function flats(g: RiverIn): Uint8Array {
  const { cols, rows, z, wet, kmy } = g, out = new Uint8Array(z.length), b = Math.max(3, Math.round(1 / kmy)), lim = FLAT_M * Math.sqrt(b * kmy);
  for (let r0 = 0; r0 < rows; r0 += b) for (let c0 = 0; c0 < cols; c0 += b) {
    let lo = Infinity, hi = -Infinity; const r1 = Math.min(rows, r0 + b), c1 = Math.min(cols, c0 + b);
    for (let r = r0; r < r1; r++) for (let i = r * cols + c0; i < r * cols + c1; i++) if (!wet[i]) { if (z[i] < lo) lo = z[i]; if (z[i] > hi) hi = z[i]; }
    if (!(hi - lo >= lim)) for (let r = r0; r < r1; r++) out.fill(1, r * cols + c0, r * cols + c1);
  }
  return out;
}

/**
 * 推河。一条河从河头画到入海、入湖、汇进更大的河、内流盆底或图幅边为止；出湖口另起一条。
 * @param share 汇水面积到陆地的几分之一才画成河：越大河越多
 */
export function demRivers(g0: RiverIn, share: number): DemRiver[] {
  const N0 = g0.cols * g0.rows, at0 = new Int32Array(N0); for (let i = 0; i < N0; i++) at0[i] = i;
  const q = Math.ceil(Math.sqrt(N0 / FLOW_CELLS)), g = shrink({ ...g0, at: at0 }, q), { cols, rows, wet, at } = g, N = cols * rows;
  const sinks = closedBasins(g).map(i => Math.floor(((i / g0.cols) | 0) / q) * cols + Math.floor((i % g0.cols) / q));
  const { order, rcv } = flood(g, sinks), flat = flats(g), acc = new Float64Array(N), fed = new Float64Array(N); let land = 0;
  for (let k = N - 1; k >= 0; k--) {
    const i = order[k], j = rcv[i], a = g.kmx((i / cols) | 0) * g.kmy;
    acc[i] += a; if (!flat[i]) fed[i] += a; if (!wet[i]) land += a;
    if (j >= 0) { acc[j] += acc[i]; fed[j] += fed[i]; }
  }
  const min = land / share, net = (i: number): boolean => !wet[i] && acc[i] >= min && fed[i] >= FED * min;
  /* 干流来水：流进同一格的几条里汇水最多的，湖也算 */
  const main = new Int32Array(N).fill(-1), ix = new Int32Array(N).fill(-1), ids: number[] = [];
  for (let i = 0; i < N; i++) {
    if (net(i)) { ix[i] = ids.length; ids.push(i); }
    const j = rcv[i];
    if (j >= 0 && net(j) && (net(i) || (wet[i] === 2 && acc[i] >= min)) && (main[j] < 0 || acc[i] > acc[main[j]])) main[j] = i;
  }
  const X = Float64Array.from(ids, i => at[i] % g0.cols), Y = Float64Array.from(ids, i => (at[i] / g0.cols) | 0);
  smoothNet(X, Y, Int32Array.from(ids, i => rcv[i] < 0 ? -1 : ix[rcv[i]]), Int32Array.from(ids, i => main[i] < 0 ? -1 : ix[main[i]]));
  const out: DemRiver[] = [], width = (i: number): number => Math.max(1, Math.round(WIDTH_K * Math.sqrt(acc[i])));
  for (const s of ids) {
    if (main[s] >= 0 && !wet[main[s]]) continue;
    const P: number[] = [], W: number[] = [], put = (i: number, w: number): void => { if (ix[i] >= 0) P.push(X[ix[i]], Y[ix[i]]); else P.push(at[i] % g0.cols, (at[i] / g0.cols) | 0); W.push(w); };
    if (main[s] >= 0) put(main[s], width(s));
    put(s, width(s));
    let c = s, n = 1;
    for (let j = rcv[c]; j >= 0; j = rcv[c]) {
      const on = net(j) && main[j] === c;
      put(j, width(on ? j : c)); n++;
      if (!on) break;
      c = j;
    }
    if (n < 3) continue;
    const r = (c / cols) | 0, x = c % cols, k = P.length;
    if (rcv[c] < 0 && !wet[c] && (r === 0 || r === rows - 1 || x === 0 || x === cols - 1)) {   // 出图：画到图廓上
      P.push(x === 0 ? -0.5 : x === cols - 1 ? g0.cols - 0.5 : P[k - 2], r === 0 ? -0.5 : r === rows - 1 ? g0.rows - 0.5 : P[k - 1]); W.push(width(c));
    }
    const keep = simplifyLine(P, W, new Uint8Array(W.length), LINE_TOL), R: DemRiver = { P: [], W: [] };
    for (let i = 0; i < W.length; i++) if (keep[i]) { R.P.push(P[2 * i], P[2 * i + 1]); R.W.push(W[i]); }
    out.push(R);
  }
  return out;
}
