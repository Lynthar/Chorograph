/* 母图快照（World.terrainSnap）：从战略图生成的战术图带着的地形底稿——类别栅格（行程编码）、基底高程样点（Float32 米）与河道。
   这里管存档形态与网格分辨率的展开；写端在 core/tactical，读端在 core/grid（底稿地类）与 core/elev（高程）。 */
import { canonComposite, terrainProps } from "./constants.ts";
import type { BBox, SnapRiv, TerrainSnap } from "./types.ts";

/** 基底高程样点的间距（图上的格）：母图的嵌套解约 0.8 km 一个样点，四格一个不丢东西；战场模板照同一个间距求解 */
export const SNAP_H_CELLS = 4;
/** 栅格边长上限（格）：与带底稿的图的行列封顶同值（core/scale 的 base），再大的是坏档 */
export const SNAP_MAX_DIM = 4096;
/** 紧凑存法一级最细到 1/SNAP_Q_MAX 米 */
const SNAP_Q_MAX = 1000;
/** 类别表上限：复合地类远少于它，超了是坏档 */
const SNAP_MAX_NAMES = 256;
/** 挨着水的陆格钳到水面之上的范围（格）与每远一格抬高的量（米）。第四版只钳紧挨着水的一圈、不抬：样点与格一样密，钳远了会把湖下游的低地抬到湖面 */
const SHORE_CLAMP_CELLS = 3, SHORE_CLAMP_M = 2;
/** 谷坡（米/米）：河谷在谷底之外按它回到原地面。存进快照，改它只影响之后生成的图 */
export const SNAP_VALLEY_SLOPE = 0.15;
/** 刻谷最远够到离河道多少米（比它深的谷只修到这么远）与对应的格数封顶 */
const SNAP_VALLEY_REACH_M = 3000, SNAP_DISC_MAX = 256;
/** 河道的条数与顶点总数上限：超了是坏档 */
const SNAP_RIV_MAX_N = 4096, SNAP_RIV_MAX_PTS = 400_000;
/** 河道自报的格边（米）至少这么大：最小的战场切到最密也有近十米一格 */
const SNAP_RIV_MIN_CELL_M = 1;
/** 存进来的谷坡（米/米）至少这么陡：生成的图在 0.15 到 0.8；坡近乎平的，每个河道格都要铺满整个圆盘 */
const SNAP_RIV_MIN_SLOPE = 1e-3;
/** 刻谷的工作量上限，超了是坏档：一共碰多少次格（生成出来的图估 6 千万次，网格手编到最密 1.7 亿次）· 河道一共走多少步（每步半格，至多 7 万步） */
export const SNAP_RIV_MAX_WORK = 4e8;
const SNAP_RIV_MAX_STEPS = 1e7;
/** 当地基准面：一个高程样点周围 SNAP_BASE_R 个样点之内（样点约 0.4 km 一个）高程的 SNAP_BASE_PCT 分位；隔 SNAP_BASE_STRIDE 个样点算一个，中间插值 */
const SNAP_BASE_R = 8, SNAP_BASE_PCT = 0.25, SNAP_BASE_STRIDE = 2;

/**
 * 快照在一张地形网格上的展开。数组都是共享只读的，按 (快照对象, 网格几何) 记忆。
 * - cells：底稿地类（网格落在快照范围之外的格是 "plain"）
 * - has：这一格在快照范围内（1）
 * - m：陆格的基底高程（米）；水格与范围外的格不用
 * - sea：这一格是海（1）——战术图切到一半的湖靠它不被当成海
 * - chan：谷底格（离河道不到谷底半宽的陆格）的高程（米），别的格是 Infinity；没有河道＝null。这些格的 m 就是它
 * - v2：这份快照按第二版起的读法读（TerrainSnap.v 为 2 或 3）。下面四样只在这时且有河道时给：
 *   ord＝谷底格归哪个河道顶点（全部河道的顶点连排的序号；不是谷底＝−1）；vz＝各顶点的谷底高程（米）；
 *   vn＝各条河道的顶点数（自上游向下游）；vj＝各条河道末端汇入的那个顶点的序号（不汇入别的河道＝−1）
 * - v3：按第三版读（第二版之上，原是水的格换成陆地时以那片水的水面为底）；第三版 v2 同样为真。
 *   wl＝快照里水格的水面（米，别的格 NaN），只在第三版给
 * - v4：按第四版读（第三版之上，水样点存床面）；第四版 v3、v2 同样为真。bed＝水格的床面（米；陆格与没有床面数据的水格 NaN），只在第四版给
 */
export interface SnapField { cols: number; rows: number; cells: string[][]; has: Uint8Array; m: Float32Array; sea: Uint8Array; chan: Float32Array | null;
  v2?: boolean; ord?: Int32Array | null; vz?: Float32Array | null; vn?: Int32Array | null; vj?: Int32Array | null; v3?: boolean; wl?: Float32Array | null; v4?: boolean; bed?: Float32Array | null }

