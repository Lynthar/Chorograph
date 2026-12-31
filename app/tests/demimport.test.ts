/* 导入高程栅格（core/demimport）：合成的栅格块直接喂累加器，建图、展开成快照、看屏上的场 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coverAcc, coverAdd, coverGroup, demAcc, demAdd, demAutoKind, demBlankWorld, demFinish, demExtIssue, demGrid, demTacSide, lakeMask, landformer, lakeMaskOk, type DemGrid, type LevelGeo } from "../src/core/demimport.ts";
import { createTacticalWorld, TAC_DIA_KM, TAC_KM_PER_DEG } from "../src/core/tactical.ts";
import { GEO_CAPS } from "../src/core/geojson.ts";
import { buildGridCells, gridGeom } from "../src/core/grid.ts";
import { bedDepth, buildSurface, elevBilinear, elevUnitM } from "../src/core/elev.ts";
import { distKm, geoLon } from "../src/core/geo.ts";
import { packSnap, snapField, snapHeights, snapOk } from "../src/core/snap.ts";
import { terrainProps } from "../src/core/constants.ts";
import { eachPaintCenter } from "../src/core/territory.ts";
import { validateWorld } from "../src/core/validate.ts";
import { blankWorld } from "../src/core/world.ts";
import type { BBox, World, WorldNode } from "../src/core/types.ts";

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
  const w = demBlankWorld(EXT, "strategic", "测试", "2026-11-29", 6371, 0.001), d = demGrid(w, 0.001), { lg, vals } = raster(d, EXT, zOf(lake));
  const a = demAcc(d, withLake ? lakeMask(d, square(11.5, 41.5, 0.12), GEO_CAPS)!.mask : null);
  demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
  return { w, st: demFinish(w, a, null, "none") };
}

describe("core/demimport：导入高程栅格", () => {
  it("图种按范围：较长边在战术图边长上限以内建战术图、边长取较短边；建出来的图地形初稿是快照、侵蚀关闭、没有起伏", () => {
    assert.strictEqual(demAutoKind({ lonMin: 8, lonMax: 9, latMin: 47, latMax: 48 }, 6371), "tactical");
    assert.strictEqual(demAutoKind(EXT, 6371), "tactical", "两度见方（约 170 × 220 km）在上限以内");
    assert.strictEqual(demAutoKind({ lonMin: 0, lonMax: 12, latMin: 40, latMax: 50 }, 6371), "strategic", "较长边过了上限");
    const t = demBlankWorld({ lonMin: 8, lonMax: 9, latMin: 47, latMax: 48 }, "tactical", "t", "2026-11-29", 6371, 0.001).meta;
    assert.ok(t.mapKind === "tactical" && t.terrain === "snapshot" && t.erode === "none" && t.relief === undefined);
    const side = (t.bbox!.latMax - t.bbox!.latMin) * t.kmPerDeg!;
    assert.ok(Math.abs(side - 111.195 * Math.cos(47.5 * Math.PI / 180)) < 1, `边长 ${side.toFixed(1)} km，该是东西那条较短边`);
    const s = demBlankWorld(EXT, "strategic", "s", "2026-11-29", 6371, 0.001).meta;
    assert.ok(s.worldModel === "sphere" && s.terrain === "snapshot" && s.erode === "none" && s.bbox!.lonMin === 10 && s.bbox!.latMax === 42);
  });
  it("星球半径自己填：球面图记半径，战术图按它折每度里程与边长；图种缺省也按真实大小判", () => {
    const deg: BBox = { lonMin: 8, lonMax: 9, latMin: 47, latMax: 48 }, R = 17188.734;   // 一度恰 300 公里
    const s = demBlankWorld(deg, "strategic", "s", "2026-12-24", R, 0.001).meta;
    const globe: BBox = { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 }, cols = (px: number, e = globe): number => demBlankWorld(e, "strategic", "g", "2026-12-25", 17189, px).meta.gridN!;
    assert.deepStrictEqual([cols(0.05), cols(0.15), cols(1)], [3600, 2400, 1732], "整球图开到 3600 列；栅格粗就只密到像素；再粗也不比别的图疏");
    const plain = (b: BBox): number => blankWorld({ 名称: "g", worldModel: "sphere", planetRadiusKm: 6371, terrain: "snapshot", bbox: { ...b } }, "").meta.gridN!, at = (b: BBox, px: number): number => demBlankWorld(b, "strategic", "g", "2026-12-25", 6371, px).meta.gridN!;
    const area: BBox = { lonMin: 111.6, lonMax: 114.6, latMin: 34.6, latMax: 36.9 }, asia: BBox = { lonMin: 60, lonMax: 150, latMin: 0, latMax: 55 };
    const g = gridGeom(demBlankWorld(area, "strategic", "g", "2026-12-25", 6371, 1e-6).meta);
    assert.ok(plain(area) === 60 && Math.abs(g.cols * g.rows - 6e5) < 3e3, `几百公里的图开到 60 万格（实得 ${g.cols}×${g.rows}）`);
    assert.deepStrictEqual([at(area, 0.01), at(area, 1)], [300, 60], "栅格粗就只密到像素；再粗也不比别的图疏");
    assert.strictEqual(at(asia, 1e-6), plain(asia), "照 6.7 km 一格已经不止 60 万格的图照旧");
    assert.ok(s.planetRadiusKm === R && Math.abs(distKm(s, 8, 47, 8, 48) - 300) < 0.01);
    const t = demBlankWorld(deg, "tactical", "t", "2026-12-24", R, 0.001).meta;
    assert.ok(t.kmPerDeg === 300 && Math.abs((t.bbox!.latMax - t.bbox!.latMin) * 300 - 300 * Math.cos(47.5 * Math.PI / 180)) < 0.1);
    const ten: BBox = { lonMin: 0, lonMax: 5, latMin: 0, latMax: 5 };
    assert.deepStrictEqual([demAutoKind(ten, 6371), demAutoKind(ten, R)], ["tactical", "strategic"]);
    assert.strictEqual(demBlankWorld(deg, "tactical", "t", "2026-12-24", 6371, 0.001).meta.kmPerDeg, TAC_KM_PER_DEG, "地球照旧");
  });
  it("战略图不收跨 180° 经线的栅格（会被切掉一半）；两头各多半个像素的全球栅格照收；战术图不受限", () => {
    const at = (lonMin: number, lonMax: number): BBox => ({ lonMin, lonMax, latMin: -20, latMax: 20 });
    for (const b of [at(170, 200), at(-200, -170), at(0, 360)]) {
      assert.match(demExtIssue(b, "strategic", 6371)!, /180° 经线.*不支持/);
      assert.strictEqual(demExtIssue(b, "tactical", 6371), null);
    }
    for (const b of [at(-180, 180), at(-180.25, 179.75), at(100, 180)]) assert.strictEqual(demExtIssue(b, "strategic", 6371), null);
  });
  it("战术图只到南北纬 85°：建出来的图幅会伸过去的不收，两极一样；够不到的、战略图照收", () => {
    const at = (latMin: number, latMax: number, wide = 90): BBox => ({ lonMin: 0, lonMax: wide, latMin, latMax });
    for (const b of [at(84, 86), at(-86, -84), at(86, 88), at(-90, -88)]) {
      assert.match(demExtIssue(b, "tactical", 6371)!, /只到南北纬 85°/);
      assert.strictEqual(demExtIssue(b, "strategic", 6371), null);
    }
    for (const b of [at(83, 85), at(-85, -83), at(80, 86, 10)]) {   // 末一份南北伸过 85°，但图幅取较短的东西向，够不到
      assert.strictEqual(demExtIssue(b, "tactical", 6371), null);
      const f = demBlankWorld(b, "tactical", "t", "2026-12-30", 6371, 0.01).meta, side = (f.bbox!.latMax - f.bbox!.latMin) * f.kmPerDeg!;
      assert.ok(Math.abs(side - demTacSide(b, 6371).side) < 0.1 && Math.abs((f.bbox!.latMax + f.bbox!.latMin - b.latMin - b.latMax) / 2) < 1e-3, `图幅没有被挪开、截短（边长 ${side}）`);
    }
  });
  it("战术图的边长：较短边不到下限时图幅放大到下限并报出来；够长就是较短边本身；与建出来的图同一个数", () => {
    const tiny: BBox = { lonMin: 8, lonMax: 8.1, latMin: 47, latMax: 47.2 }, a = demTacSide(tiny, 6371);   // 约 7.6 × 22 km
    assert.ok(a.grown && a.side === TAC_DIA_KM[0] && Math.abs(a.short - 7.6) < 0.2, JSON.stringify(a));
    const m = demBlankWorld(tiny, "tactical", "t", "2026-12-23", 6371, 0.001).meta;
    assert.ok(Math.abs((m.bbox!.latMax - m.bbox!.latMin) * m.kmPerDeg! - a.side) < 0.05, "图幅范围存四位小数，差在十来米以内");
    const b = demTacSide({ lonMin: 8, lonMax: 9, latMin: 47, latMax: 48 }, 6371);
    assert.ok(!b.grown && b.side === b.short);
  });
  it("水体在最大的战术图与最密的战略图上都画得出", () => {
    const deg = (km: number): number => km / (6371 * Math.PI / 180), sq = (km: number): BBox => ({ lonMin: 10, lonMax: 10 + deg(km), latMin: 0, latMax: deg(km) });
    for (const [ext, kind] of [[sq(150), "tactical"], [sq(165), "tactical"], [sq(TAC_DIA_KM[1]), "tactical"], [sq(9000), "strategic"], [{ lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 }, "strategic"]] as const) {
      const d = demGrid(demBlankWorld(ext, kind, "图", "2026-01-01", 6371, 0.001), 1e-6);
      assert.ok(d.k === 1 && lakeMaskOk(d), `${d.cols}×${d.rows}`);
    }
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
    const w = demBlankWorld(EXT, "strategic", "零海", "2026-12-23", 6371, 0.001), d = demGrid(w, 0.001), { lg, vals } = raster(d, EXT, z0), acc = demAcc(d, null);
    demAdd(acc, vals, lg.W, lg.H, 0, 0, lg, null);
    const st = demFinish(w, acc, null, "none"), s = screen(w);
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
    const w = demBlankWorld(EXT, "strategic", "c", "2026-11-29", 6371, 0.001), d = demGrid(w, 0.001), { lg, vals } = raster(d, EXT, () => 50);
    const cv = raster(d, EXT, lon => lon < 11 ? 10 : 60, d.sstep / 8), acc = coverAcc(d);
    coverAdd(acc, d, cv.vals, cv.lg.W, cv.lg.H, 0, 0, cv.lg);
    const a = demAcc(d, null);
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    demFinish(w, a, acc, "none");
    const s = screen(w);
    assert.strictEqual(s.at(10.5, 41).t, "plain/forest");
    assert.strictEqual(s.at(11.5, 41).t, "plain/desert");
  });
  it("栅格只盖住一部分：其余的格从最近的有数据格补；栅格比格粗：几格一个样点，照样每格都有高程", () => {
    const w = demBlankWorld(EXT, "strategic", "p", "2026-11-29", 6371, 0.001), d = demGrid(w, 0.001), half: BBox = { ...EXT, lonMax: 11 };
    const { lg, vals } = raster(d, half, (lon, lat) => 100 + lat);
    const a = demAcc(d, null);
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    const st = demFinish(w, a, null, "none");
    assert.ok(st.filled > 0 && Math.abs(screen(w).at(11.8, 41).e - 141) < 1.5, `${st.filled} · ${screen(w).at(11.8, 41).e}`);
    const w2 = demBlankWorld(EXT, "strategic", "k", "2026-11-29", 6371, 0.001), px2 = 2 / 300, d2 = demGrid(w2, px2);   // 一个像素 2.58 格
    assert.strictEqual(d2.k, 3);
    const r2 = raster(d2, EXT, (lon, lat) => 100 + 100 * (lon - 10) + lat, px2), a2 = demAcc(d2, null);
    demAdd(a2, r2.vals, r2.lg.W, r2.lg.H, 0, 0, r2.lg, null);
    assert.ok(demFinish(w2, a2, null, "none").filled < d2.sc + d2.sr, "至多最边上那一行一列没有像素");
    const s2 = screen(w2), p = s2.at(11.03, 41.01);
    assert.ok(Math.abs(p.e - (100 + 103 + 41.01)) < 8, JSON.stringify(p));
  });
  it("像素与格子不成整倍：每格的高度是这一格的真均值，光滑的坡上没有一格高一格低的波纹；走水的细格同样", () => {
    const ext: BBox = { lonMin: 10, lonMax: 10.3, latMin: 40, latMax: 40.2 }, z = (lon: number, lat: number): number => 1500 + 6000 * (lon - 10) + 4000 * (lat - 40);   // 每格升 7 与 4 米
    for (const r of [1.08, 2.13, 3.24]) {
      const w = demBlankWorld(ext, "tactical", "坡", "2026-12-30", 6371, 0.001), px = demGrid(w, 1e-9).sstep / r, d = demGrid(w, px), dx = px / d.cos, lon0 = d.real.lonMin - 0.4 * dx, lat0 = d.real.latMax + 0.4 * px;
      const W = Math.ceil((d.real.lonMax - lon0) / dx), H = Math.ceil((lat0 - d.real.latMin) / px), vals = Float64Array.from({ length: W * H }, (_, i) => z(lon0 + (i % W + 0.5) * dx, lat0 - (Math.floor(i / W) + 0.5) * px)), a = demAcc(d, null);
      demAdd(a, vals, W, H, 0, 0, { lon0, lat0, dx, dy: px, W, H }, null);
      const m = a.m, low = Float64Array.from(a.low, (v, j) => v / a.lowW![j]);
      demFinish(w, a, null, "none");
      const h = snapHeights(w.terrainSnap!), off = (at: ArrayLike<number>, cols: number, rows: number, step: number): number => {
        let worst = 0;
        for (let q = 1; q < rows - 1; q++) for (let c = 1; c < cols - 1; c++) worst = Math.max(worst, Math.abs(at[q * cols + c] - z(d.clon + (d.bb.lonMin + (c + 0.5) * step - d.clon) / d.cos, d.bb.latMin + (q + 0.5) * step)));
        return worst;
      };
      const rise = 6000 * d.sstep / d.cos + 4000 * d.sstep, lim = rise / (8 * r * r) + 0.02;   // 只剩半压着的像素里那点坡，不过 1/(8r²) 格
      assert.ok(off(h, d.sc, d.sr, d.sstep) <= lim, `每格 ${r} 个像素：差 ${off(h, d.sc, d.sr, d.sstep).toFixed(2)} m，至多 ${lim.toFixed(2)}（一格升 ${rise.toFixed(1)}）`);
      assert.ok(m === Math.floor(r) && off(low, d.sc * m, d.sr * m, d.sstep / m) <= rise * m / (8 * r * r) + 0.02, `走水的细格：差 ${off(low, d.sc * m, d.sr * m, d.sstep / m).toFixed(2)} m`);
    }
  });
  it("像素比走水的细格细一倍以上：走水仍取最低点，窄谷不被抹平；块的先后不影响结果", () => {
    const ext: BBox = { lonMin: 10, lonMax: 10.3, latMin: 40, latMax: 40.2 }, w0 = demBlankWorld(ext, "tactical", "谷", "2026-12-30", 6371, 0.001), px = demGrid(w0, 1e-9).sstep / 13.3, d = demGrid(w0, px), dx = px / d.cos;
    const lon0 = d.real.lonMin, lat0 = (d.real.latMax + d.real.latMin) / 2 + 128 * px, W = Math.ceil((d.real.lonMax - lon0) / dx), H = 256, lg = { lon0, lat0, dx, dy: px, W, H }, cut = Math.floor(W / 2) + 0.5;   // 只铺中间一条，其余的格照补
    const at = (x: number, y: number): number => (Math.abs(x - cut) < 1 ? 700 : 1000) + 0.013 * y + 0.0071 * x;   // 两个像素宽的峡谷
    const make = (rev: boolean): { w: World; low: number } => {
      const w = demBlankWorld(ext, "tactical", "谷", "2026-12-30", 6371, 0.001), a = demAcc(d, null), B = 100, todo: [number, number][] = [];
      for (let y = 0; y < H; y += B) for (let x = 0; x < W; x += B) todo.push([x, y]);
      for (const [x0, y0] of rev ? todo.reverse() : todo) demAdd(a, Float64Array.from({ length: B * B }, (_, i) => at(x0 + i % B, y0 + Math.floor(i / B))), B, B, x0, y0, lg, null);
      const row = Math.floor(d.sr / 2) * a.m, cols = d.sc * a.m;
      assert.strictEqual(a.lowW, null);
      demFinish(w, a, null, "some");
      return { w, low: Math.min(...a.low.subarray(row * cols, (row + 1) * cols)) };
    };
    const one = make(false), two = make(true);
    assert.ok(one.low < 760, `谷底 ${one.low.toFixed(0)} m`);
    assert.deepStrictEqual(two.w.terrainSnap, one.w.terrainSnap);
  });
  it("只靠一条比格还窄的海峡连到大洋的海也是海；不连大洋又深过 −500 m 的盆地当水体，湖面取岸格的低分位", () => {
    const w = demBlankWorld(EXT, "strategic", "s", "2026-11-29", 6371, 0.001), d = demGrid(w, 0.001), st = d.sstep;
    const z = (lon: number, lat: number): number => lon < 10.4 ? -300
      : Math.hypot(lon - 11, lat - 41.5) < 0.25 || (lon < 10.8 && Math.abs(lat - (41.5 + st / 2)) < st / 4) ? -300
      : Math.hypot(lon - 11.5, lat - 40.5) < 0.2 ? -800 : 150;
    const { lg, vals } = raster(d, EXT, z), a = demAcc(d, null);
    assert.ok(a.wet, "子格的湿票该开着");
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    demFinish(w, a, null, "none");
    const s = screen(w), inner = s.at(11, 41.5), basin = s.at(11.5, 40.5);
    assert.ok(terrainProps(inner.t).lf === "water" && inner.ws === 0, `里面那片海 ${JSON.stringify(inner)}`);
    assert.ok(terrainProps(basin.t).lf === "water" && Math.abs(basin.ws - 150) < 1 && basin.e < basin.ws, `深盆 ${JSON.stringify(basin)}`);
  });
});

describe("导入高程的地貌：按当地起伏分，不看绝对高度", () => {
  const N = 41, MID = 20 * N + 20;
  /** 一张 N×N 的地面，格宽 km，z(x, y) 以公里为坐标给高程（米） */
  const form = (km: number, z: (x: number, y: number) => number, more: { rel?: number; px?: number; wet?: (x: number) => boolean } = {}) => {
    const h = Float32Array.from({ length: N * N }, (_, i) => z(i % N * km, Math.floor(i / N) * km)), rel = more.rel;
    return landformer({ cols: N, rows: N, kmy: km, kmx: () => km, z: h, skip: i => !!more.wet?.(i % N * km), ...(rel === undefined ? {} : { lo: h.map(e => e - rel / 2), hi: h.map(e => e + rel / 2), px: more.px ?? 5 }) });
  };
  const wave = (amp: number, len: number) => (x: number, y: number): number => amp / 2 * (Math.sin(2 * Math.PI * x / len) + Math.sin(2 * Math.PI * y / len));

  it("百米格：高原上的平地与缓坡是平原，碎坡是丘陵，陡坡是山地，两千五百米以上的深谷与三千五百米以上的山是高山", () => {
    const at = (base: number, z: (x: number, y: number) => number) => form(0.1, (x, y) => base + z(x, y))(MID);
    for (const base of [100, 1000, 4500]) {
      assert.strictEqual(at(base, () => 0), "plain", `海拔 ${base} 米的平地`);
      assert.strictEqual(at(base, x => 40 * x), "plain", "4% 的长坡，几公里外高出上百米也是平原");
    }
    assert.strictEqual(at(200, wave(60, 0.8)), "hill"); assert.strictEqual(at(1800, wave(60, 0.8)), "hill", "海拔不改变结论");
    assert.strictEqual(at(200, wave(150, 1.4)), "mountain", "海拔两百米、高差三百米的陡坡也是山");
    assert.strictEqual(at(2600, wave(150, 1.4)), "mountain"); assert.strictEqual(at(3600, wave(150, 1.4)), "alpine"); assert.strictEqual(at(2600, wave(700, 2)), "alpine");
  });
  it("只有一行或一列的栅格：缺的那个方向没有坡，另一个方向的峭壁照样认得出", () => {
    for (const [cols, rows] of [[41, 1], [1, 41]]) {
      const of = (z: (x: number) => number) => landformer({ cols, rows, kmy: 0.1, kmx: () => 0.1, z: Float32Array.from({ length: 41 }, (_, i) => z(i)), skip: () => false })(20);
      assert.deepStrictEqual([of(i => (i % 2 ? 400 : 0) + 200 * Math.abs(i - 20)), of(() => 300)], ["mountain", "plain"], `${cols}×${rows}`);
    }
  });
  it("一公里宽的谷底是平原，谷坡是山；一条窄沟不把平原变成丘陵", () => {
    const valley = form(0.1, x => 900 + Math.max(0, Math.abs(x - 2) - 0.7) * 400);
    assert.deepStrictEqual([20, 33, 7].map(c => valley(20 * N + c)), ["plain", "mountain", "mountain"]);
    assert.strictEqual(form(0.1, x => Math.abs(x - 2) < 0.1 ? 60 : 100)(MID), "plain");
  });
  it("粗格看格内高差，门槛随格宽涨；像素越密量到的高差越大，折回来同一个结论；水面不参与", () => {
    const rel = (km: number, r: number, px = 5) => form(km, () => 1200, { rel: r, px })(MID);
    assert.deepStrictEqual([60, 200, 400].map(r => rel(5, r)), ["plain", "hill", "mountain"]);
    assert.deepStrictEqual([60, 200, 400].map(r => rel(25, r)), ["plain", "plain", "hill"], "同样的高差，摊在更宽的格子里更平");
    assert.strictEqual(rel(5, 290), "mountain"); assert.strictEqual(rel(5, 290, 60), "hill", "一格 60 个像素量出来的 290 米，合 5 个像素时的两百来米");
    assert.strictEqual(form(5, x => (x > 100 ? 900 : 0))(MID), "mountain", "没有格内高差就看邻格");
    assert.strictEqual(form(5, x => (x > 100 ? 900 : 0), { rel: 0, px: 1 })(MID), "mountain", "一格一个像素时格内高差恒为 0，不能当真");
    assert.strictEqual(form(0.1, x => (x < 2 ? -300 : 20), { wet: x => x < 2 })(20 * N + 21), "plain", "海边的平地不因为海底深就成了山");
  });
  it("一百五十米到五百米一格：同一片地与百米格分出来的占比对得上；一格一个像素时只看均值", () => {
    /* 左边平地、中间缓丘、右边陡山，像素 50 米；按格宽聚合出均值、最低与最高 */
    const ground = (x: number, y: number): number => { const a = x < 12 ? 2 : x < 24 ? 32 : 160; return 800 + a * (Math.sin(2 * Math.PI * x / 2.4) + Math.sin(2 * Math.PI * y / 1.9 + 0.4)); };
    const share = (q: number, blind = false): number[] => {
      const n = Math.floor(720 / q), f = (g: (v: number[]) => number): Float32Array => Float32Array.from({ length: n * n }, (_, i) => g(Array.from({ length: q * q }, (_, k) => ground(((i % n) * q + k % q + 0.5) * 0.05, (Math.floor(i / n) * q + Math.floor(k / q) + 0.5) * 0.05))));
      const z = f(v => v.reduce((s, e) => s + e, 0) / v.length), of = landformer({ cols: n, rows: n, kmy: q * 0.05, kmx: () => q * 0.05, z, skip: () => false, ...(blind ? { lo: z, hi: z, px: 1 } : { lo: f(v => Math.min(...v)), hi: f(v => Math.max(...v)), px: q }) });
      const c = { plain: 0, hill: 0, mountain: 0 } as Record<string, number>; for (let i = 0; i < n * n; i++) c[of(i)]++;
      return [c.plain, c.hill, c.mountain].map(v => v / (n * n));
    };
    const ref = share(2);
    assert.ok(ref.every(v => v > 0.25), `三种地各占三成上下（实得 ${ref.map(v => v.toFixed(2)).join(" ")}）`);
    for (const q of [3, 4, 6, 8, 10]) share(q).forEach((v, k) => assert.ok(Math.abs(v - ref[k]) < 0.04, `${q * 50} 米格第 ${k} 类 ${v.toFixed(2)}，百米格 ${ref[k].toFixed(2)}`));
    assert.ok(share(8, true)[2] > 0.25, "没有格内高低的照旧看均值，山地也不丢");
  });
  it("整条导入：海拔一千米的台地出平原，台地边的陡坎出山；旧图不受影响（底稿存在档里）", () => {
    const ext: BBox = { lonMin: 10, lonMax: 10.4, latMin: 40, latMax: 40.3 }, w = demBlankWorld(ext, "tactical", "t", "2026-12-25", 6371, 0.001), d = demGrid(w, 0.0002);
    const { lg, vals } = raster(d, ext, lon => lon < 10.2 ? 1000 : lon < 10.23 ? 1000 - (lon - 10.2) / 0.03 * 800 : 200, 0.0003), a = demAcc(d, null);
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null); demFinish(w, a, null, "none");
    const s = screen(w), at = (lon: number): string => terrainProps(s.at(d.clon + (lon - d.clon) * d.cos, 40.15).t).lf;
    assert.deepStrictEqual([10.12, 10.215, 10.28].map(at), ["plain", "mountain", "plain"]);
  });
});

