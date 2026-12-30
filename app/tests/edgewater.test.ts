/* 水挨着图边：海与湖要么由数据定、要么由母图定，不因为图框切在哪、朝哪边切而变。
   同一片地形转四个方向各来一遍——只在东边北边错的（最后一排样点伸出图幅），换个朝向就露出来。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { demAcc, demAdd, demBlankWorld, demFinish, demGrid } from "../src/core/demimport.ts";
import { createTacticalWorld } from "../src/core/tactical.ts";
import { buildGridCells, gridGeom } from "../src/core/grid.ts";
import { bedDepth, buildSurface, elevUnitM } from "../src/core/elev.ts";
import { packSnap, snapField } from "../src/core/snap.ts";
import { terrainProps } from "../src/core/constants.ts";
import { blankWorld } from "../src/core/world.ts";
import type { World, WorldNode } from "../src/core/types.ts";

const KPD = 111.32;
type Z = (u: number, v: number) => number;
/** 转 t 个直角：图上一点（0..1）对应地形上哪一点 */
const turn = (t: number, x: number, y: number): [number, number] => (t === 0 ? [x, y] : t === 1 ? [y, 1 - x] : t === 2 ? [1 - x, 1 - y] : [1 - y, x]);
function look(w: World): { cols: number; rows: number; at(x: number, y: number): { wet: boolean; ws: number; e: number; dep: number } } {
  const m = w.meta, g = gridGeom(m), G = buildGridCells(m, w.terrainOverrides, 0, undefined, snapField(w.terrainSnap, g)), s = buildSurface(m, w.heightOverrides, G, 0), U = elevUnitM(m), d = bedDepth(m, undefined, G, 0);
  return { cols: g.cols, rows: g.rows, at(x, y) {
    const c = Math.min(g.cols - 1, Math.floor(x * g.cols)), r = Math.min(g.rows - 1, Math.floor(y * g.rows)), i = r * g.cols + c;
    return { wet: terrainProps(G.cells[r][c]).lf === "water", ws: s.wsurf[i] * U, e: s.field[i] * U, dep: d ? d[i] : NaN };
  } };
}
/** km 见方、像素 pxM 米的栅格导成战术图；返回屏上的样子，坐标是栅格范围里的 0..1（可以伸到外头去） */
function bring(z: Z, km: number, pxM: number, t: number): { at(u: number, v: number): ReturnType<ReturnType<typeof look>["at"]>; cols: number; k: number } {
  const n = Math.round(km * 1000 / pxM), half = km / KPD / 2, px = 2 * half / n, ext = { lonMin: 10 - half, lonMax: 10 + half, latMin: -half, latMax: half };
  const w = demBlankWorld(ext, "tactical", "t", "2026-01-01", 6371, px), d = demGrid(w, px), a = demAcc(d, null), vals = new Float64Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) vals[y * n + x] = z(...turn(t, (x + 0.5) / n, 1 - (y + 0.5) / n));
  demAdd(a, vals, n, n, 0, 0, { lon0: ext.lonMin, lat0: ext.latMax, dx: px, dy: px, W: n, H: n }, null);
  demFinish(w, a, null, "none");
  const L = look(w), b = w.meta.bbox!, back = (4 - t) % 4;
  return { cols: d.cols, k: d.k, at(u, v) { const [x, y] = turn(back, u, v); return L.at((ext.lonMin + x * 2 * half - b.lonMin) / (b.lonMax - b.lonMin), (ext.latMin + y * 2 * half - b.latMin) / (b.latMax - b.latMin)); } };
}

