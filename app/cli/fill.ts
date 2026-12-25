/* 多边形 → 格子：疆域写成行程编码，地形写成大小不等的方块（整片同一种地形逐格写一条太大） */
import { rasterizePolys, GEO_CAPS } from "../src/core/geojson.ts";
import { gridGeom } from "../src/core/grid.ts";
import { mapLon } from "../src/core/geo.ts";
import { eachPaintCenter } from "../src/core/territory.ts";
import type { PaintRuns, TerrainOverride, World } from "../src/core/types.ts";
import { Oops } from "./scene.ts";

/** 「经,纬 经,纬 …」或 JSON 数组；经度照真实的写 @throws {Oops} 不到三个点 */
export function parsePoly(w: World, s: string): [number, number][] {
  let pts: number[][];
  if (/^\s*\[/.test(s)) { try { pts = JSON.parse(s); } catch { throw new Oops("多边形不是合法的 JSON 数组：写成 [[经,纬],[经,纬],…]"); } }
  else pts = s.trim().split(/[\s;；]+/).map(q => q.split(/[,，]/).map(Number));
  if (!Array.isArray(pts) || pts.length < 3 || pts.some(q => !Array.isArray(q) || q.length < 2 || !isFinite(q[0]) || !isFinite(q[1]))) throw new Oops("多边形至少三个点，写成「经,纬 经,纬 经,纬」");
  return pts.map(q => [mapLon(w.meta, q[0]), q[1]]);
}
/** 以一条线为界分两侧：返回「这一点和 like 在不在同一侧」。线两头照走势延长到图外，再绕一大圈闭合，按奇偶判 */
export function sameSide(line: [number, number][], like: [number, number]): (lon: number, lat: number) => boolean {
  const FAR = 1e4, n = line.length, k = Math.max(1, Math.round(n / 10));
  const out = (from: [number, number], end: [number, number]): number => Math.atan2(end[1] - from[1], end[0] - from[0]);
  const a = out(line[k], line[0]), b = out(line[n - 1 - k], line[n - 1]), ring = line.slice(), turn = ((a - b) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  for (let i = 0; i <= 16; i++) { const q = b + turn * i / 16; ring.push([line[0][0] + FAR * Math.cos(q), line[0][1] + FAR * Math.sin(q)]); }
  const rows = new Map<number, number[]>();
  const inside = (lon: number, lat: number): boolean => {
    let xs = rows.get(lat);
    if (!xs) { xs = []; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const p = ring[i], q = ring[j]; if (p[1] > lat !== q[1] > lat) xs.push(p[0] + (lat - p[1]) / (q[1] - p[1]) * (q[0] - p[0])); } rows.set(lat, xs); }
    return xs.reduce((m, x) => m + (x > lon ? 1 : 0), 0) % 2 === 1;
  };
  const want = inside(like[0], like[1]);
  return (lon, lat) => inside(lon, lat) === want;
}
/** 多边形罩住的格（按地形网格）；drop 说不要的格去掉 @throws {Oops} 一格都没罩住 */
export function polyRuns(w: World, polys: [number, number][][], drop: (lon: number, lat: number) => boolean): PaintRuns {
  const g = gridGeom(w.meta), r = rasterizePolys(polys.map(p => [p]), g.bb, g.step, GEO_CAPS);
  const d: number[] = [];
  let n = 0;
  if (r) eachPaintCenter({ runs: r }, g.bb, (lon, lat) => {   // 逐格回调按行、列递增，边收边接成行程
    if (drop(lon, lat)) return;
    const j = Math.round((lat - g.bb.latMin) / g.step - 0.5), i = Math.round((lon - g.bb.lonMin) / g.step - 0.5), k = d.length - 3;
    n++;
    if (k >= 0 && d[k] === j && d[k + 1] + d[k + 2] === i) d[k + 2]++; else d.push(j, i, 1);
  });
  if (!n) throw new Oops("这个多边形一格都没有罩住：看看经纬有没有写反、是不是在图幅外");
  return { pd: g.step, d };
}
/** 方块的边长少写这么多（度）：边恰压在格线上时，七位小数的零头会让它多盖一行 */
const SHY = 1e-6;
/** 格子 → 方块：从大到小贴着 2 的幂对齐 */
export function runsToStamps(w: World, r: PaintRuns, t: string): TerrainOverride[] {
  const g = gridGeom(w.meta), on = new Uint8Array(g.cols * g.rows), out: TerrainOverride[] = [], q = (v: number, n: number): number => +v.toFixed(n);
  for (let k = 0; k < r.d.length; k += 3) if (r.d[k] < g.rows) on.fill(1, r.d[k] * g.cols + r.d[k + 1], r.d[k] * g.cols + Math.min(g.cols, r.d[k + 1] + r.d[k + 2]));
  const full = (y: number, x: number, n: number): boolean => {
    if (y + n > g.rows || x + n > g.cols) return false;
    for (let a = y; a < y + n; a++) for (let b = x; b < x + n; b++) if (!on[a * g.cols + b]) return false;
    return true;
  };
  const walk = (y: number, x: number, n: number): void => {
    if (y >= g.rows || x >= g.cols) return;
    if (full(y, x, n)) { out.push({ lon: q(g.bb.lonMin + (x + n / 2) * g.step, 7), lat: q(g.bb.latMin + (y + n / 2) * g.step, 7), t, step: q(n * g.step - (n > 1 ? SHY : 0), 7) }); return; }
    if (n === 1) return;
    const h = n / 2;
    walk(y, x, h); walk(y, x + h, h); walk(y + h, x, h); walk(y + h, x + h, h);
  };
  for (let y = 0; y < g.rows; y += 32) for (let x = 0; x < g.cols; x += 32) walk(y, x, 32);
  return out;
}