const b64ToBytes = (s: string): Uint8Array => { const bin = atob(s), o = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; };
/** 解得开、又恰好 n 个字节才算数；坏的＝null。只看串长猜不出里头有没有杂字符 */
const b64Exact = (s: unknown, n: number): Uint8Array | null => {
  if (typeof s !== "string" || s.length !== 4 * Math.ceil(n / 3)) return null;
  try { const b = b64ToBytes(s); return b.length === n ? b : null; } catch { return null; }
};
const bytesToB64 = (a: Uint8Array): string => { let s = ""; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
/* 高程的紧凑存法：取整到 1/q 米，与西、南、西南三格的平面预测作差，正负交错成非负数再加一，按 7 位一节写成变长字节；0＝没有数据。
   没有数据的格顶着预测值往下传，水陆交错处不会来回跳。 */
function packH(z: Float32Array, W: number, q: number): Uint8Array {
  const n = z.length, v = new Int32Array(n), out = new Uint8Array(n * 5);
  let o = 0;
  for (let i = 0; i < n; i++) {
    const g = predict(v, i, W);
    if (!(z[i] > -1e5 && z[i] < 1e5)) { v[i] = g; out[o++] = 0; continue; }
    v[i] = Math.round(z[i] * q);
    const d = v[i] - g;
    let u = (d < 0 ? -2 * d - 1 : 2 * d) + 1;
    while (u > 127) { out[o++] = (u % 128) | 128; u = Math.floor(u / 128); }
    out[o++] = u;
  }
  return out.slice(0, o);
}
const predict = (v: Int32Array, i: number, W: number): number => i % W ? (i >= W ? v[i - 1] + v[i - W] - v[i - W - 1] : v[i - 1]) : i >= W ? v[i - W] : 0;
function unpackH(b: Uint8Array, n: number, W: number, q: number): Float32Array {
  const v = new Int32Array(n), z = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++) {
    let u = 0, m = 1, x = 0;
    do { x = b[o++]; u += (x & 127) * m; m *= 128; } while (x & 128);
    const g = predict(v, i, W);
    if (!u) { v[i] = g; z[i] = NaN; continue; }
    u--;
    v[i] = g + (u % 2 ? -(u + 1) / 2 : u / 2);
    z[i] = v[i] / q;
  }
  return z;
}
/** 紧凑存法的字节对不对得上：恰好 n 个数，每个至多五节 */
function packedOk(s: string, n: number): boolean {
  if (s.length % 4 || s.length > 4 * Math.ceil(n * 5 / 3)) return false;
  let b: Uint8Array;
  try { b = b64ToBytes(s); } catch { return false; }
  let k = 0, run = 0;
  for (let i = 0; i < b.length; i++) if (b[i] & 128) { if (++run > 4) return false; } else { k++; run = 0; }
  return k === n && !run;
}
const dimOk = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= SNAP_MAX_DIM;
const posOk = (v: unknown): v is number => typeof v === "number" && isFinite(v) && v > 0;
const rivOk = (v: unknown): v is SnapRiv => {
  if (!v || typeof v !== "object") return false;
  const t = v as Record<string, unknown>;
  if (!Array.isArray(t.n) || t.n.length > SNAP_RIV_MAX_N || !posOk(t.cellM) || t.cellM < SNAP_RIV_MIN_CELL_M || !posOk(t.slope) || t.slope < SNAP_RIV_MIN_SLOPE) return false;
  let tot = 0;
  for (const k of t.n) { if (!Number.isInteger(k) || k < 2) return false; tot += k; }
  return tot <= SNAP_RIV_MAX_PTS && b64Exact(t.d, tot * 16) !== null;
};

/** 存档里的快照能不能用：形状、尺寸上限、行程总长都对得上，样点与河道真解得出那么多字节才算。坏的一律当没有 */
export function snapOk(s: unknown): s is TerrainSnap {
  if (!s || typeof s !== "object") return false;
  const t = s as Record<string, unknown>, bb = t.bb as Record<string, unknown> | null;
  if (!bb || typeof bb !== "object" || ![bb.lonMin, bb.lonMax, bb.latMin, bb.latMax].every(v => typeof v === "number" && isFinite(v))) return false;
  if (!dimOk(t.cols) || !dimOk(t.rows) || !dimOk(t.hcols) || !dimOk(t.hrows) || !posOk(t.step) || !posOk(t.hstep)) return false;
  if (!Array.isArray(t.names) || !t.names.length || t.names.length > SNAP_MAX_NAMES || !t.names.every(x => typeof x === "string")) return false;
  if (typeof t.sea !== "number" || !Number.isInteger(t.sea) || t.sea < -1 || t.sea >= t.names.length) return false;
  if (!Array.isArray(t.runs) || t.runs.length % 2 || t.runs.length > 2 * t.cols * t.rows) return false;
  let n = 0;
  for (let i = 0; i < t.runs.length; i += 2) {
    const id = t.runs[i], len = t.runs[i + 1];
    if (!Number.isInteger(id) || id < 0 || id >= t.names.length || !Number.isInteger(len) || len < 1) return false;
    n += len;
  }
  if (n !== t.cols * t.rows) return false;
  if (t.riv != null && !rivOk(t.riv)) return false;
  if (t.v != null && t.v !== 2 && t.v !== 3 && t.v !== 4) return false;
  if (t.src != null && t.src !== "import") return false;
  if (t.q == null) return b64Exact(t.h, t.hcols * t.hrows * 4) !== null;
  return typeof t.h === "string" && Number.isInteger(t.q) && (t.q as number) >= 1 && (t.q as number) <= SNAP_Q_MAX && packedOk(t.h, t.hcols * t.hrows);
}

/** 这份底稿存着海底与湖底：吃水与水深读数只在这种图上有数 */
export const hasBed = (w: { meta: { terrain?: string }; terrainSnap?: TerrainSnap }): boolean => w.meta.terrain === "snapshot" && !!w.terrainSnap && w.terrainSnap.v === 4;

