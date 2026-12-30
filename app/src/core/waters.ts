/* 水体：哪些格连成一片水，这一片是海还是湖，水面多高。
   海还是湖只在 seaOf 一处定，别处要分就读水面——海恰为 0；连片只在 labelBodies 一处数。 */
import { NO_WATER, terrainProps } from "./constants.ts";
import { kmPerDeg, lonCos } from "./geo.ts";
import type { FieldGeom } from "./elev.ts";
import type { Grid } from "./grid.ts";
import type { Meta, WaterMark } from "./types.ts";

/** 掩码里四邻连通的格分成片：lab＝片号（按头一格的格号从 0 数，掩码外 −1），edge＝各片碰不碰四条边 */
export function labelBodies(mask: Uint8Array, cols: number, rows: number): { lab: Int32Array; edge: Uint8Array } {
  const lab = new Int32Array(mask.length).fill(-1), edge: number[] = [], st: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || lab[s] >= 0) continue;
    const b = edge.length;
    let e = 0;
    lab[s] = b; st.push(s);
    while (st.length) {
      const i = st.pop()!, r = (i / cols) | 0, c = i - r * cols;
      if (r === 0 || c === 0 || r === rows - 1 || c === cols - 1) e = 1;
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? (c > 0 ? i - 1 : -1) : k === 1 ? (c < cols - 1 ? i + 1 : -1) : k === 2 ? i - cols : r < rows - 1 ? i + cols : -1;
        if (j >= 0 && mask[j] && lab[j] < 0) { lab[j] = b; st.push(j); }
      }
    }
    edge.push(e);
  }
  return { lab, edge: Uint8Array.from(edge) };
}

const maskMemo = new WeakMap<Grid, Uint8Array>();
let waterLast: { cols: number; rows: number; w: Uint8Array } | null = null;
/** 每格水域掩码（1＝地貌 water）：基底、起伏钳制、侵蚀输入与水面标高共用一份，别各自再扫一遍 terrainProps。
    内容与上一份相同的新 Grid 拿到的就是上一份那个数组：地貌笔每个 move 换一个 Grid，没动到水的，按掩码记的量都不重算 */
export function waterMask(grid: Grid): Uint8Array {
  let w = maskMemo.get(grid);
  if (w) return w;
  const { cols, rows, cells } = grid;
  w = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const row = cells[r], o = r * cols;
    let last = "", v = 0;   // 一行里连着的同一个串只查一次表
    for (let c = 0; c < cols; c++) { const s = row[c]; if (s !== last) { last = s; v = terrainProps(s).lf === "water" ? 1 : 0; } w[o + c] = v; }
  }
  const p = waterLast;
  let same = !!p && p.cols === cols && p.rows === rows;
  for (let i = 0; same && i < w.length; i++) if (w[i] !== p!.w[i]) same = false;
  if (same) w = p!.w; else waterLast = { cols, rows, w };
  maskMemo.set(grid, w);
  return w;
}

/** 水域掩码定下来的那些量（按掩码数组记忆，数组都只读）：lab / edge 见 labelBodies，rim＝岸格（八邻里有水的陆格，格号升序），
    dist＝水格到最近陆格的距离（core/elev 按格距的三个代价记），core 见 bodyCores */
export interface WaterTopo { cols: number; rows: number; lab: Int32Array; edge: Uint8Array; rim: Int32Array; dist: { cx: number; cy: number; cd: number; d: Float32Array } | null; core: BodyCores | null }
const topoMemo = new WeakMap<Uint8Array, WaterTopo>();
export function waterTopo(water: Uint8Array, cols: number, rows: number): WaterTopo {
  const hit = topoMemo.get(water);
  if (hit && hit.cols === cols && hit.rows === rows) return hit;
  const { lab, edge } = labelBodies(water, cols, rows), rim: number[] = [];
  if (edge.length) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (water[r * cols + c]) continue;
    let near = false;
    for (let dr = -1; dr <= 1 && !near; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nc >= 0 && nr < rows && nc < cols && water[nr * cols + nc]) { near = true; break; }
    }
    if (near) rim.push(r * cols + c);
  }
  const tp: WaterTopo = { cols, rows, lab, edge, rim: Int32Array.from(rim), dist: null, core: null };
  topoMemo.set(water, tp);
  return tp;
}
/** 每片水最靠里的那格（离岸、离图廓都最远，四邻步数；同远取格号小的）与格数：水面数字、水名、切图时的记录都落在那格 */
export interface BodyCores { at: Int32Array; n: Int32Array }
export function bodyCores(tp: WaterTopo): BodyCores {
  if (tp.core) return tp.core;
  const { cols, rows, lab } = tp, N = lab.length, nb = tp.edge.length, at = new Int32Array(nb).fill(-1), n = new Int32Array(nb);
  if (!nb) return tp.core = { at, n };
  const d = new Int32Array(N).fill(-1), q = new Int32Array(N);
  let head = 0, tail = 0;
  for (let i = 0; i < N; i++) {
    if (lab[i] < 0) continue;
    const c = i % cols, r = (i - c) / cols;
    if (c === 0 || r === 0 || c === cols - 1 || r === rows - 1 || lab[i - 1] < 0 || lab[i + 1] < 0 || lab[i - cols] < 0 || lab[i + cols] < 0) { d[i] = 0; q[tail++] = i; }
  }
  while (head < tail) {   // 贴边的水格起手就是 0，再往里走的格四邻都在图里
    const i = q[head++];
    for (let k = 0; k < 4; k++) {
      const j = k === 0 ? i - 1 : k === 1 ? i + 1 : k === 2 ? i - cols : i + cols;
      if (lab[j] >= 0 && d[j] < 0) { d[j] = d[i] + 1; q[tail++] = j; }
    }
  }
  for (let i = 0; i < N; i++) { const b = lab[i]; if (b >= 0) { n[b]++; if (at[b] < 0 || d[i] > d[at[b]]) at[b] = i; } }
  return tp.core = { at, n };
}

