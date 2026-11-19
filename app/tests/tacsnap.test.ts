/* 从 v2 战略图生成战术图时出的母图快照（core/tactical.createTacticalWorld 的 opts.snap）。
   母图夹具同 nested.test：16°×12°、265 列、地球半径、多块种子 7；战场取一处海岸，边长 40 km（400×400 格） */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, gridGeom } from "../src/core/grid.ts";
import { buildSurface, elevBilinear, elevUnitM, waterMask } from "../src/core/elev.ts";
import { erodeGate, erodeInput } from "../src/core/erode.ts";
import { gen2Meso } from "../src/core/gen2.ts";
import { kmPerDeg, lonCos } from "../src/core/geo.ts";
import { nestBaseOf, nestSolOf, nestedField } from "../src/core/nested.ts";
import { snapField, snapOk } from "../src/core/snap.ts";
import { createTacticalWorld, snapInput, SNAP_SX } from "../src/core/tactical.ts";
import { terrainProps } from "../src/core/constants.ts";
import { validateWorld } from "../src/core/validate.ts";
import type { Meta, World, WorldNode } from "../src/core/types.ts";

const META: Meta = { 名称: "母图", terrain: "auto", genVer: 2, genSeed: 7, genStyle: "multi", worldModel: "sphere", planetRadiusKm: 6371, gridN: 265, relief: 0.7,
  bbox: { lonMin: 90, lonMax: 106, latMin: 28, latMax: 40 } };
const geom = gridGeom(META), R = gen2Meso(META, geom), grid = buildGridCells(META, [], 0, R), inp = erodeInput(META, [], grid, 0)!;
const nest = { base: nestBaseOf(R.st), sol: nestSolOf(R.st, R.st.base, null) }, pw = waterMask(grid), wsurf = buildSurface(META, [], grid, 0).wsurf, U = elevUnitM(META);
/* 机位：离图边够远、周围 ±3 格里三成到六成是水的头一个陆格 */
const spot = ((): { lon: number; lat: number } => {
  for (let r = 30; r < grid.rows - 30; r++) for (let c = 30; c < grid.cols - 30; c++) {
    if (pw[r * grid.cols + c]) continue;
    let w = 0; for (let dr = -3; dr <= 3; dr++) for (let dc = -3; dc <= 3; dc++) w += pw[(r + dr) * grid.cols + c + dc];
    if (w >= 15 && w <= 29) return { lon: grid.bb.lonMin + (c + 0.5) * grid.step, lat: grid.bb.latMin + (r + 0.5) * grid.step };
  }
  throw new Error("夹具里没找到海岸机位");
})();
const DIA = 40, ev: WorldNode = { id: "ev1", 名称: "海岸", type: "event", lon: +spot.lon.toFixed(4), lat: +spot.lat.toFixed(4), year: 0 };
const src: World = { meta: META, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] };
const field = nestedField(snapInput(META, inp, nest, ev, DIA));
const bake = (delta?: Float32Array): World => createTacticalWorld(src, ev, DIA, { today: "2026-11-19", snap: { field, grid, wsurf, delta } });
const child = bake(), cg = gridGeom(child.meta), cosc = lonCos(META, ev.lat), invLon = (x: number): number => ev.lon + (x - ev.lon) / cosc;
const g1 = buildGridCells(child.meta, child.terrainOverrides, 0, undefined, snapField(child.terrainSnap, cg)), sf = buildSurface(child.meta, [], g1, 0), cw = waterMask(g1);
/* 离水五格之外的陆格（岸边那几格被钳过，不拿来比高程） */
const inland: number[] = [];
for (let r = 5; r < cg.rows - 5; r += 7) for (let c = 5; c < cg.cols - 5; c += 7) {
  let ok = true;
  for (let dr = -5; dr <= 5 && ok; dr++) for (let dc = -5; dc <= 5; dc++) if (cw[(r + dr) * cg.cols + c + dc]) { ok = false; break; }
  if (ok) inland.push(r * cg.cols + c);
}
const posOf = (i: number): [number, number] => { const r = (i / cg.cols) | 0, c = i - r * cg.cols; return [invLon(cg.bb.lonMin + (c + 0.5) * cg.step), cg.bb.latMin + (r + 0.5) * cg.step]; };
const q = (a: number[], p: number): number => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];