/**
 * 打包成存档形态。
 * @param cls 类别栅格（行主序 rows×cols，行自南起），值是 names 的下标
 * @param sea names 里代表海的那个水类的下标（−1＝图上没有海）；别的水类都是湖
 * @param hm 基底高程样点（米，行主序 hrows×hcols，样点在格心）；水域上的样点存那片水的水面
 * @param q 高程取整到 1/q 米、用紧凑存法（整数 1–1000）；0＝逐位照存，体积是紧凑存法的两三倍。取整不能粗过几厘米：平地上一级一级的台阶会被等高线描出来
 */
export function packSnap(bb: BBox, step: number, cols: number, rows: number, names: string[], sea: number, cls: Uint16Array, hstep: number, hcols: number, hrows: number, hm: Float32Array, q = 0): TerrainSnap {
  const runs: number[] = [];
  for (let i = 0; i < cls.length;) { let j = i + 1; while (j < cls.length && cls[j] === cls[i]) j++; runs.push(cls[i], j - i); i = j; }
  if (q) return { bb: { ...bb }, step, cols, rows, names: names.slice(), sea, runs, hstep, hcols, hrows, q, h: bytesToB64(packH(hm, hcols, q)) };
  const b = new Uint8Array(hcols * hrows * 4), dv = new DataView(b.buffer);
  for (let i = 0; i < hcols * hrows; i++) dv.setFloat32(i * 4, hm[i], true);
  return { bb: { ...bb }, step, cols, rows, names: names.slice(), sea, runs, hstep, hcols, hrows, h: bytesToB64(b) };
}

/**
 * 打包河道（TerrainSnap.riv）。
 * @param chans 每条一个数组，逐顶点 [x, y, 谷底高程 m, 谷底半宽 m]，自上游向下游；x / y 是快照的格坐标
 * @param cellM 快照一格的边长（米）
 * @param slope 谷坡（米/米）：河两侧陡过它的坡在刻谷时被削到它，山陡的图要给大一些
 */
export function packRiv(chans: Float32Array[], cellM: number, slope = SNAP_VALLEY_SLOPE): SnapRiv {
  const tot = chans.reduce((a, c) => a + c.length, 0), b = new Uint8Array(tot * 4), dv = new DataView(b.buffer);
  let o = 0;
  for (const c of chans) for (let i = 0; i < c.length; i++, o += 4) dv.setFloat32(o, c[i], true);
  return { n: chans.map(c => c.length >> 2), d: bytesToB64(b), cellM, slope };
}
/** 解出各条河道的顶点；带非数或离谱值的那一条整条不要 */
export function unpackRiv(v: SnapRiv): Float32Array[] {
  const b = b64ToBytes(v.d), dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out: Float32Array[] = [];
  let o = 0;
  for (const k of v.n) {
    const a = new Float32Array(k * 4);
    let ok = true;
    for (let i = 0; i < a.length; i++, o += 4) { a[i] = dv.getFloat32(o, true); if (!(a[i] > -1e6 && a[i] < 1e6)) ok = false; }
    if (ok) out.push(a);
  }
  return out;
}

/**
 * 岸格的下限：八邻有水的陆格不低于它挨着的那片水的岸格里最低的一格（别的格是 −Infinity；没有水＝null）。
 * 刻谷过了这条线，湖的最低岸格就被刻低，湖面跟着往下掉。
 * @param m 陆格的高程（米）  @param wat 1＝水格
 */
export function rimFloor(m: Float32Array, wat: Uint8Array, cols: number, rows: number): Float32Array | null {
  const n = cols * rows, lab = new Int32Array(n).fill(-1), st: number[] = [];
  let nb = 0;
  for (let s0 = 0; s0 < n; s0++) {
    if (!wat[s0] || lab[s0] >= 0) continue;
    lab[s0] = nb; st.push(s0);
    while (st.length) {
      const i = st.pop()!, r = (i / cols) | 0, c = i - r * cols;
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? (c > 0 ? i - 1 : -1) : k === 1 ? (c < cols - 1 ? i + 1 : -1) : k === 2 ? (r > 0 ? i - cols : -1) : (r < rows - 1 ? i + cols : -1);
        if (j >= 0 && wat[j] && lab[j] < 0) { lab[j] = nb; st.push(j); }
      }
    }
    nb++;
  }
  if (!nb) return null;
  const lo = new Float32Array(nb).fill(Infinity), out = new Float32Array(n).fill(-Infinity);
  const around = (i: number, fn: (b: number) => void): void => {
    const r = (i / cols) | 0, c = i - r * cols;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const y = r + dr, x = c + dc;
      if ((dr || dc) && y >= 0 && x >= 0 && y < rows && x < cols && lab[y * cols + x] >= 0) fn(lab[y * cols + x]);
    }
  };
  for (let i = 0; i < n; i++) if (!wat[i]) around(i, b => { if (m[i] < lo[b]) lo[b] = m[i]; });
  for (let i = 0; i < n; i++) if (!wat[i]) around(i, b => { if (lo[b] > out[i]) out[i] = lo[b]; });
  return out;
}