describe("从导入高程的战略图里的事件生成战术图：底稿与带过来的对象按同一份真实经度对得上", () => {
  /** 一道山脊压在东经 11.1°，其余照上面那张（西边是海、东北台地上有带湖底的湖） */
  const bedOf = (lon: number, lat: number): number => 200 + 900 * Math.hypot(lon - 11.5, lat - 41.5);
  const mother = ((): World => {
    const w = demBlankWorld(EXT, "strategic", "母", "2026-12-23", 6371, 0.001), d = demGrid(w, 0.001);
    const { lg, vals } = raster(d, EXT, (lon, lat) => zOf(bedOf)(lon, lat) + (lat < 41.45 ? 2000 * Math.exp(-(((lon - 11.1) / 0.1) ** 2)) : 0));
    const a = demAcc(d, lakeMask(d, square(11.5, 41.5, 0.12), GEO_CAPS)!.mask);
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    demFinish(w, a, null, "none");
    w.nodes.push({ id: "pass", 名称: "山口", type: "city", lon: 11.1, lat: 41.4 } as WorldNode);
    return w;
  })();
  const mg = gridGeom(mother.meta), mgrid = buildGridCells(mother.meta, [], 0, undefined, snapField(mother.terrainSnap, mg)), msf = buildSurface(mother.meta, [], mgrid, 0), U = elevUnitM(mother.meta);
  const spawn = (lon: number, lat: number, dia: number): World => createTacticalWorld(mother, { id: "e", 名称: "役", type: "event", lon, lat, year: 0 } as WorldNode, dia, { today: "2026-12-23" });

  it("山脊上的城还在山脊上：离战场中心三十多公里的地点，落脚处就是栅格上的山脊顶", () => {
    const kid = spawn(11.5, 41.4, 100), n = kid.nodes.find(x => x.id === "pass")!, s = screen(kid);
    assert.ok(Math.abs(geoLon(kid.meta, n.lon) - 11.1) < 1e-3);
    const e = s.at(n.lon, n.lat).e;
    assert.ok(Math.abs(e - 2155) < 80, `栅格上山脊顶 2155 m，子图上城脚下 ${e.toFixed(0)} m`);
    assert.ok(snapOk(kid.terrainSnap) && validateWorld(kid).warnings.every(x => x.path !== "terrainSnap"));
  });
  for (const [name, lon, lat] of [["湖边", 11.4, 41.4], ["海岸", 10.45, 41]] as const) it(`${name}：逐格按读数上的经度去母图取，母图格心那里与离边界远的地方地类相同，离水的陆格高程相同，水面与水底也对得上`, () => {
    const kid = spawn(lon, lat, 60), g = gridGeom(kid.meta), grid = buildGridCells(kid.meta, [], 0, undefined, snapField(kid.terrainSnap, g)), sf = buildSurface(kid.meta, [], grid, 0);
    let water = 0, land = 0, edge = 0;
    for (let r = 3; r < g.rows; r += 7) for (let c = 3; c < g.cols; c += 7) {
      const i = r * g.cols + c, la = g.bb.latMin + (r + 0.5) * g.step, lo = geoLon(kid.meta, g.bb.lonMin + (c + 0.5) * g.step);
      const mc = Math.floor((lo - mg.bb.lonMin) / mg.step), mr = Math.floor((la - mg.bb.latMin) / mg.step), k = mr * mg.cols + mc, t = mgrid.cells[mr][mc];
      const off = Math.max(Math.abs((lo - mg.bb.lonMin) / mg.step - mc - 0.5), Math.abs((la - mg.bb.latMin) / mg.step - mr - 0.5));
      let inner = true;   // 四周一圈母图格都是同一种：边界磨圆只动交界的那一格之内
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) if ((mgrid.cells[mr + y]?.[mc + x] ?? t) !== t) inner = false;
      if (!inner && off > 0.1) { edge++; continue; }
      assert.strictEqual(grid.cells[r][c], t, `${lo.toFixed(3)},${la.toFixed(3)} 的地类`);
      if (terrainProps(t).lf === "water") {
        water++;
        assert.ok(Math.abs(sf.wsurf[i] - msf.wsurf[k]) * U < 3, `水面 ${(sf.wsurf[i] * U).toFixed(1)} m，母图 ${(msf.wsurf[k] * U).toFixed(1)} m`);
        if (inner) assert.ok(Math.abs(sf.field[i] - elevBilinear(msf.field, mg, lo, la)) * U < 25, `水底 ${(sf.field[i] * U).toFixed(0)} m，母图 ${(elevBilinear(msf.field, mg, lo, la) * U).toFixed(0)} m`);
        continue;
      }
      let near = false;   // 离水与陡崖一格之内的不比：那里一格就差几百米，差多少只看取样落在哪边
      for (let y = -2; y <= 2 && !near; y++) for (let x = -2; x <= 2; x++) { const q = (mr + y) * mg.cols + mc + x; if (terrainProps(mgrid.cells[mr + y]?.[mc + x] ?? "water").lf === "water" || Math.abs(msf.field[q] - msf.field[k]) * U > 60) { near = true; break; } }
      if (near) continue;
      land++;
      assert.ok(Math.abs(sf.field[i] - elevBilinear(msf.field, mg, lo, la)) * U < 5, `${lo.toFixed(3)},${la.toFixed(3)}：${(sf.field[i] * U).toFixed(0)} m`);
    }
    assert.ok(water > 200 && land > 400, `水 ${water} 格、陆 ${land} 格`);
  });
  it("快照只带战场那一块，照旧标着导入的高程；平面母图没有压经度，底稿仍是同一个对象", () => {
    const kid = spawn(11.4, 41.4, 60), g = gridGeom(kid.meta), s = kid.terrainSnap!;
    assert.deepStrictEqual([s.cols, s.rows, s.v, s.src], [g.cols, g.rows, 4, "import"]);
    const flat = createTacticalWorld(kid, { id: "e2", 名称: "役二", type: "event", lon: kid.meta.view!.lon0, lat: kid.meta.view!.lat0, year: 0 } as WorldNode, 20, { today: "2026-12-23" });
    assert.strictEqual(flat.terrainSnap, s);
  });
});

