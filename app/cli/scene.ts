/* 命令行读一张图：清洗、历法、时间轴范围，以及某一刻的地形网格与高程。只用 core 的纯函数，与网页同一份算式 */
import { readFileSync } from "node:fs";
import { calOf, fmtWhen, parseWhenForm, ymdOverflow, type CalendarSpec } from "../src/core/calendar.ts";
import { buildSurface, elevSmooth, elevUnitM, upliftCells, type Surface } from "../src/core/elev.ts";
import { gen2Meso, gen2Uplift, isGen2, riverParams } from "../src/core/gen2.ts";
import { buildGridCells, gridGeom, roadCellSet, turnLon, type Grid } from "../src/core/grid.ts";
import { mapLon } from "../src/core/geo.ts";
import { snapField } from "../src/core/snap.ts";
import { yearRangeOf, type YearRange } from "../src/core/time.ts";
import { genRiverEdgesOf, normalizeWorld } from "../src/core/world.ts";
import type { World, WorldNode } from "../src/core/types.ts";

/** 用法或输入不对：主程序打印这句话、以 2 退出，不打堆栈 */
export class Oops extends Error {}

/** @throws {Oops} 读不到、不是 JSON */
export function readJson(file: string): unknown {
  let s: string;
  try { s = readFileSync(file, "utf8"); } catch (e) { throw new Oops(`读不到 ${file}：${(e as Error).message}`); }
  try { return JSON.parse(s.replace(/^\ufeff/, "")); } catch (e) { throw new Oops(`${file} 不是合法的 JSON：${(e as Error).message}`); }
}

export interface MapFile { w: World; cal: CalendarSpec; tac: boolean; range: YearRange }
/** 清洗后的世界（会原地改 raw，要留原件的先拷一份） */
export function openWorld(raw: unknown): MapFile {
  const w = normalizeWorld(raw), cal = calOf(w.meta.calendar), tac = w.meta.mapKind === "tactical";
  return { w, cal, tac, range: yearRangeOf(w, NaN) };
}

/** 时刻的写法：战略图「1100」「1100-3」，战术图「383-12-9」「383-12-9 14:30」；@ 开头＝直接给存档里的数。
    @throws {Oops} 读不懂，或落在历法里不存在的日子 */
export function parseWhen(m: Pick<MapFile, "cal" | "tac">, s: string): number {
  const str = s.trim().replace(/[Tt](?=\d)/, " ").replace(/ (\d{1,2}):(\d{2}):\d{2}$/, " $1:$2");
  const v = str.startsWith("@") ? Number(str.slice(1)) : parseWhenForm(m.cal, m.tac, str);
  if (v == null || !isFinite(v)) throw new Oops(`时刻「${s}」读不懂。${m.tac ? "战术图写「年-月-日」或「年-月-日 时:分」" : "战略图写「年」或「年-月」"}，公元前写「前216」；@ 开头＝直接给存档里的数`);
  const over = m.tac && !str.startsWith("@") ? ymdOverflow(m.cal, str) : null;
  if (over) throw new Oops(`这套历法里没有「${s}」这一天（顺延过去是 ${over}）`);
  return v;
}
export const sayWhen = (m: Pick<MapFile, "cal" | "tac">, t: number): string => fmtWhen(m.cal, m.tac, t);

/** 时间轴范围之外的时刻网页会悄悄收回去，所以在这里就拦下 @throws {Oops} */
export function whenIn(m: MapFile, s: string | undefined): number {
  if (s == null) return m.range.year;
  const t = parseWhen(m, s);
  if (t < m.range.min || t > m.range.max) throw new Oops(`${sayWhen(m, t)} 不在这张图的时间轴上（${sayWhen(m, m.range.min)} 到 ${sayWhen(m, m.range.max)}）。要放宽就改 meta.span`);
  return t;
}

export interface Scene extends MapFile { T: number; g: Grid; s: Surface; U: number; roads: Set<string> }
let solved: { key: string; r: ReturnType<typeof gen2Meso> } | null = null;
/** 某一刻的地形。自动生成的战略图要先解一遍中尺度地形（几秒到一分钟），解出来的河一并换进 w；
    fast＝不解，海岸与湖相同、山地的地类略有出入 */
export function sceneAt(m: MapFile, T: number, fast = false): Scene {
  const { w } = m, geom = gridGeom(w.meta);
  let meso;
  if (!fast && isGen2(w.meta)) {
    const key = JSON.stringify([w.meta.genSeed, geom.cols, geom.rows]);
    if (solved?.key !== key) { console.error("自动生成的地形要现算，等一会儿……"); solved = { key, r: gen2Meso(w.meta, geom) }; }
    const g0 = buildGridCells(w.meta, w.terrainOverrides, T), up = upliftCells(w.meta, w.upliftOverrides, g0, T);
    const r = up ? gen2Uplift(solved.r.st, up, riverParams(w.meta)) : solved.r;
    meso = { base: r.base, env: r.env, cls: r.cls, basin: r.basin, water: r.water };
    w.edges = w.edges.filter(e => !(e.gen && e.type === "river")).concat(genRiverEdgesOf(w.meta, r.rivers, w.genRiverOff));
  }
  const g = buildGridCells(w.meta, w.terrainOverrides, T, meso, snapField(w.terrainSnap, geom));
  return { ...m, T, g, s: buildSurface(w.meta, w.heightOverrides, g, T), U: elevUnitM(w.meta), roads: roadCellSet(w.nodes, w.edges, T, g) };
}

/** 一点落在哪一格 [行, 列]；图幅外＝null。恰好压在东、北图边上的算最后一格 */
export const cellOf = (g: Grid, lon: number, lat: number): [number, number] | null => {
  const x = (turnLon(g, lon) - g.bb.lonMin) / g.step, y = (lat - g.bb.latMin) / g.step, on = (v: number, n: number): number => Math.abs(v - n) < 1e-6 ? n - 1 : Math.floor(v);
  const c = on(x, g.cols), r = on(y, g.rows);
  return c >= 0 && r >= 0 && c < g.cols && r < g.rows ? [r, c] : null;
};
export const isWater = (t: string): boolean => t === "water" || t.startsWith("water/");
export const heightM = (s: Scene, lon: number, lat: number): number => elevSmooth(s.s.field, s.g, lon, lat) * s.U;

export interface Spot { lon: number; lat: number; node: WorldNode | null; name: string }
/** 一个地方：地点的名字或 id，或「经,纬」（经纬照真实的写，压过经度的图在这里换算） @throws {Oops} */
export function spotOf(w: World, s: string): Spot {
  const xy = s.match(/^\s*(-?[\d.]+)\s*[,，]\s*(-?[\d.]+)\s*$/);
  if (xy) return { lon: mapLon(w.meta, +xy[1]), lat: +xy[2], node: null, name: s.trim() };
  const by = w.nodes.filter(n => n.id === s), hit = by.length ? by : w.nodes.filter(n => n.名称 === s);
  if (hit.length > 1) throw new Oops(`有 ${hit.length} 个地点都叫「${s}」，改用 id：${hit.map(n => n.id).join("、")}`);
  if (!hit.length) {
    const like = w.nodes.filter(n => n.名称 && (n.名称.includes(s) || s.includes(n.名称))).slice(0, 5).map(n => n.名称);
    throw new Oops(`图上没有叫「${s}」的地点${like.length ? `，像的有：${like.join("、")}` : ""}。坐标写成「经,纬」`);
  }
  return { lon: hit[0].lon, lat: hit[0].lat, node: hit[0], name: hit[0].名称 || hit[0].id };
}
