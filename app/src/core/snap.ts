/* 母图快照（World.terrainSnap）：从战略图生成的战术图带着的地形底稿——类别栅格（行程编码）与基底高程样点（Float32 米）。
   这里管存档形态与网格分辨率的展开；写端在 core/tactical，读端在 core/grid（底稿地类）与 core/elev（高程）。 */
import { canonComposite, terrainProps } from "./constants.ts";
import type { BBox, TerrainSnap } from "./types.ts";

/** 栅格边长上限（格）：与地形网格的 2048 轴封顶同值，再大的是坏档 */
export const SNAP_MAX_DIM = 2048;
/** 类别表上限：复合地类远少于它，超了是坏档 */
const SNAP_MAX_NAMES = 256;
/** 挨着水的陆格钳到水面之上的范围（格）与每远一格抬高的量（米） */
const SHORE_CLAMP_CELLS = 3, SHORE_CLAMP_M = 2;

/**
 * 快照在一张地形网格上的展开。数组都是共享只读的，按 (快照对象, 网格几何) 记忆。
 * - cells：底稿地类（网格落在快照范围之外的格是 "plain"）
 * - has：这一格在快照范围内（1）
 * - m：陆格的基底高程（米）；水格与范围外的格不用
 * - sea：这一格是海（1）——战术图切到一半的湖靠它不被当成海
 */
export interface SnapField { cols: number; rows: number; cells: string[][]; has: Uint8Array; m: Float32Array; sea: Uint8Array }

const b64ToBytes = (s: string): Uint8Array => { const bin = atob(s), o = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; };
const bytesToB64 = (a: Uint8Array): string => { let s = ""; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
const dimOk = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= SNAP_MAX_DIM;
const posOk = (v: unknown): v is number => typeof v === "number" && isFinite(v) && v > 0;

/** 存档里的快照能不能用：形状、尺寸上限、行程总长与样点字节数都对得上才算。坏的一律当没有 */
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
  return typeof t.h === "string" && t.h.length === 4 * Math.ceil(t.hcols * t.hrows * 4 / 3);
}

/**
 * 打包成存档形态。
 * @param cls 类别栅格（行主序 rows×cols，行自南起），值是 names 的下标
 * @param sea names 里代表海的那个水类的下标（−1＝图上没有海）；别的水类都是湖
 * @param hm 基底高程样点（米，行主序 hrows×hcols，样点在格心）；水域上的样点存那片水的水面
 */
export function packSnap(bb: BBox, step: number, cols: number, rows: number, names: string[], sea: number, cls: Uint16Array, hstep: number, hcols: number, hrows: number, hm: Float32Array): TerrainSnap {
  const runs: number[] = [];
  for (let i = 0; i < cls.length;) { let j = i + 1; while (j < cls.length && cls[j] === cls[i]) j++; runs.push(cls[i], j - i); i = j; }
  const b = new Uint8Array(hcols * hrows * 4), dv = new DataView(b.buffer);   // 不取整：平地上一米一级的台阶会被等高线描出来
  for (let i = 0; i < hcols * hrows; i++) dv.setFloat32(i * 4, hm[i], true);
  return { bb: { ...bb }, step, cols, rows, names: names.slice(), sea, runs, hstep, hcols, hrows, h: bytesToB64(b) };
}

const cr = (p0: number, p1: number, p2: number, p3: number, t: number): number =>
  0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);

const memo = new WeakMap<TerrainSnap, { key: string; f: SnapField }>();
/**
 * 把快照展开到一张地形网格上。坏档与空缺都返回 null（调用方按没有快照处理）。
 * 高程按样点双三次取（出界沿用边缘样点）；离水 SHORE_CLAMP_CELLS 格之内的陆格钳到那片水面之上——
 * 样点比格粗，不钳的话岸边会有陆格低于水面，湖面跟着岸往下掉。
 */
export function snapField(s: TerrainSnap | undefined | null, g: { bb: BBox; step: number; cols: number; rows: number }): SnapField | null {
  if (!s) return null;
  const key = `${g.bb.lonMin},${g.bb.latMin},${g.step},${g.cols}x${g.rows}`, hit = memo.get(s);
  if (hit && hit.key === key) return hit.f;
  if (!snapOk(s)) return null;
  const names = s.names.map(canonComposite), wat = names.map(t => terrainProps(t).lf === "water");
  const cls = new Uint16Array(s.cols * s.rows);
  for (let i = 0, k = 0; i < s.runs.length; i += 2) { cls.fill(s.runs[i], k, k + s.runs[i + 1]); k += s.runs[i + 1]; }
  const hb = b64ToBytes(s.h), hv = new DataView(hb.buffer, hb.byteOffset, hb.byteLength), H = new Float32Array(s.hcols * s.hrows);
  for (let i = 0; i < H.length; i++) { const v = hv.getFloat32(i * 4, true); H[i] = v === v && v > -1e5 && v < 1e5 ? v : 0; }   // 坏样点（非数、离谱的值）按 0
  const { cols, rows } = g, n = cols * rows, has = new Uint8Array(n), m = new Float32Array(n), sea = new Uint8Array(n), isW = new Uint8Array(n), lvl = new Float32Array(n).fill(NaN), cells: string[][] = [];
  const hAt = (c: number, r: number): number => H[Math.max(0, Math.min(s.hrows - 1, r)) * s.hcols + Math.max(0, Math.min(s.hcols - 1, c))];
  /* 样点所在的类别格是不是水：水域上的样点存的是水面，给岸边的陆格当钳制的参照 */
  const sampleWater = (c: number, r: number): boolean => {
    if (c < 0 || r < 0 || c >= s.hcols || r >= s.hrows) return false;
    const x = Math.floor((c + 0.5) * s.hstep / s.step), y = Math.floor((r + 0.5) * s.hstep / s.step);
    return x < s.cols && y < s.rows && wat[cls[y * s.cols + x]];
  };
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
          if (sampleWater(nx + dx, ny + dy)) { lvl[i] = hAt(nx + dx, ny + dy); break; }
        continue;
      }
      const tx = fx - hx, ty = fy - hy, at = (rr: number): number => cr(hAt(hx - 1, rr), hAt(hx, rr), hAt(hx + 1, rr), hAt(hx + 2, rr), tx);
      m[i] = cr(at(hy - 1), at(hy), at(hy + 1), at(hy + 2), ty);
    }
    cells.push(row);
  }
  let front: number[] = [];
  for (let i = 0; i < n; i++) if (isW[i] && lvl[i] === lvl[i]) front.push(i);
  for (let d = 1; d <= SHORE_CLAMP_CELLS && front.length; d++) {
    const next: number[] = [];
    for (const i of front) {
      const r = (i / cols) | 0, c = i - r * cols;
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? (c > 0 ? i - 1 : -1) : k === 1 ? (c < cols - 1 ? i + 1 : -1) : k === 2 ? (r > 0 ? i - cols : -1) : (r < rows - 1 ? i + cols : -1);
        if (j < 0 || isW[j] || !has[j] || lvl[j] === lvl[j]) continue;
        lvl[j] = lvl[i]; next.push(j);
        const lo = lvl[j] + SHORE_CLAMP_M * d; if (m[j] < lo) m[j] = lo;
      }
    }
    front = next;
  }
  const f: SnapField = { cols, rows, cells, has, m, sea };
  memo.set(s, { key, f });
  return f;
}