/** 第 k 段（顶点 k−1 到 k）分几步走 */
const segSteps = (V: Float32Array, k: number): number => { const dx = V[k * 4] - V[k * 4 - 4], dy = V[k * 4 + 1] - V[k * 4 - 3]; return Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) * 2)); };
/** 河道压过的格（自上游向下游，相邻两格不重复）与每格所在线段的终点顶点号；图幅外的不算 */
export function chanCells(V: Float32Array, cols: number, rows: number): { i: number[]; k: number[] } {
  const ci: number[] = [], ck: number[] = [];
  const put = (x: number, y: number, k: number): void => {
    const c = Math.floor(x), r = Math.floor(y);
    if (c < 0 || r < 0 || c >= cols || r >= rows) return;
    const i = r * cols + c;
    if (ci.length && ci[ci.length - 1] === i) return;
    ci.push(i); ck.push(k);
  };
  put(V[0], V[1], 0);
  for (let k = 1; k < V.length >> 2; k++) {
    const ax = V[k * 4 - 4], ay = V[k * 4 - 3], dx = V[k * 4] - ax, dy = V[k * 4 + 1] - ay, m = segSteps(V, k);
    for (let t = 1; t <= m; t++) put(ax + dx * t / m, ay + dy * t / m, k);
  }
  return { i: ci, k: ck };
}

const discMemo = new Map<number, { dx: Int16Array; dy: Int16Array; d: Float32Array }>();
/** 半径 R 格的圆盘里各格的偏移与距离（格），由近到远 */
function disc(R: number): { dx: Int16Array; dy: Int16Array; d: Float32Array } {
  let t = discMemo.get(R);
  if (t) return t;
  const a: [number, number, number][] = [];
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const q = dx * dx + dy * dy; if (q <= R * R) a.push([q, dy, dx]); }
  a.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
  t = { dx: Int16Array.from(a, v => v[2]), dy: Int16Array.from(a, v => v[1]), d: Float32Array.from(a, v => Math.sqrt(v[0])) };
  discMemo.set(R, t);
  return t;
}

/** 刻谷的圆盘半径（格）：够得着 SNAP_VALLEY_REACH_M 米 */
const discR = (cellM: number): number => Math.max(1, Math.min(SNAP_DISC_MAX, Math.ceil(SNAP_VALLEY_REACH_M / cellM)));

/**
 * 沿一条河道刻谷，原地改 m。河道压过的格取谷底高程；离河道不到谷底半宽的格是谷底，取最近那个河道格的谷底高程（只降不升）；
 * 再往外按谷坡回到原地面（只降不升）。几条河道要按同一个次序逐条调，chan 与 near 在它们之间共用。
 * @param V 顶点 [x, y, 谷底高程 m, 谷底半宽 m]，x / y 是这张网格的格坐标；河道压过的格取所在线段终点顶点的谷底高程
 * @param skip 1＝不动的格（水格、快照范围外）
 * @param rim 岸格的下限（rimFloor）：谷底与谷坡都不低于它
 * @param chan 谷底格的高程写进它（Infinity＝不是谷底）；调完之后这些格的 m 就是它
 * @param near 各格到最近河道格的距离（格；初值 Infinity）
 * @param zmax 陆格的最高高程：谷坡升过它就不必再往外找
 * @param quota 还许碰多少次格，几条河道共用一份
 * @param ord 给了就记下每个谷底格归哪个顶点（base + 这条河道里的顶点号）
 * @returns false＝quota 用完了，中途停下：m、chan、near、ord 刻到一半，调用方必须整份作废
 */
export function carveChannel(m: Float32Array, cols: number, rows: number, cellM: number, slope: number, V: Float32Array, skip: Uint8Array,
  rim: Float32Array | null, chan: Float32Array, near: Float32Array, zmax: number, quota: { left: number }, ord: Int32Array | null = null, base = 0): boolean {
  if (V.length < 8) return true;
  const cs = chanCells(V, cols, rows), D = disc(discR(cellM)), nd = D.d.length;
  /* 一个河道格周围的格：fn(格号, 距离)，由近到远，到 lim 格为止 */
  const around = (i: number, lim: number, fn: (j: number, d: number) => void): void => {
    const r0 = (i / cols) | 0, c0 = i - r0 * cols;
    let o = 0;
    for (; o < nd && D.d[o] <= lim; o++) {
      const x = c0 + D.dx[o], y = r0 + D.dy[o];
      if (x >= 0 && y >= 0 && x < cols && y < rows && !skip[y * cols + x]) fn(y * cols + x, D.d[o]);
    }
    quota.left -= o;
  };
  const zOf = (q: number): number => { const z = V[cs.k[q] * 4 + 2], i = cs.i[q]; return rim && z < rim[i] ? rim[i] : z; };
  for (let q = 0; q < cs.i.length; q++) if (!skip[cs.i[q]]) {   // 谷底格归最近的河道格（一样近取低的）
    if (quota.left < 0) return false;
    const z = zOf(q);
    around(cs.i[q], V[cs.k[q] * 4 + 3] / cellM, (j, d) => {
      const t = rim && z < rim[j] ? rim[j] : z;
      if (d < near[j] || (d === near[j] && t < chan[j])) { near[j] = d; chan[j] = t; if (ord) ord[j] = base + cs.k[q]; }
    });
  }
  for (let q = 0; q < cs.i.length; q++) if (!skip[cs.i[q]]) {   // 谷坡：只落在不是谷底的格上
    if (quota.left < 0) return false;
    const z = zOf(q), hw = V[cs.k[q] * 4 + 3];
    around(cs.i[q], (hw + (zmax - z) / slope) / cellM, (j, d) => {
      if (near[j] < Infinity) return;
      let t = z + slope * (d * cellM - hw);
      if (rim && t < rim[j]) t = rim[j];
      if (t < m[j]) m[j] = t;
    });
  }
  for (let q = 0; q < cs.i.length; q++) if (!skip[cs.i[q]]) {   // 谷底只降不升；河道格本身就是谷底线
    if (quota.left < 0) return false;
    around(cs.i[q], V[cs.k[q] * 4 + 3] / cellM, (j, d) => { if (d === 0 || chan[j] < m[j]) m[j] = chan[j]; else chan[j] = m[j]; });
  }
  return quota.left >= 0;
}