describe("粗格的导入图生成战术图：岸线与疆界磨圆，手改的地形一起带过去", () => {
  /* 60×60 格、每格 6 公里：西南角一片斜岸的陆地，隔一条一格宽的海峡是一座岛；派系甲涂满西南的陆地 */
  const N = 60, KM = 6, step = KM / 100, bbox: BBox = { lonMin: 0, lonMax: N * step, latMin: 0, latMax: N * step };
  const land = (c: number, r: number): boolean => r < 28 + Math.floor(c / 3) ? !(c === 40 && r > 5) : false, main = (c: number, r: number): boolean => land(c, r) && c < 40;
  const cls = new Uint16Array(N * N), hm = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { const on = land(c, r); cls[r * N + c] = on ? 0 : 1; hm[r * N + c] = on ? 60 : c === 40 ? -40 : -200; }
  const mother = (extra: Partial<World> = {}): World => ({
    meta: { 名称: "母", worldModel: "flat", kmPerDeg: 100, terrain: "snapshot", erode: "none", gridN: N, bbox },
    factions: [{ id: "f", 名称: "甲", color: "#a33", paint: [{ runs: { pd: step, d: Array.from({ length: N }, (_, r) => { const on = Array.from({ length: N }, (_, c) => c).filter(c => main(c, r)); return on.length ? [r, on[0], on.length] : []; }).flat() } }] }],
    nodes: [], edges: [], decor: [], terrainOverrides: [], terrainSnap: { ...packSnap(bbox, step, N, N, ["plain", "water"], 1, cls, step, N, N, hm), v: 4, src: "import" }, ...extra } as World);
  const spawn = (w: World): { w: World; g: ReturnType<typeof gridGeom>; wet: Uint8Array; at(x: number, y: number): number } => {
    const k = createTacticalWorld(w, { id: "e", 名称: "役", type: "event", lon: 30 * step, lat: 36 * step, year: 0 } as WorldNode, 140, { today: "2026-12-24" }), g = gridGeom(k.meta);
    const grid = buildGridCells(k.meta, k.terrainOverrides, 0, undefined, snapField(k.terrainSnap, g)), wet = Uint8Array.from({ length: g.cols * g.rows }, (_, i) => (terrainProps(grid.cells[(i / g.cols) | 0][i % g.cols]).lf === "water" ? 1 : 0));
    return { w: k, g, wet, at: (x, y) => Math.floor((y * step - g.bb.latMin) / g.step) * g.cols + Math.floor((x * step - g.bb.lonMin) / g.step) };
  };
  /** 沿格边一直走 4 公里以上的岸线占全部岸线的多少 */
  const straight = (A: Uint8Array, cols: number): number => {
    let long = 0, tot = 0;
    for (let y = 1; y < A.length / cols; y++) for (let x = 0, n = 0; x <= cols; x++) { if (x < cols && A[y * cols + x] !== A[(y - 1) * cols + x]) n++; else { tot += n; if (n >= 40) long += n; n = 0; } }
    return long / tot;
  };
  it("岸线不再是母图格子的台阶；一格宽的海峡还通着、水底的数还在", () => {
    const k = spawn(mother());
    assert.ok(k.w.terrainSnap!.v === 4 && snapOk(k.w.terrainSnap) && straight(k.wet, k.g.cols) < 0.35, `长直段占 ${straight(k.wet, k.g.cols).toFixed(2)}`);
    for (let r = 26; r < 44; r++) assert.strictEqual(k.wet[k.at(40.5, r + 0.5)], 1, `海峡在第 ${r} 行断了`);
    const grid = buildGridCells(k.w.meta, [], 0, undefined, snapField(k.w.terrainSnap, k.g)), d = bedDepth(k.w.meta, undefined, grid, 0)!;
    assert.ok(Math.abs(d[k.at(40.5, 30.5)] - 40) < 1.5 && Math.abs(d[k.at(20.5, 45.5)] - 200) < 1.5, `海峡 ${d[k.at(40.5, 30.5)]}，外海 ${d[k.at(20.5, 45.5)]}`);
  });
  it("沿岸涂的疆域跟着岸线走：两条边对得上", () => {
    const k = spawn(mother()), own = new Uint8Array(k.wet.length);
    eachPaintCenter(k.w.factions[0].paint![0], k.w.meta.bbox!, (lon, lat) => { own[Math.floor((lat - k.g.bb.latMin) / k.g.step) * k.g.cols + Math.floor((lon - k.g.bb.lonMin) / k.g.step)] = 1; });
    let off = 0, n = 0;
    for (let i = 0; i < own.length; i++) if (k.g.bb.lonMin + (i % k.g.cols) * k.g.step < 38 * step) { n++; if (own[i] === k.wet[i]) off++; }
    assert.ok(n > 1e5 && off / n < 0.001, `对不上的格 ${off} / ${n}`);
  });
  it("母图上涂的海与雕的山烘进底稿，不另带方章；涂出来的海岸一样圆", () => {
    const tov = Array.from({ length: 6 }, (_, k) => Array.from({ length: k + 1 }, (_, j) => ({ lon: (20.5 + k) * step, lat: (30.5 + j) * step, t: "water", step }))).flat();
    const hov = [{ lon: 30.5 * step, lat: 30.5 * step, dh: 0.5, step }], k = spawn(mother({ terrainOverrides: tov, heightOverrides: hov }));
    assert.deepStrictEqual([k.w.terrainOverrides.length, k.w.heightOverrides], [0, undefined]);
    for (const o of tov) assert.strictEqual(k.wet[k.at(o.lon / step, o.lat / step)], 1);
    assert.ok(straight(k.wet, k.g.cols) < 0.35);
    const s = screen(k.w), hill = s.at(30.5 * step, 30.5 * step).e, flat = s.at(33.5 * step, 30.5 * step).e;
    assert.ok(hill > 900 && flat < 120, `雕过的 ${hill.toFixed(0)} m，旁边 ${flat.toFixed(0)} m`);
  });
  it("子图不比母图细时平面底稿原样接用", () => {
    const w = mother(), fine = { ...w, meta: { ...w.meta, kmPerDeg: 2 } } as World;   // 一格 120 米
    const k = createTacticalWorld(fine, { id: "e", 名称: "役", type: "event", lon: 30 * step, lat: 30 * step, year: 0 } as WorldNode, 20, { today: "2026-12-24" });
    assert.strictEqual(k.terrainSnap, fine.terrainSnap);
  });
});