describe("母图快照：生成战术图时的那一单与产出", () => {
  it("那一单是战场范围的嵌套解：固定 8 倍，罩住战场并留出余量", () => {
    assert.strictEqual(SNAP_SX, 8);
    const half = DIA / kmPerDeg(META) / 2;
    assert.ok(Math.abs(field.step - grid.step / 8) < 1e-12);
    assert.ok(field.bb.lonMin < ev.lon - half / cosc - grid.step && field.bb.lonMax > ev.lon + half / cosc + grid.step);
    assert.ok(field.bb.latMin < ev.lat - half - grid.step && field.bb.latMax > ev.lat + half + grid.step);
  });
  it("子图：地形初稿是母图快照，不带地貌章与高程涂改，过得了校验", () => {
    assert.strictEqual(child.meta.terrain, "snapshot");
    assert.ok(snapOk(child.terrainSnap));
    assert.deepStrictEqual([child.terrainOverrides.length, child.heightOverrides], [0, undefined]);
    assert.deepStrictEqual([cg.cols, cg.rows], [400, 400]);
    const s = child.terrainSnap!;
    assert.deepStrictEqual([s.cols, s.rows, s.hcols, s.hrows], [400, 400, 100, 100]);
    assert.ok(validateWorld(child).ok && validateWorld(child).warnings.every(w => w.path !== "terrainSnap"));
    assert.ok(JSON.stringify(s).length < 500_000, `快照 ${JSON.stringify(s).length} 字节`);
    assert.deepStrictEqual(bake().terrainSnap, s, "同样的输入出同样的快照");
  });
  it("陆上的高程跟着母图的嵌套解：离水的格中位差不过几米", () => {
    assert.ok(inland.length > 200, `离水的取样格 ${inland.length}`);
    const d = inland.map(i => { const [lon, lat] = posOf(i); return Math.abs(sf.field[i] - elevBilinear(field.data, field, lon, lat)) * U; });
    assert.ok(q(d, 0.5) < 5 && q(d, 0.99) < 60, `中位 ${q(d, 0.5).toFixed(1)} m，99% ${q(d, 0.99).toFixed(1)} m`);
    assert.ok(erodeGate(child.meta, [], g1, 0), "有快照就过侵蚀门");
  });
  it("水陆照母图：水格都挨着母图的水，占比与母图那一块相近；海的水面是 0", () => {
    let water = 0, far = 0, pwN = 0, pN = 0;
    for (let i = 0; i < cg.cols * cg.rows; i += 13) {
      const [lon, lat] = posOf(i), c = Math.floor((lon - grid.bb.lonMin) / grid.step), r = Math.floor((lat - grid.bb.latMin) / grid.step);
      pN++; if (pw[r * grid.cols + c]) pwN++;
      if (!cw[i]) continue;
      water++;
      let near = false; for (let dr = -1; dr <= 1 && !near; dr++) for (let dc = -1; dc <= 1; dc++) if (pw[(r + dr) * grid.cols + c + dc]) { near = true; break; }
      if (!near) far++;
    }
    assert.strictEqual(far, 0, "有水格离母图的水超过一格");
    assert.ok(Math.abs(water / pN - pwN / pN) < 0.1, `子图水占 ${(100 * water / pN).toFixed(1)}%，母图那一块 ${(100 * pwN / pN).toFixed(1)}%`);
    const seaCells = Array.from(cw.keys()).filter(i => cw[i] && sf.wsurf[i] === 0).length;
    assert.ok(seaCells > 0.9 * cw.reduce((a, b) => a + b, 0), "这一处的水是海");
  });
  it("地貌跟着细地形：一千六百米以上判成山地或高山；类别都是合法的复合地类", () => {
    for (const t of child.terrainSnap!.names) assert.ok(terrainProps(t).lf, t);
    for (const i of inland) {
      const lf = terrainProps(g1.cells[(i / cg.cols) | 0][i % cg.cols]).lf, e = sf.field[i] * U;
      if (e >= 1600) assert.ok(lf === "mountain" || lf === "alpine", `${e.toFixed(0)} m 判成 ${lf}`);
    }
  });
  it("母图上还没收进底图的涂改增量带得过来：整幅加 100 m，子图离水的格跟着高 100 m", () => {
    const up = bake(new Float32Array(grid.cols * grid.rows).fill(100 / U));
    const g2 = buildGridCells(up.meta, [], 0, undefined, snapField(up.terrainSnap, cg)), f2 = buildSurface(up.meta, [], g2, 0).field;
    const d = inland.map(i => (f2[i] - sf.field[i]) * U);
    assert.ok(Math.abs(q(d, 0.5) - 100) < 2, `中位 ${q(d, 0.5).toFixed(1)} m`);
  });
  it("不给快照来源时照旧物化地貌章；给了屏上的中尺度场，章的地类就是屏上那一份", () => {
    const old = createTacticalWorld(src, ev, DIA, { today: "2026-11-19", meso: R });
    assert.strictEqual(old.meta.terrain, "plain");
    assert.strictEqual(old.terrainSnap, undefined);
    assert.ok(old.terrainOverrides.length > 20);
    for (const o of old.terrainOverrides) {
      const c = Math.floor((invLon(o.lon) - grid.bb.lonMin) / grid.step), r = Math.floor((o.lat - grid.bb.latMin) / grid.step);
      assert.strictEqual(o.t, grid.cells[r][c], `章 ${o.lon},${o.lat}`);
    }
  });
});