/** 各片水：lab＝每格的片号（陆格 −1），sea＝算海（水面钉 0），by＝谁定的（0 按图廓推的、1 地形数据、2 图上指定的），surf＝不看高程涂改时的水面 */
export interface WaterBodies { lab: Int32Array; sea: Uint8Array; by: Uint8Array; surf: Float32Array }

const cellCenter = (g: Pick<FieldGeom, "bb" | "step" | "cols">, i: number): { lon: number; lat: number } => ({ lon: g.bb.lonMin + (i % g.cols + 0.5) * g.step, lat: g.bb.latMin + (Math.floor(i / g.cols) + 0.5) * g.step });
/** 图上一点落在哪一片水（片号；陆上与图幅外＝−1） */
export function bodyAt(lab: Int32Array, g: Pick<FieldGeom, "bb" | "step" | "cols" | "rows">, lon: number, lat: number): number {
  const c = Math.floor((lon - g.bb.lonMin) / g.step), r = Math.floor((lat - g.bb.latMin) / g.step);
  return c >= 0 && r >= 0 && c < g.cols && r < g.rows ? lab[r * g.cols + c] : -1;
}
/**
 * 每片水是海还是湖，按这个次序：图上指定的（meta.waters，一片里两样都有＝海）→ 地形数据里的海格 → 碰着图廓的当海。
 * 末一条是猜的，图幅外是陆地、或图带着底稿（海湖都记在底稿里）时不猜。改这个次序＝已有的图水面跟着变。
 * @param data 地形数据里的海格（生成器或底稿的），没有＝null
 */
export function seaOf(m: Meta, grid: Grid, tp: WaterTopo, data: Uint8Array | null): { sea: Uint8Array; by: Uint8Array } {
  const { lab, edge } = tp, sea = new Uint8Array(edge.length), by = new Uint8Array(edge.length);
  if (m.outside !== "land" && !grid.snap) sea.set(edge);
  if (data && edge.length) for (let i = 0; i < lab.length; i++) if (data[i] && lab[i] >= 0) sea[lab[i]] = by[lab[i]] = 1;
  for (const q of m.waters || []) {
    const b = q.kind ? bodyAt(lab, grid, q.lon, q.lat) : -1;
    if (b >= 0) { sea[b] = q.kind === "sea" || (by[b] === 2 && sea[b]) ? 1 : 0; by[b] = 2; }
  }
  return { sea, by };
}
/**
 * 水面（逐格）：海 0；湖＝岸线上最低的那格——水从最低处溢走，站不到比它更高的位置；整幅皆水、没有岸的按海。
 * 陆格也记一份（挨着的水面取最小、不挨水＝0）：渲染端按格最近取，湖面不晕开一格则湖岸线被粗格边切成方块；取最小＝夹在高低两湖之间的陆地不被高的那个淹掉。
 * @param t 每格的地面  @param sea 各片算不算海（seaOf）  @param dry 画的盆地：那里不挨水的干地可以低于海面（NO_WATER）
 */
