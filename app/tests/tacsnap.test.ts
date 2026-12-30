/* 从 v2 战略图生成战术图时出的母图快照（core/tactical.createTacticalWorld 的 opts.snap）。
   母图夹具同 nested.test：16°×12°、265 列、地球半径、多块种子 7；战场取一处海岸，边长 40 km（400×400 格） */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, gridGeom } from "../src/core/grid.ts";
import { buildSurface, elevBilinear, elevUnitM } from "../src/core/elev.ts";
import { waterMask } from "../src/core/waters.ts";
import { erodeGate, erodeInput } from "../src/core/erode.ts";
import { gen2Meso } from "../src/core/gen2.ts";
import { kmPerDeg, lonCos } from "../src/core/geo.ts";
import { nestBaseOf, nestSolOf, nestedField } from "../src/core/nested.ts";
import { snapField, snapOk } from "../src/core/snap.ts";
import { createTacticalWorld, snapInput, SNAP_SX } from "../src/core/tactical.ts";
import { terrainProps } from "../src/core/constants.ts";
import { validateWorld } from "../src/core/validate.ts";
import { genRiverEdgesOf } from "../src/core/world.ts";
import { ROUTE_CORRIDOR_KM } from "../src/core/rivroute.ts";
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
const bake = (): World => createTacticalWorld(src, ev, DIA, { today: "2026-11-19", snap: { field, grid, wsurf } });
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
    assert.strictEqual(child.terrainSnap!.v, 3, "新生成的快照按第三版读");
    for (const d of [DIA, 20]) { const k = d === DIA ? child : createTacticalWorld(src, ev, d, { today: "2026-11-19" }), b = k.meta.bbox!; assert.ok(Math.abs(k.meta.view!.degPerPx0! - (b.lonMax - b.lonMin) / 900) < 1e-12, `${d} km 的初始缩放不是整幅`); }
    assert.deepStrictEqual([child.terrainOverrides.length, child.heightOverrides], [0, undefined]);
    assert.deepStrictEqual([cg.cols, cg.rows], [400, 400]);
    const s = child.terrainSnap!;
    assert.deepStrictEqual([s.cols, s.rows, s.hcols, s.hrows], [400, 400, 100, 100]);
    assert.ok(validateWorld(child).ok && validateWorld(child).warnings.every(w => w.path !== "terrainSnap"));
    assert.ok(JSON.stringify(s).length < 500_000, `快照 ${JSON.stringify(s).length} 字节`);
    assert.deepStrictEqual(bake().terrainSnap, s, "同样的输入出同样的快照");
  });
  it("陆上的高程取自母图的嵌套解，取样带着岸线那份扭曲：每格对得上扭曲范围内的某一处，整体的高程分布不变", () => {
    assert.ok(inland.length > 200, `离水的取样格 ${inland.length}`);
    const same = inland.map(i => { const [lon, lat] = posOf(i); return elevBilinear(field.data, field, lon, lat) * U; }), kid = inland.map(i => sf.field[i] * U);
    const reach = 0.6 * grid.step, d = inland.map((i, k) => {
      const [lon, lat] = posOf(i); let best = Infinity;
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) best = Math.min(best, Math.abs(kid[k] - elevBilinear(field.data, field, lon + dx * reach / 6 / cosc, lat + dy * reach / 6) * U));
      return best;
    });
    assert.ok(q(d, 0.5) < 5 && q(d, 0.99) < 60, `扭曲范围内最近的差：中位 ${q(d, 0.5).toFixed(1)} m，99% ${q(d, 0.99).toFixed(1)} m`);
    const span = q(same, 0.9) - q(same, 0.1);
    for (const p of [0.1, 0.5, 0.9]) assert.ok(Math.abs(q(kid, p) - q(same, p)) < 0.1 * span + 5, `${p} 分位：子图 ${q(kid, p).toFixed(0)} m，母图 ${q(same, p).toFixed(0)} m，跨度 ${span.toFixed(0)} m`);
    assert.ok(q(kid.map((v, k) => Math.abs(v - same[k])), 0.5) > q(d, 0.5), "逐点与原位相等＝取样没有扭曲");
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
  it("母图上水面不是 0 的都写成湖：海面以下的咸湖写成海，子图里湖面就抬到 0", () => {
    const seaAt = (ws: Float32Array): number => snapField(createTacticalWorld(src, ev, DIA, { today: "", snap: { field, grid, wsurf: ws } }).terrainSnap, cg)!.sea.reduce((a, v) => a + v, 0);
    assert.ok(seaAt(wsurf) > 0);
    assert.strictEqual(seaAt(wsurf.map((v, i) => (pw[i] ? -40 / U : v))), 0);
  });
  it("用地貌笔换过地貌的格照作者涂的那一种，不按高程与起伏重判", () => {
    /* 周围 ±7 格全是陆的地方里，起伏最大的一处涂成平原（底稿的高低差还在，按它量起伏会判成丘陵）、最小的一处涂成山地 */
    const at = [-1, -1], span = [0, Infinity];
    for (let r = 20; r < grid.rows - 20; r += 2) for (let c = 20; c < grid.cols - 20; c += 2) {
      let lo = Infinity, hi = -Infinity, land = true;
      for (let y = -7; y <= 7 && land; y++) for (let x = -7; x <= 7; x++) { const k = (r + y) * grid.cols + c + x; if (pw[k]) { land = false; break; } lo = Math.min(lo, R.base[k]); hi = Math.max(hi, R.base[k]); }
      if (land && hi - lo > span[0]) { span[0] = hi - lo; at[0] = r * grid.cols + c; }
      if (land && hi - lo < span[1]) { span[1] = hi - lo; at[1] = r * grid.cols + c; }
    }
    assert.ok(span[0] * U > 1000 && span[1] * U < 400, `前置：起伏 ${span.map(v => (v * U).toFixed(0)).join(" / ")} m`);
    for (const [q0, t] of [[at[0], "plain"], [at[1], "mountain"]] as const) {
      const lon = grid.bb.lonMin + (q0 % grid.cols + 0.5) * grid.step, lat = grid.bb.latMin + (((q0 / grid.cols) | 0) + 0.5) * grid.step;
      const ov = [{ lon, lat, t, step: grid.step * 11 }], g = buildGridCells(META, ov, 0, R), e2: WorldNode = { ...ev, lon: +lon.toFixed(4), lat: +lat.toFixed(4) };
      const f = nestedField(snapInput(META, erodeInput(META, [], g, 0)!, nest, e2, DIA));
      const kid = createTacticalWorld({ ...src, terrainOverrides: ov }, e2, DIA, { today: "2026-12-24", snap: { field: f, grid: g, wsurf: buildSurface(META, [], g, 0).wsurf } });
      const n: Record<string, number> = {};
      for (const row of buildGridCells(kid.meta, [], 0, undefined, snapField(kid.terrainSnap, gridGeom(kid.meta))).cells) for (const x of row) { const lf = terrainProps(x).lf; n[lf] = (n[lf] || 0) + 1; }
      assert.deepStrictEqual(Object.keys(n), [t], `整个战场都在涂过的那片里，子图却是 ${JSON.stringify(n)}`);
    }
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

/* 带河的机位：母图中尺度的河里，挑一条够长、中点离图边够远的，战场摆在它的中点上 */
const rivEdges = genRiverEdgesOf(META, R.rivers, undefined);
const rivPick = rivEdges.find(e => { const p = e.pts![e.pts!.length >> 1]; return e.pts!.length >= 8 && p[0] > 93 && p[0] < 103 && p[1] > 31 && p[1] < 37; })!;
const mid = rivPick.pts![rivPick.pts!.length >> 1], ev2: WorldNode = { id: "ev2", 名称: "河边", type: "event", lon: +mid[0].toFixed(4), lat: +mid[1].toFixed(4), year: 0 };
const src2: World = { ...src, edges: rivEdges }, field2 = nestedField(snapInput(META, inp, nest, ev2, DIA));
const bake2 = (): World => createTacticalWorld(src2, ev2, DIA, { today: "2026-11-22", meso: R, snap: { field: field2, grid, wsurf } });
const kid = bake2(), kg = gridGeom(kid.meta), kmd = kmPerDeg(kid.meta), cosc2 = lonCos(META, ev2.lat);
const kidRivers = kid.edges.filter(e => e.type === "river" && Array.isArray(e.pts));
/** 折线上每隔半格取一点，只留图幅里的 */
const along = (pts: [number, number][]): [number, number][] => {
  const o: [number, number][] = [];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], m = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / kg.step * 2));
    for (let t = k === 1 ? 0 : 1; t <= m; t++) { const x = a[0] + (b[0] - a[0]) * t / m, y = a[1] + (b[1] - a[1]) * t / m; if (x > kg.bb.lonMin && x < kg.bb.lonMax && y > kg.bb.latMin && y < kg.bb.latMax) o.push([x, y]); }
  }
  return o;
};
const cellAt = (p: [number, number]): number => Math.min(kg.rows - 1, Math.floor((p[1] - kg.bb.latMin) / kg.step)) * kg.cols + Math.min(kg.cols - 1, Math.floor((p[0] - kg.bb.lonMin) / kg.step));