/** 解出基底高程样点（米）：坏样点（非数、离谱的值）按 0；第四版先留成 NaN，水样点的 NaN＝没有床面 */
export function snapHeights(s: TerrainSnap): Float32Array {
  const b = b64ToBytes(s.h), dv = new DataView(b.buffer, b.byteOffset, b.byteLength), R = s.q ? unpackH(b, s.hcols * s.hrows, s.hcols, s.q) : new Float32Array(s.hcols * s.hrows);
  if (!s.q) for (let i = 0; i < R.length; i++) R[i] = dv.getFloat32(i * 4, true);
  for (let i = 0; i < R.length; i++) if (!(R[i] > -1e5 && R[i] < 1e5)) R[i] = s.v === 4 ? NaN : 0;
  return R;
}
/** 展开出来的陆格高不过它（米）。R＝存着的样点（heights）。双三次两个方向的权绝对值之和各至多 1.25，过冲不出样点高差半幅的 1.25² 倍；
    挨着水的格另抬到水面之上 SHORE_CLAMP_CELLS × SHORE_CLAMP_M；末尾一米容下单精度的舍入 */
function landTop(s: TerrainSnap, R: Float32Array): number {
  let lo = Infinity, hi = -Infinity;
  if (s.v === 4) lo = hi = 0;   // 第四版没有数据的样点与海都按 0
  for (const z of R) { if (z < lo) lo = z; if (z > hi) hi = z; }
  return Math.max((lo + hi) / 2 + 1.25 * 1.25 * (hi - lo) / 2, hi + SHORE_CLAMP_CELLS * SHORE_CLAMP_M) + 1;
}
/** 快照的河道换到一张网格的格坐标（顶点同 carveChannel 的 V）。顶点隔得老远、格边或谷坡写得极小的坏档刻起来要几分钟到几十分钟，
    工作量过了上限、或算不出个数来，就整份不要，返回 null。估的每一样都不小于 carveChannel 实际碰的：小了就等于没拦 */
function gridRiv(s: TerrainSnap, g: { bb: BBox; step: number; cols: number; rows: number }, R0: Float32Array): Float32Array[] | null {
  const k = s.step / g.step, ox = (s.bb.lonMin - g.bb.lonMin) / g.step, oy = (s.bb.latMin - g.bb.latMin) / g.step, cellM = s.riv!.cellM / k;
  if (!posOk(cellM)) return null;
  const R = discR(cellM), V = unpackRiv(s.riv!);
  let steps = 0, work = 0;
  const ztop = landTop(s, R0), area = (reachM: number): number => { const r = Math.max(0, Math.min(R, reachM / cellM)) + 0.75; return 3.2 * r * r; };   // 圆内格心不多于 π(r + √½)²
  for (const t of V) {
    for (let j = 0; j < t.length; j += 4) { t[j] = ox + t[j] * k; t[j + 1] = oy + t[j + 1] * k; }
    for (let j = 1; j < t.length >> 2; j++) steps += segSteps(t, j);
    if (!(steps <= SNAP_RIV_MAX_STEPS)) return null;
    for (const q of chanCells(t, g.cols, g.rows).k) { const hw = t[q * 4 + 3]; work += 2 * area(hw) + area(hw + (ztop - t[q * 4 + 2]) / s.riv!.slope); }   // 谷底两趟、谷坡一趟
    if (!(work <= SNAP_RIV_MAX_WORK)) return null;
  }
  return V;
}
/** 快照里的河道在这张网格上刻不刻得动（没有河道＝刻得动）；刻不动的展开时按没有河道处理 */
export const snapRivOk = (s: TerrainSnap, g: { bb: BBox; step: number; cols: number; rows: number }): boolean => !s.riv || gridRiv(s, g, snapHeights(s)) !== null;

const cr = (p0: number, p1: number, p2: number, p3: number, t: number): number =>
  0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);

const memo = new WeakMap<TerrainSnap, { key: string; f: SnapField }>();
/* 两样底都是要到哪格算哪格：out 逐格补齐、got 记着哪些补过，of 是一格的算法 */
interface Lazy { out: Float32Array; got: Uint8Array; of: (r: number, c: number) => number }
const baseLazy = new WeakMap<SnapField, Lazy>(), fillLazy = new WeakMap<SnapField, Lazy>();
/** need＝要哪些格（1＝要；不给＝全要）；没要过的格是 NaN。每次都是同一个数组，只读 */
function lazyFill(z: Lazy | undefined, cols: number, need: Uint8Array | undefined): Float32Array | null {
  if (!z) return null;
  const { out, got, of } = z;
  for (let i = 0; i < out.length; i++) if (!got[i] && (!need || need[i])) { got[i] = 1; const r = (i / cols) | 0; out[i] = of(r, i - r * cols); }
  return out;
}
/**
 * 当地基准面（米，逐格；第二版起的快照给，第一版返回 null）：用地貌笔换掉地貌的陆格以它为底（第三版原是水的格另见 snapFillBase）。
 * 取的是周围约 3 km 之内高程的低分位——谷里是谷底附近，高原上是高原面，不被旁边一道深谷拉下去。
 * @param need 要哪些格（1＝要；不给＝全要）；没要过的格是 NaN
 */