export function waterSurfaceOf(t: Float32Array, tp: WaterTopo, sea: Uint8Array, dry: Uint8Array | null): { ws: Float32Array; sea: Uint8Array; surf: Float32Array } {
  const { cols, rows, lab, rim } = tp, n = cols * rows, nb = sea.length;
  const out = sea.slice(), lo = new Float64Array(nb).fill(Infinity), surf = new Float64Array(nb);
  for (let k = 0; k < rim.length; k++) {   // 只有岸格挨得着水
    const j = rim[k], c = j % cols, v = t[j];
    for (const i of [c > 0 ? j - 1 : -1, c < cols - 1 ? j + 1 : -1, j - cols, j + cols < n ? j + cols : -1]) if (i >= 0 && lab[i] >= 0 && v < lo[lab[i]]) lo[lab[i]] = v;
  }
  for (let b = 0; b < nb; b++) if (out[b] || !isFinite(lo[b])) out[b] = 1; else surf[b] = lo[b];
  const ws = new Float32Array(n);
  if (dry) for (let i = 0; i < n; i++) if (dry[i] && lab[i] < 0) ws[i] = NO_WATER;
  if (nb) for (let i = 0; i < n; i++) if (lab[i] >= 0) ws[i] = surf[lab[i]];
  for (let k = 0; k < rim.length; k++) {
    const i = rim[k], r = (i / cols) | 0, c = i - r * cols;
    let v = Infinity;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nc >= 0 && nr < rows && nc < cols && lab[nr * cols + nc] >= 0) v = Math.min(v, surf[lab[nr * cols + nc]]);
    }
    ws[i] = v;
  }
  return { ws, sea: out, surf: Float32Array.from(surf) };
}

/** 屏上此刻的水：网格、各片水、每格水面。外壳每次换粗格面时一起换（app/state.watersSig） */
export interface Waters { grid: Grid; bodies: WaterBodies; wsurf: Float32Array }
/** 图廓上推成海的水格数（没指定过、数据里也没记）：设置里据此提示被图廓切开的湖 */
export function guessedSeaCells(w: Waters): number {
  const { cols, rows } = w.grid, { lab, sea, by } = w.bodies;
  let n = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c += r === 0 || r === rows - 1 || cols === 1 ? 1 : cols - 1) { const b = lab[r * cols + c]; if (b >= 0 && sea[b] && !by[b]) n++; }
  return n;
}
/** 落在第 b 片水里的那几条记录（下标） */
export function marksIn(marks: readonly WaterMark[] | undefined, lab: Int32Array, g: Pick<FieldGeom, "bb" | "step" | "cols" | "rows">, b: number): number[] {
  return (marks || []).flatMap((q, k) => bodyAt(lab, g, q.lon, q.lat) === b ? [k] : []);
}
/** 第 b 片水的名字（几条记录都有名字＝头一条的），没有＝空串 */
export function waterName(m: Meta, lab: Int32Array, g: Pick<FieldGeom, "bb" | "step" | "cols" | "rows">, b: number): string {
  for (const k of marksIn(m.waters, lab, g, b)) { const t = m.waters![k].名称; if (t) return t; }
  return "";
}
/** 有名字的那几片水：名字写在哪（最靠里的那格）、占多少格 */
export function namedWaters(m: Meta, w: Waters): { b: number; name: string; lon: number; lat: number; n: number }[] {
  const { grid: g, bodies: { lab } } = w, core = bodyCores(waterTopo(waterMask(g), g.cols, g.rows)), seen = new Set([-1]);
  return (m.waters || []).flatMap(q => {
    const b = q.名称 ? bodyAt(lab, g, q.lon, q.lat) : -1;
    return seen.has(b) ? [] : (seen.add(b), [{ b, name: q.名称!, ...cellCenter(g, core.at[b]), n: core.n[b] }]);
  });
}
/** 图上一点所在的那片水：b＝片号，lon / lat＝最靠里的那格（同一片里点哪儿都一样），level＝水面（抽象单位），marks＝记着它的 meta.waters 下标 */
export interface WaterHit { b: number; lon: number; lat: number; sea: boolean; by: number; level: number; name: string; marks: number[] }
export function waterAt(m: Meta, w: Waters, lon: number, lat: number): WaterHit | null {
  const { grid: g, bodies: { lab, sea, by } } = w, b = bodyAt(lab, g, lon, lat);
  if (b < 0) return null;
  const i = bodyCores(waterTopo(waterMask(g), g.cols, g.rows)).at[b];
  return { b, ...cellCenter(g, i), sea: !!sea[b], by: by[b], level: w.wsurf[i], name: waterName(m, lab, g, b), marks: marksIn(m.waters, lab, g, b) };
}
/** 第 b 片水的面积（平方公里） */
export function waterKm2(m: Meta, w: Waters, b: number): number {
  const { grid: g, bodies: { lab } } = w, kmy = g.step * kmPerDeg(m);
  let km2 = 0;
  for (let r = 0; r < g.rows; r++) { let n = 0; for (let c = 0; c < g.cols; c++) if (lab[r * g.cols + c] === b) n++; km2 += n * kmy * kmy * lonCos(m, g.bb.latMin + (r + 0.5) * g.step); }
  return km2;
}