describe("导入的高程：图边是水", () => {
  it("栅格不到战术图下限：四周补出来的部分随最近的格——海岛外圈是海，内陆小图外圈是陆", () => {
    const isle = bring((u, v) => (Math.hypot(u - 0.5, v - 0.5) < 0.25 ? 200 : -400), 12, 100, 0);
    for (const [u, v] of [[0.05, 0.5], [0.95, 0.5], [0.5, 0.05], [-0.2, 0.5], [1.2, 1.2], [0.5, 1.3]]) {
      const p = isle.at(u, v);
      assert.ok(p.wet && p.ws === 0 && Math.abs(p.dep - 400) < 5, `(${u}, ${v}) ${JSON.stringify(p)}`);
    }
    assert.ok(!isle.at(0.5, 0.5).wet);
    const inland = bring(u => 300 + 100 * u, 12, 100, 0);
    for (const [u, v] of [[-0.2, 0.5], [1.2, 0.5], [0.5, -0.2]]) assert.ok(!inland.at(u, v).wet, `(${u}, ${v})`);
  });
  it("海在哪一边都一样：格数除不尽时最后一排的海深在，旁边的陆地不被海底拉低", () => {
    /* 两种余数：最后一排样点里一个像素都没有；有像素、中心却在图幅外 */
    for (const [km, cols] of [[26.1, 261], [26.2, 262]]) for (let t = 0; t < 4; t++) {
      const s = bring(u => (u < 0.12 ? -400 : 100), km, 350, t);
      assert.deepStrictEqual([s.cols, s.k], [cols, 4], "前提：最后一排样点的中心伸出图幅");
      for (const v of [0.02, 0.3, 0.98]) for (const u of [0.001, 0.02]) {
        const p = s.at(u, v);
        assert.ok(p.wet && p.ws === 0 && Math.abs(p.dep - 400) < 5, `${km} km 朝向 ${t}，离边 ${u}：${JSON.stringify(p)}`);
      }
      const edge = bring(u => (u < 0.012 ? -4000 : 100), km, 350, t);   // 海窄到只有最后那一排样点
      for (const u of [0.025, 0.05, 0.12]) assert.ok(Math.abs(edge.at(u, 0.5).e - 100) < 30, `${km} km 朝向 ${t}，离边 ${u}：${edge.at(u, 0.5).e}`);
    }
  });
  it("重投影留下的无数据斜边：挨着高地就随地形补；挨着低岸的是没写数的海", () => {
    for (let t = 0; t < 4; t++) {
      const wedge: Z = (u, v) => (u < 0.1 * v ? NaN : 300), coast: Z = u => (u < 0.2 ? NaN : (u - 0.2) * 1500);
      const a = bring(wedge, 26, 100, t).at(0.01, 0.9), b = bring(coast, 26, 100, t).at(0.05, 0.5);
      assert.ok(!a.wet && Math.abs(a.e - 300) < 1, `朝向 ${t}：${JSON.stringify(a)}`);
      assert.ok(b.wet && b.ws === 0, `朝向 ${t}：${JSON.stringify(b)}`);
    }
  });
  it("高原湖：岸上的数据恰好等于那种地貌的类型高度，湖面照旧在岸上", () => {
    const N = 40, bb = { lonMin: 80, lonMax: 84, latMin: 30, latMax: 34 }, w = blankWorld({ 名称: "高原", worldModel: "sphere", planetRadiusKm: 6371, terrain: "snapshot", bbox: bb }, "");
    Object.assign(w.meta, { gridN: N, erode: "none" }); delete w.meta.relief;
    const g = gridGeom(w.meta), U = elevUnitM(w.meta), cls = new Uint16Array(g.cols * g.rows), hm = new Float32Array(cls.length), at = (c: number, r: number): number => r * g.cols + c;
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) { const lake = c > 15 && c < 25 && r > 15 && r < 25; cls[at(c, r)] = lake ? 1 : c < 20 ? 2 : 3; hm[at(c, r)] = lake ? 1700 : terrainProps("mountain").elev * U; }
    for (const names of [["water", "water", "mountain", "plain"], ["water", "water", "plain", "plain"]]) {
      w.terrainSnap = { ...packSnap(g.bb, g.step, g.cols, g.rows, names, 0, cls, g.step, g.cols, g.rows, hm, 20), v: 4, src: "import" };
      const p = look(w).at(20.5 / g.cols, 20.5 / g.rows);
      assert.ok(p.wet && Math.abs(p.ws - 1800) < 0.1, `${names[2]}：湖面 ${p.ws} m`);
    }
  });
});

describe("从战略图切战术图：图框压在湖上", () => {
  /** 平原上一个湖（岸 320 m），图西一片海 */
  const w = blankWorld({ 名称: "母", worldModel: "flat", kmPerDeg: KPD, terrain: "plain", bbox: { lonMin: 0, lonMax: 6, latMin: 0, latMax: 6 } }, ""), g = gridGeom(w.meta);
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
    const lon = (c + 0.5) * g.step, lat = (r + 0.5) * g.step;
    if (lon < 1 || (Math.abs(lon - 3) < 0.6 && Math.abs(lat - 3) < 0.6)) w.terrainOverrides.push({ lon, lat, t: "water", step: +g.step.toFixed(7) });
  }
  const cut = (lon: number, lat: number) => createTacticalWorld(w, { id: "e", type: "event", 名称: "役", lon, lat, year: 0 } as WorldNode, 60);
  it("切到的全是湖：水面留在母图那个高度，不沉到 0；那片水记成湖", () => {
    const sea = look(w).at(3 / 6, 3 / 6).ws;
    assert.ok(Math.abs(sea - 320) < 1);
    for (const [lon, lat, x, y] of [[2.4, 3, 0.95, 0.5], [3.6, 3, 0.05, 0.5], [3, 2.4, 0.5, 0.95], [3, 3.6, 0.5, 0.05]]) {
      const k = cut(lon, lat), p = look(k).at(x, y);
      assert.ok(k.meta.waters!.length === 1 && k.meta.waters![0].kind === "lake" && p.wet && Math.abs(p.ws - sea) < 1, `${lon},${lat}：${JSON.stringify(p)}`);
    }
  });
  it("切到海、或没切到水：自己推得对，不用记，海面照旧是 0", () => {
    const k = cut(1, 5), p = look(k).at(0.05, 0.5);
    assert.ok(k.meta.waters === undefined && p.wet && p.ws === 0);
    assert.strictEqual(cut(5, 5).meta.waters, undefined);
  });
});