export const snapBase = (f: SnapField, need?: Uint8Array): Float32Array | null => lazyFill(baseLazy.get(f), f.cols, need);
/** 水格的水面（米）：取不到样点的海按 0，湖按 NaN（读端照第二版处理） */
function waterLevels(lvl: Float32Array, isW: Uint8Array, sea: Uint8Array): Float32Array {
  const out = new Float32Array(lvl.length).fill(NaN);
  for (let i = 0; i < lvl.length; i++) if (isW[i]) out[i] = lvl[i] === lvl[i] ? lvl[i] : sea[i] ? 0 : NaN;
  return out;
}
/**
 * 第三版：原是水、被地貌笔换成陆地的格的底（米，逐格；别的格 NaN；不是第三版＝null）。need 同 snapBase。
 * 取「那片水的水面 + SHORE_CLAMP_M」与「周围约 3 km 陆上样点的低分位」里高的那个：前者让新岸不比原来最低的岸低、湖面不跟着降，
 * 后者让新地跟旁边原有的岸一般高——只贴着水面的低地会被侵蚀刻到判据线（水面下 WATER_EPS）以下。
 */
export const snapFillBase = (f: SnapField, need?: Uint8Array): Float32Array | null => lazyFill(fillLazy.get(f), f.cols, need);
/**
 * 第四版：水样点存的是床面，换成水面那一份给展开用（kind：0 陆、1 海、2 湖，逐样点）。海 0；湖按四邻连通成片，
 * 取挨着这一片（八邻）的陆样点的最低值，一个陆样点都挨不着就取这一片最浅的床面。连通与挨着的判法同屏上的水体与岸格（core/elev）。
 * R 里水样点的 NaN＝没有床面数据（陆样点的 NaN 调用方已换成 0）。
 */
function waterTop(R: Float32Array, hc: number, hr: number, kind: Uint8Array): Float32Array {
  const H = R.slice(), seen = new Uint8Array(R.length), q: number[] = [];
  for (let i = 0; i < R.length; i++) if (kind[i] === 1) H[i] = 0;
  for (let i0 = 0; i0 < R.length; i0++) {
    if (kind[i0] !== 2 || seen[i0]) continue;
    let lo = Infinity, top = -Infinity;
    q.length = 0; q.push(i0); seen[i0] = 1;
    for (let k = 0; k < q.length; k++) {
      const i = q[k], r = (i / hc) | 0, c = i - r * hc;
      if (R[i] > top) top = R[i];
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const nr = r + dr, nc = c + dc, j = nr * hc + nc;
        if ((!dr && !dc) || nr < 0 || nc < 0 || nr >= hr || nc >= hc) continue;
        if (kind[j] === 0) { if (R[j] < lo) lo = R[j]; }
        else if (kind[j] === 2 && !seen[j] && (!dr || !dc)) { seen[j] = 1; q.push(j); }
      }
    }
    const lv = lo < Infinity ? lo : top > -Infinity ? top : 0;   // 床面也全是 NaN（没有数据）就按 0
    for (const i of q) H[i] = lv;
  }
  return H;
}
/* 样点栅格上隔 SNAP_BASE_STRIDE 取一个，各取窗口里的低分位。用到哪个算哪个：整张算在百万样点的图上要两三秒，换掉地貌的往往只有一小片 */
function baseLattice(H: Float32Array, hc: number, hr: number, skip: Uint8Array | null = null): { at: (y: number, x: number) => number; lc: number; lr: number } {
  const S = SNAP_BASE_STRIDE, Rw = SNAP_BASE_R, lc = Math.ceil(hc / S), lr = Math.ceil(hr / S), L = new Float32Array(lc * lr), done = new Uint8Array(lc * lr), buf = new Float32Array((2 * Rw + 1) * (2 * Rw + 1));
  const at = (y: number, x: number): number => {
    if (done[y * lc + x]) return L[y * lc + x];
    const cx = Math.min(hc - 1, x * S), cy = Math.min(hr - 1, y * S);
    let k = 0;
    for (let v = Math.max(0, cy - Rw); v <= Math.min(hr - 1, cy + Rw); v++) for (let u = Math.max(0, cx - Rw); u <= Math.min(hc - 1, cx + Rw); u++) if (!skip || !skip[v * hc + u]) buf[k++] = H[v * hc + u];
    done[y * lc + x] = 1;
    return L[y * lc + x] = k ? buf.subarray(0, k).sort()[Math.floor((k - 1) * SNAP_BASE_PCT)] : NaN;   // skip 掉了整个窗口＝NaN
  };
  return { at, lc, lr };
}
/**
 * 把快照展开到一张地形网格上。坏档与空缺都返回 null（调用方按没有快照处理）。
 * 高程按样点双三次取（出界沿用边缘样点）；离水 SHORE_CLAMP_CELLS 格之内的陆格钳到那片水面之上（第四版只钳一格）——
 * 样点比格粗，不钳的话岸边会有陆格低于水面，湖面跟着岸往下掉。有河道的再沿河道刻谷（carveChannel）。
 */
