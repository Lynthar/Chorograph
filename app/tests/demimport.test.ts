/* 导入高程栅格（core/demimport）：合成的栅格块直接喂累加器，建图、展开成快照、看屏上的场 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coverAcc, coverAdd, coverGroup, demAcc, demAdd, demAutoKind, demBlankWorld, demFinish, demGrid, demLandform, demTacSide, lakeMask, type DemGrid, type LevelGeo } from "../src/core/demimport.ts";
import { TAC_DIA_KM } from "../src/core/tactical.ts";
import { GEO_CAPS } from "../src/core/geojson.ts";
import { buildGridCells, gridGeom } from "../src/core/grid.ts";
import { buildSurface, elevUnitM } from "../src/core/elev.ts";
import { snapField } from "../src/core/snap.ts";
import { terrainProps } from "../src/core/constants.ts";
import { validateWorld } from "../src/core/validate.ts";
import type { BBox, World } from "../src/core/types.ts";

/** 栅格与图幅同范围、每格 PX×PX 个像素；z(lon, lat) 给高程 */
const PX = 4;
function raster(d: DemGrid, ext: BBox, z: (lon: number, lat: number) => number, pxDeg = d.sstep / PX): { lg: LevelGeo; vals: Float64Array } {
  const W = Math.round((ext.lonMax - ext.lonMin) / pxDeg), H = Math.round((ext.latMax - ext.latMin) / pxDeg), vals = new Float64Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) vals[y * W + x] = z(ext.lonMin + (x + 0.5) * pxDeg, ext.latMax - (y + 0.5) * pxDeg);
  return { lg: { lon0: ext.lonMin, lat0: ext.latMax, dx: pxDeg, dy: pxDeg, W, H }, vals };
}
/** 建完的图展开到网格上：屏上的场（米）、水面（米）与地类 */
function screen(w: World): { at(lon: number, lat: number): { e: number; ws: number; t: string } } {
  const m = w.meta, g = gridGeom(m), grid = buildGridCells(m, [], 0, undefined, snapField(w.terrainSnap, g)), sf = buildSurface(m, [], grid, 0), U = elevUnitM(m);
  return { at(lon, lat) {
    const c = Math.floor((lon - g.bb.lonMin) / g.step), r = Math.floor((lat - g.bb.latMin) / g.step), i = r * g.cols + c;
    return { e: sf.field[i] * U, ws: sf.wsurf[i] * U, t: grid.cells[r][c] };
  } };
}
const square = (lon: number, lat: number, h: number): [number, number][][][] => [[[[lon - h, lat - h], [lon + h, lat - h], [lon + h, lat + h], [lon - h, lat + h], [lon - h, lat - h]]]];

/* 战略图 2°×2°：西边 0.4° 是海（−300 m；屏上的水格不浅于 WATER_CEIL，战略图上合 −120 m，所以取深的）；中间一片低于海面的内陆洼地（−30 m，不连图幅边）；东北一片 400 m 的台地上有个湖 */
const EXT: BBox = { lonMin: 10, lonMax: 12, latMin: 40, latMax: 42 };
const zOf = (lake: (lon: number, lat: number) => number) => (lon: number, lat: number): number =>
  lon < 10.4 ? -300 : Math.hypot(lon - 10.9, lat - 40.6) < 0.15 ? -30 : Math.hypot(lon - 11.5, lat - 41.5) < 0.2 ? lake(lon, lat) : lon > 11.2 && lat > 41.2 ? 400 : 120 + (lon - 10.4) * 50;
function build(lake: (lon: number, lat: number) => number, withLake = true): { w: World; st: ReturnType<typeof demFinish> } {
  const w = demBlankWorld(EXT, "strategic", "测试", "2026-11-29"), d = demGrid(w, 0.001), { lg, vals } = raster(d, EXT, zOf(lake));
  const a = demAcc(d, withLake ? lakeMask(d, square(11.5, 41.5, 0.12), GEO_CAPS)!.mask : null);
  demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
  return { w, st: demFinish(w, a, null) };
}