describe("导入高程顺带出河", () => {
  /* 东高西低的弯谷，两边是坡；图种不同，河都该在谷底（战术图的经度按中心纬度压过） */
  const box: BBox = { lonMin: 10, lonMax: 10.6, latMin: 40, latMax: 40.5 }, bed = (lon: number): number => 40.25 + 0.08 * Math.sin((lon - 10) * 20);
  const z = (lon: number, lat: number): number => 200 + 600 * (lon - 10) + 3000 * Math.abs(lat - bed(lon));
  const go = (kind: "tactical" | "strategic", rivers: "none" | "few" | "many") => {
    const w = demBlankWorld(box, kind, "测试", "2026-12-25", 6371, 0.001);
    if (kind === "strategic") w.meta.gridN = 60;   // 格子粗的图：走水另开细格
    const d = demGrid(w, 0.001), { lg, vals } = raster(d, box, z, 0.001), a = demAcc(d, null);
    demAdd(a, vals, lg.W, lg.H, 0, 0, lg, null);
    return { w, a, st: demFinish(w, a, null, rivers) };
  };
  it("河是普通的河：在谷底、不出图幅、逐点有宽，校验没有话说；格子粗的战略图照样弯得过来", () => {
    for (const kind of ["tactical", "strategic"] as const) {
      const { w, a, st } = go(kind, "few"), b = w.meta.bbox!, main = w.edges.reduce((p, q) => (q.widthM! > p.widthM! ? q : p));
      assert.ok(st.rivers === w.edges.length && st.rivers > 0);
      for (const e of w.edges) {
        assert.ok(e.type === "river" && !e.gen && e.ws!.length === e.pts!.length && e.widthM === Math.max(...e.ws!));
        for (const [x, y] of e.pts!) assert.ok(x >= b.lonMin - 1e-5 && x <= b.lonMax + 1e-5 && y >= b.latMin - 1e-5 && y <= b.latMax + 1e-5);
      }
      for (const [x, y] of main.pts!.slice(main.pts!.length >> 1, -1)) assert.ok(Math.abs(y - bed(geoLon(w.meta, x))) < 0.012, `${kind} ${x},${y}`);
      assert.deepStrictEqual(validateWorld(w).warnings, []);
      assert.ok(kind === "tactical" || a.m > 3, "格子粗的图，走水的格细得多");
    }
  });
  it("选不画就一条没有，地形不随选哪一档变；选多比选少多", () => {
    const [n, f, m] = (["none", "few", "many"] as const).map(k => go("tactical", k));
    assert.ok(n.w.edges.length === 0 && n.st.rivers === 0 && m.st.rivers > f.st.rivers);
    assert.deepStrictEqual(n.w.terrainSnap, m.w.terrainSnap);
  });
});