export function snapField(s: TerrainSnap | undefined | null, g: { bb: BBox; step: number; cols: number; rows: number }): SnapField | null {
  if (!s) return null;
  const key = `${g.bb.lonMin},${g.bb.latMin},${g.step},${g.cols}x${g.rows}`, hit = memo.get(s);
  if (hit && hit.key === key) return hit.f;
  if (!snapOk(s)) return null;
  const names = s.names.map(canonComposite), wat = names.map(t => terrainProps(t).lf === "water");
  const cls = new Uint16Array(s.cols * s.rows);
  for (let i = 0, k = 0; i < s.runs.length; i += 2) { cls.fill(s.runs[i], k, k + s.runs[i + 1]); k += s.runs[i + 1]; }
  const R = snapHeights(s), { cols, rows } = g, n = cols * rows, has = new Uint8Array(n), m = new Float32Array(n), sea = new Uint8Array(n), isW = new Uint8Array(n), lvl = new Float32Array(n).fill(NaN), cells: string[][] = [];
  /* 样点所在的类别格（出界＝−1）。格数除不尽时最后一排样点的中心伸到图幅外：紧凑存的（导入与命令行造的）那一排存的是贴边那格自己的数，
     随那一格是水是陆——当成陆，海底就插进旁边的陆格；逐位存的（从母图切出来的）那一排写的是地面，照旧当陆 */
  const sampleId = (c: number, r: number): number => {
    if (c < 0 || r < 0 || c >= s.hcols || r >= s.hrows) return -1;
    let x = Math.floor((c + 0.5) * s.hstep / s.step), y = Math.floor((r + 0.5) * s.hstep / s.step);
    if (s.q) { x = Math.min(s.cols - 1, x); y = Math.min(s.rows - 1, y); }
    return x < s.cols && y < s.rows ? cls[y * s.cols + x] : -1;
  };
  /* 样点所在的类别格是不是水：水域上的样点存的是水面，给岸边的陆格当钳制的参照 */
  const sampleWater = (c: number, r: number): boolean => { const id = sampleId(c, r); return id >= 0 && wat[id]; };
  const v4 = s.v === 4, v3 = s.v === 3 || v4, v2 = s.v === 2 || v3;
  let H: Float32Array = R;
  if (v4) {   // 第四版存的是床面：展开照第三版走水面那一份，床面另给水格
    const kind = new Uint8Array(R.length);
    for (let r = 0; r < s.hrows; r++) for (let c = 0; c < s.hcols; c++) {
      const id = sampleId(c, r), i = r * s.hcols + c;
      if (id >= 0 && wat[id]) kind[i] = id === s.sea ? 1 : 2; else if (!(R[i] === R[i])) R[i] = 0;
    }
    H = waterTop(R, s.hcols, s.hrows, kind);
  }
  const clampAt = (A: Float32Array, c: number, r: number): number => A[Math.max(0, Math.min(s.hrows - 1, r)) * s.hcols + Math.max(0, Math.min(s.hcols - 1, c))];
  const hAt = (c: number, r: number): number => clampAt(H, c, r), bed = v4 ? new Float32Array(n).fill(NaN) : null;
  for (let r = 0; r < rows; r++) {
    const row: string[] = new Array(cols), lat = g.bb.latMin + (r + 0.5) * g.step, y = Math.floor((lat - s.bb.latMin) / s.step);
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c, lon = g.bb.lonMin + (c + 0.5) * g.step, x = Math.floor((lon - s.bb.lonMin) / s.step);
      if (x < 0 || y < 0 || x >= s.cols || y >= s.rows) { row[c] = "plain"; continue; }
      const id = cls[y * s.cols + x];
      row[c] = names[id]; has[i] = 1;
      const fx = (lon - s.bb.lonMin) / s.hstep - 0.5, fy = (lat - s.bb.latMin) / s.hstep - 0.5, hx = Math.floor(fx), hy = Math.floor(fy);
      if (wat[id]) {
        isW[i] = 1; if (id === s.sea) sea[i] = 1;
        const nx = Math.round(fx), ny = Math.round(fy);   // 最近的水域样点（自己那一个不是就看一圈）
        for (let d = 0; d <= 1 && !(lvl[i] === lvl[i]); d++) for (let dy = -d; dy <= d && !(lvl[i] === lvl[i]); dy++) for (let dx = -d; dx <= d; dx++)
          if (sampleWater(nx + dx, ny + dy)) { lvl[i] = hAt(nx + dx, ny + dy); if (bed) bed[i] = clampAt(R, nx + dx, ny + dy); break; }
        continue;
      }
      const tx = fx - hx, ty = fy - hy, at = (rr: number): number => cr(hAt(hx - 1, rr), hAt(hx, rr), hAt(hx + 1, rr), hAt(hx + 2, rr), tx);
      m[i] = cr(at(hy - 1), at(hy), at(hy + 1), at(hy + 2), ty);
    }
    cells.push(row);
  }
  let front: number[] = [];
  for (let i = 0; i < n; i++) if (isW[i] && lvl[i] === lvl[i]) front.push(i);
  const clampN = v4 ? 1 : SHORE_CLAMP_CELLS, clampM = v4 ? 0 : SHORE_CLAMP_M;
  for (let d = 1; d <= clampN && front.length; d++) {
    const next: number[] = [];
    for (const i of front) {
      const r = (i / cols) | 0, c = i - r * cols;
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? (c > 0 ? i - 1 : -1) : k === 1 ? (c < cols - 1 ? i + 1 : -1) : k === 2 ? (r > 0 ? i - cols : -1) : (r < rows - 1 ? i + cols : -1);
        if (j < 0 || isW[j] || !has[j] || lvl[j] === lvl[j]) continue;
        lvl[j] = lvl[i]; next.push(j);
        const lo = lvl[j] + clampM * d; if (m[j] < lo) m[j] = lo;
      }
    }
    front = next;
  }
  let chan: Float32Array | null = null, ord: Int32Array | null = null, vz: Float32Array | null = null, vn: Int32Array | null = null, vj: Int32Array | null = null;
  const V = s.riv ? gridRiv(s, g, R) : null;
  if (V && V.length) {
    const cellM = s.riv!.cellM / (s.step / g.step), skip = new Uint8Array(n);
    let zmax = -Infinity, any = false;
    for (let i = 0; i < n; i++) { if (isW[i] || !has[i]) skip[i] = 1; else if (m[i] > zmax) zmax = m[i]; }
    const rim = rimFloor(m, isW, cols, rows);
    const near = new Float32Array(n).fill(Infinity), m0 = m.slice(), quota = { left: SNAP_RIV_MAX_WORK };
    chan = new Float32Array(n).fill(Infinity);
    if (v2) { ord = new Int32Array(n).fill(-1); vn = Int32Array.from(V, v => v.length / 4); vj = new Int32Array(V.length).fill(-1); vz = new Float32Array(vn.reduce((a, b) => a + b, 0)); }
    let base = 0;
    for (let q = 0; q < V.length; q++) {
      const t = V[q];
      if (vz) for (let j = 0; j < t.length; j += 4) vz[base + j / 4] = t[j + 2];
      if (ord) {   // 末端落在先刻的河道的谷底上＝汇入它
        const ex = Math.floor(t[t.length - 4]), ey = Math.floor(t[t.length - 3]);
        if (ex >= 0 && ey >= 0 && ex < cols && ey < rows) vj![q] = ord[ey * cols + ex];
      }
      if (!carveChannel(m, cols, rows, cellM, s.riv!.slope, t, skip, rim, chan, near, zmax, quota, ord, base)) break;
      base += t.length / 4;
    }
    if (quota.left < 0) m.set(m0);   // 刻到一半停下的整份作废，同没有河道
    else for (let i = 0; i < n && !any; i++) if (chan[i] < Infinity) any = true;
    if (!any) chan = ord = vz = vn = vj = null;
  }
  const f: SnapField = v4 ? { cols, rows, cells, has, m, sea, chan, v2, ord, vz, vn, vj, v3, wl: waterLevels(lvl, isW, sea), v4, bed }
    : v3 ? { cols, rows, cells, has, m, sea, chan, v2, ord, vz, vn, vj, v3, wl: waterLevels(lvl, isW, sea) }
    : v2 ? { cols, rows, cells, has, m, sea, chan, v2, ord, vz, vn, vj } : { cols, rows, cells, has, m, sea, chan };
  /** 地形格 (r, c) 落在一张隔点栅格的哪四个点之间 */
  const spot = (r: number, c: number, lc: number, lr: number): [number, number, number, number, number, number] => {
    const S = SNAP_BASE_STRIDE, fy = Math.max(0, Math.min(lr - 1, (((g.bb.latMin + (r + 0.5) * g.step) - s.bb.latMin) / s.hstep - 0.5) / S)), y0 = Math.min(lr - 1, Math.floor(fy));
    const fx = Math.max(0, Math.min(lc - 1, (((g.bb.lonMin + (c + 0.5) * g.step) - s.bb.lonMin) / s.hstep - 0.5) / S)), x0 = Math.min(lc - 1, Math.floor(fx));
    return [y0, Math.min(lr - 1, y0 + 1), fy - y0, x0, Math.min(lc - 1, x0 + 1), fx - x0];
  };
  const lazy = (of: Lazy["of"]): Lazy => ({ out: new Float32Array(n).fill(NaN), got: new Uint8Array(n), of });
  if (v2) {
    const { at, lc, lr } = baseLattice(H, s.hcols, s.hrows);
    baseLazy.set(f, lazy((r, c) => {
      const [y0, y1, ty, x0, x1, tx] = spot(r, c, lc, lr), a = at(y0, x0), b = at(y0, x1), d = at(y1, x0), e = at(y1, x1);
      return (a + (b - a) * tx) * (1 - ty) + (d + (e - d) * tx) * ty;
    }));
  }
  if (v3) {
    let wet: ReturnType<typeof baseLattice> | null = null;   // 只数陆上的样点；换掉过水格才建
    const wl = f.wl!;
    fillLazy.set(f, lazy((r, c) => {
      const w0 = wl[r * cols + c];
      if (!(w0 === w0)) return NaN;
      if (!wet) {
        const wHs = new Uint8Array(s.hcols * s.hrows);
        for (let y = 0; y < s.hrows; y++) for (let x = 0; x < s.hcols; x++) wHs[y * s.hcols + x] = sampleWater(x, y) ? 1 : 0;
        wet = baseLattice(H, s.hcols, s.hrows, wHs);
      }
      const [y0, y1, ty, x0, x1, tx] = spot(r, c, wet.lc, wet.lr);
      let sw = 0, sv = 0;   // 四角里有 NaN（窗口全是水）的不计，余下的按权重平均
      for (const [v, wt] of [[wet.at(y0, x0), (1 - tx) * (1 - ty)], [wet.at(y0, x1), tx * (1 - ty)], [wet.at(y1, x0), (1 - tx) * ty], [wet.at(y1, x1), tx * ty]] as const)
        if (v === v && wt > 0) { sw += wt; sv += wt * v; }
      return Math.max(w0 + SHORE_CLAMP_M, sw > 0 ? sv / sw : -Infinity);
    }));
  }
  memo.set(s, { key, f });
  return f;
}