describe("core/demimport：导入高程栅格", () => {
  it("图种按范围：较长边在战术图边长上限以内建战术图、边长取较短边；建出来的图地形初稿是快照、侵蚀关闭、没有起伏", () => {
    assert.strictEqual(demAutoKind({ lonMin: 8, lonMax: 9, latMin: 47, latMax: 48 }), "tactical");
    assert.strictEqual(demAutoKind(EXT), "tactical", "两度见方（约 170 × 220 km）在上限以内");
    assert.strictEqual(demAutoKind({ lonMin: 0, lonMax: 12, latMin: 40, latMax: 50 }), "strategic", "较长边过了上限");
    const t = demBlankWorld({ lonMin: 8, lonMax: 9, latMin: 47, latMax: 48 }, "tactical", "t", "2026-11-29").meta;
    assert.ok(t.mapKind === "tactical" && t.terrain === "snapshot" && t.erode === "none" && t.relief === undefined);
    const side = (t.bbox!.latMax - t.bbox!.latMin) * t.kmPerDeg!;
    assert.ok(Math.abs(side - 111.195 * Math.cos(47.5 * Math.PI / 180)) < 1, `边长 ${side.toFixed(1)} km，该是东西那条较短边`);
    const s = demBlankWorld(EXT, "strategic", "s", "2026-11-29").meta;
    assert.ok(s.worldModel === "sphere" && s.terrain === "snapshot" && s.erode === "none" && s.bbox!.lonMin === 10 && s.bbox!.latMax === 42);
  });
  it("战术图的边长：较短边不到下限时图幅放大到下限并报出来；够长就是较短边本身；与建出来的图同一个数", () => {
    const tiny: BBox = { lonMin: 8, lonMax: 8.1, latMin: 47, latMax: 47.2 }, a = demTacSide(tiny);   // 约 7.6 × 22 km
    assert.ok(a.grown && a.side === TAC_DIA_KM[0] && Math.abs(a.short - 7.6) < 0.2, JSON.stringify(a));
    const m = demBlankWorld(tiny, "tactical", "t", "2026-12-23").meta;
    assert.ok(Math.abs((m.bbox!.latMax - m.bbox!.latMin) * m.kmPerDeg! - a.side) < 0.05, "图幅范围存四位小数，差在十来米以内");
    const b = demTacSide({ lonMin: 8, lonMax: 9, latMin: 47, latMax: 48 });
    assert.ok(!b.grown && b.side === b.short);
  });
  it("连到图幅边的低处是海、海底落在样点上；不连边的洼地是低于海面的干地；挨海的格只算陆上的样点", () => {
    const { w, st } = build(() => 380), v = validateWorld(w), s = screen(w);
    assert.ok(v.ok, JSON.stringify(v.fatal));
    assert.ok(st.sea > 0 && st.noBedSea === 0);
    const sea = s.at(10.1, 41), dip = s.at(10.9, 40.6), land = s.at(10.8, 41.5);
    assert.ok(terrainProps(sea.t).lf === "water" && sea.ws === 0 && Math.abs(sea.e + 300) < 0.5, JSON.stringify(sea));
    assert.ok(terrainProps(dip.t).lf !== "water" && Math.abs(dip.e + 30) < 0.5, JSON.stringify(dip));
    assert.ok(Math.abs(land.e - (120 + 0.4 * 50)) < 2, JSON.stringify(land));
  });
  it("海面写成 0 的栅格：连到图幅边、成片恰为 0 的是海（没有床面数据），不连边的 0 m 平地仍是陆", () => {
    const z0 = (lon: number, lat: number): number => lon < 10.4 ? 0 : Math.hypot(lon - 11.5, lat - 41.5) < 0.2 ? 0 : 120 + (lon - 10.4) * 50;
    const w = demBlankWorld(EXT, "strategic", "零海", "2026-12-23"), d = demGrid(w, 0.001), { lg, vals } = raster(d, EXT, z0), acc = demAcc(d, null);
    demAdd(acc, vals, lg.W, lg.H, 0, 0, lg, null);
    const st = demFinish(w, acc, null), s = screen(w);
    assert.ok(validateWorld(w).ok);
    assert.ok(st.sea > 0 && st.noBedSea === st.sea, `海 ${st.sea} 格都没有床面数据（实得 ${st.noBedSea}）`);
    const sea = s.at(10.1, 41), flat = s.at(11.5, 41.5), land = s.at(10.8, 41.5);
    assert.ok(terrainProps(sea.t).lf === "water" && sea.ws === 0 && sea.e < 0, JSON.stringify(sea));
    assert.ok(terrainProps(flat.t).lf !== "water" && Math.abs(flat.e) < 0.5, JSON.stringify(flat));
    assert.ok(Math.abs(land.e - (120 + 0.4 * 50)) < 2, JSON.stringify(land));
  });
  it("湖上样点平（栅格量的是水面）：湖面钉在样点上，湖岸不低于它，湖深按类型", () => {
    const { w, st } = build(() => 380), s = screen(w), lk = s.at(11.5, 41.5);
    assert.ok(st.lakesSurface === 1 && st.lakesBed === 0, JSON.stringify(st));
    assert.ok(terrainProps(lk.t).lf === "water" && Math.abs(lk.ws - 380) < 0.5 && lk.e < lk.ws, JSON.stringify(lk));
    assert.ok(s.at(11.5, 41.65).e >= 380 - 0.5, "湖岸低过了湖面");
  });
  it("湖上样点有深浅（栅格带湖底）：床面照存、屏上就是它，湖面由岸定", () => {
    const { st, w } = build((lon, lat) => 200 + 900 * Math.hypot(lon - 11.5, lat - 41.5)), s = screen(w), lk = s.at(11.5, 41.5);
    assert.ok(st.lakesBed === 1 && st.lakesSurface === 0, JSON.stringify(st));
    assert.ok(Math.abs(lk.e - 200) < 40 && lk.ws > 300, JSON.stringify(lk));
  });
  it("不给水体：没有湖，平的那片是陆地", () => {
    const { w, st } = build(() => 380, false), lk = screen(w).at(11.5, 41.5);
    assert.ok(st.lake === 0 && terrainProps(lk.t).lf !== "water" && Math.abs(lk.e - 380) < 0.5, JSON.stringify(lk));
  });
  it("地类按格里最多的组；水、海与无数据不算", () => {
    assert.deepStrictEqual([10, 115, 20, 30, 100, 60, 90, 95, 40, 50, 70, 80, 200, 0, 255].map(coverGroup), [0, 0, 1, 1, 1, 2, 3, 3, 4, 4, 4, -1, -1, -1, -1]);
    const w = demBlankWorld(EXT, "strategic", "c", "2026-11-29"), d = demGrid(w, 0.001), { lg, vals } = raster(d, EXT, () => 50);
    const cv = raster(d, EXT, lon => lon < 11 ? 10 : 60, d.sstep / 8), acc = coverAcc(d);
    coverAdd(acc, d, cv.vals, cv.lg.W, cv.lg.H, 0, 0, cv.lg);
    const a = demAcc(d, null);
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    demFinish(w, a, acc);
    const s = screen(w);
    assert.strictEqual(s.at(10.5, 41).t, "plain/forest");
    assert.strictEqual(s.at(11.5, 41).t, "plain/desert");
  });
  it("栅格只盖住一部分：其余的格从最近的有数据格补；栅格比格粗：几格一个样点，照样每格都有高程", () => {
    const w = demBlankWorld(EXT, "strategic", "p", "2026-11-29"), d = demGrid(w, 0.001), half: BBox = { ...EXT, lonMax: 11 };
    const { lg, vals } = raster(d, half, (lon, lat) => 100 + lat);
    const a = demAcc(d, null);
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    const st = demFinish(w, a, null);
    assert.ok(st.filled > 0 && Math.abs(screen(w).at(11.8, 41).e - 141) < 1.5, `${st.filled} · ${screen(w).at(11.8, 41).e}`);
    const w2 = demBlankWorld(EXT, "strategic", "k", "2026-11-29"), g2 = gridGeom(w2.meta), d2 = demGrid(w2, g2.step * 2.5);
    assert.strictEqual(d2.k, 3);
    const r2 = raster(d2, EXT, (lon, lat) => 100 + 100 * (lon - 10) + lat, g2.step * 2.5), a2 = demAcc(d2, null);
    demAdd(a2, r2.vals, r2.lg.W, r2.lg.H, 0, 0, r2.lg, null);
    assert.strictEqual(demFinish(w2, a2, null).filled, 0);
    const s2 = screen(w2), p = s2.at(11.03, 41.01);
    assert.ok(Math.abs(p.e - (100 + 103 + 41.01)) < 8, JSON.stringify(p));
  });
  it("只靠一条比格还窄的海峡连到大洋的海也是海；不连大洋又深过 −500 m 的盆地当水体，湖面取岸格的低分位", () => {
    const w = demBlankWorld(EXT, "strategic", "s", "2026-11-29"), d = demGrid(w, 0.001), st = d.sstep;
    const z = (lon: number, lat: number): number => lon < 10.4 ? -300
      : Math.hypot(lon - 11, lat - 41.5) < 0.25 || (lon < 10.8 && Math.abs(lat - (41.5 + st / 2)) < st / 4) ? -300
      : Math.hypot(lon - 11.5, lat - 40.5) < 0.2 ? -800 : 150;
    const { lg, vals } = raster(d, EXT, z), a = demAcc(d, null);
    assert.ok(a.wet, "子格的湿票该开着");
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    demFinish(w, a, null);
    const s = screen(w), inner = s.at(11, 41.5), basin = s.at(11.5, 40.5);
    assert.ok(terrainProps(inner.t).lf === "water" && inner.ws === 0, `里面那片海 ${JSON.stringify(inner)}`);
    assert.ok(terrainProps(basin.t).lf === "water" && Math.abs(basin.ws - 150) < 1 && basin.e < basin.ws, `深盆 ${JSON.stringify(basin)}`);
  });
  it("地貌按格内均值与起伏", () => {
    assert.deepStrictEqual([[100, 50], [800, 10], [200, 300], [1600, 0], [1100, 600], [3600, 0], [2600, 1600]].map(([m, r]) => demLandform(m, r)),
      ["plain", "hill", "hill", "mountain", "mountain", "alpine", "alpine"]);
  });
});