describe("母图快照：带过来的河在快照基底上重走", () => {
  it("河道存进快照；河的折线换成重走出来的，不带曲流强度，逐点宽与点数对得上，过得了校验", () => {
    const s = kid.terrainSnap!;
    assert.ok(snapOk(s) && s.riv && s.riv.n.length >= 1, "快照里没有河道");
    assert.ok(Math.abs(s.riv!.cellM - kg.step * kmd * 1000) < 1e-6);
    assert.ok(kidRivers.length >= 1);
    for (const e of kidRivers) { assert.strictEqual(e.mz, undefined); assert.strictEqual(e.gen, undefined); if (e.ws) assert.strictEqual(e.ws.length, e.pts!.length); }
    const v = validateWorld(kid);
    assert.ok(v.ok && v.warnings.every(w => !w.path.startsWith("edges") && w.path !== "terrainSnap"), JSON.stringify(v.warnings.slice(0, 3)));
    assert.ok(JSON.stringify(s).length < 500_000, `快照 ${JSON.stringify(s).length} 字节`);
    assert.deepStrictEqual(bake2(), kid, "同样的输入出同样的子图");
  });
  it("没在底稿上走出河道的河：整条贴着图边的不带进来，整段在水里的照带；都不留曲流强度（那里没有河谷，合成弯道就画在坡上）", () => {
    const river = (名称: string, pts: [number, number][]): World["edges"][number] => ({ type: "river", 名称, pts, widthM: 120, ws: pts.map(() => 120), mz: pts.map(() => 9), gen: true } as World["edges"][number]);
    const half = DIA / kmPerDeg(META) / 2, x = ev2.lon - (half - 0.1 / kmPerDeg(META)) / cosc2, edgy = river("贴边", [[x, ev2.lat - 2 * half], [x, ev2.lat], [x, ev2.lat + 2 * half]]);   // 离西图廓 0.1 km
    for (const extra of [[edgy, ...rivEdges], [edgy]]) {   // 有没有别的河走成都一样
      const w = createTacticalWorld({ ...src2, edges: extra }, ev2, DIA, { today: "2026-12-24", meso: R, snap: { field: field2, grid, wsurf } });
      assert.ok(!w.edges.some(e => e.名称 === "贴边") && w.edges.every(e => !e.mz), "贴着图边的那条还在，或有河带着曲流强度");
    }
    /* 海岸那张上找一片离岸最远的水，河的两头都在里面 */
    let best = -1, far = 0;
    for (let r = 40; r < cg.rows - 40; r += 10) for (let c = 40; c < cg.cols - 40; c += 10) {
      let k = 0; while (k < 40 && [[k, 0], [-k, 0], [0, k], [0, -k]].every(([dx, dy]) => cw[(r + dy) * cg.cols + c + dx])) k++;
      if (k > far) { far = k; best = r * cg.cols + c; }
    }
    const [lon, lat] = posOf(best), d = 5 * cg.step;
    const sea = createTacticalWorld({ ...src, edges: [river("水里", [[lon - d, lat], [lon, lat], [lon + d, lat]])] }, ev, DIA, { today: "2026-12-24", meso: R, snap: { field, grid, wsurf } });
    assert.ok(far > 25 && sea.edges.length === 1 && !sea.edges[0].mz && sea.edges[0].pts!.length === 3, `离岸 ${far} 格：${JSON.stringify(sea.edges)}`);
  });
  it("重走出来的河离母图那条不远：图幅里的每一点到原折线不过走廊的宽度（汇进干流的支流多一段接到干流的路）", () => {
    const orig = rivEdges.map(e => along(e.pts!.map(p => [ev2.lon + (p[0] - ev2.lon) * cosc2, p[1]] as [number, number]))).filter(L => L.length);
    let worst = 0;
    for (const e of kidRivers) for (const p of along(e.pts!).filter((_, k) => k % 4 === 0)) {
      let d = Infinity;
      for (const L of orig) for (const o of L) { const v = Math.hypot(p[0] - o[0], p[1] - o[1]); if (v < d) d = v; }
      if (d > worst) worst = d;
    }
    assert.ok(worst * kmd <= 2 * ROUTE_CORRIDOR_KM, `最远 ${(worst * kmd).toFixed(2)} km`);
    assert.ok(kidRivers.some(e => e.pts!.length > rivPick.pts!.length), "折线还是母图那几个点");
  });
  it("屏上的粗格场：沿每条河走，河一直在谷底格里；谷底线逐顶点只降不升，沿画出来的线读格子，回升不过相邻两级的落差", () => {
    const sf2 = snapField(kid.terrainSnap, kg)!, g2 = buildGridCells(kid.meta, [], 0, undefined, sf2), f2 = buildSurface(kid.meta, [], g2, 0).field, w2 = waterMask(g2), U2 = elevUnitM(kid.meta);
    /* 谷底是一级一级往下的台阶：画出来的线偶尔蹭到下游那一级再回来，读数会回升一级，那不是河在上坡 */
    let checked = 0, stepMax = 0;
    for (let q = 0, a = 0; q < sf2.vn!.length; a += sf2.vn![q++]) for (let k = a + 1; k < a + sf2.vn![q]; k++) {
      assert.ok(sf2.vz![k] <= sf2.vz![k - 1] + 1e-3, "谷底线有回升");
      stepMax = Math.max(stepMax, sf2.vz![k - 1] - sf2.vz![k]);
    }
    for (const e of kidRivers) {
      let lo = Infinity, adv = 0;
      for (const p of along(e.pts!)) {
        const i = cellAt(p);
        if (w2[i]) continue;
        assert.ok(sf2.chan![i] < Infinity, "河线压到了谷底之外的格");
        const z = f2[i] * U2;
        if (z - lo > adv) adv = z - lo;
        if (z < lo) lo = z;
        checked++;
      }
      assert.ok(adv < 2 * stepMax + 0.5, `逆坡 ${adv.toFixed(2)} m，相邻两级最大落差 ${stepMax.toFixed(2)} m`);
    }
    assert.ok(checked > 100, `量到 ${checked} 点`);
  });
});
