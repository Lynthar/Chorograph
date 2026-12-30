/* 母图快照（World.terrainSnap）：存档形态的编解码与展开，以及它在高程场与侵蚀输入里的读法。
   夹具是 8×8 格、1°/格的平面图（粗格上包络与模糊都不起作用）：一片平原、右上角四格丘陵、中间一个 2×2 的湖 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, gridGeom, type Grid } from "../src/core/grid.ts";
import { baseElev, buildSurface, elevUnitM, snapDh } from "../src/core/elev.ts";
import { erodeGate, erodeInput } from "../src/core/erode.ts";
import { packSnap, snapField, snapHeights, snapOk } from "../src/core/snap.ts";
import { validateWorld } from "../src/core/validate.ts";
import { createHistory } from "../src/app/history.ts";
import { createTacticalWorld } from "../src/core/tactical.ts";
import type { HeightOverride, Meta, TerrainOverride, TerrainSnap, World } from "../src/core/types.ts";

const BB = { lonMin: 0, lonMax: 8, latMin: 0, latMax: 8 };
const M: Meta = { worldModel: "flat", kmPerDeg: 100, terrain: "snapshot", gridN: 8, bbox: BB };
const U = elevUnitM(M), N = 8, at = (c: number, r: number): number => r * N + c;
const NAMES = ["plain", "hill", "water", "water"], SEA = 2, LAKE = 3;
/** 夹具：类别与逐格的基底高程（米）。sea＝最南一行是不是海；low＝湖西岸那一格的样点压到湖面以下 */
function fixture(o: { sea?: boolean; lakeAtEdge?: boolean; low?: boolean } = {}): { snap: TerrainSnap; cls: Uint16Array; hm: Float32Array } {
  const cls = new Uint16Array(N * N), hm = new Float32Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const i = at(c, r), hill = c >= 6 && r >= 6, lake = o.lakeAtEdge ? c >= 6 && r >= 3 && r <= 4 : c >= 3 && c <= 4 && r >= 3 && r <= 4, sea = !!o.sea && r === 0;
    cls[i] = sea ? SEA : lake ? LAKE : hill ? 1 : 0;
    hm[i] = sea ? 0 : lake ? 280 : hill ? 1200 : 300 + 10 * c + 5 * r;
  }
  if (o.low) hm[at(2, 3)] = 250;
  return { snap: packSnap(BB, 1, N, N, NAMES, o.sea ? SEA : -1, cls, 1, N, N, hm), cls, hm };
}
const gridOf = (m: Meta, s: TerrainSnap | undefined, ov: TerrainOverride[] = []): Grid => buildGridCells(m, ov, 0, undefined, snapField(s, gridGeom(m)));
const near = (a: number, b: number, tol: number, msg: string): void => assert.ok(Math.abs(a - b) <= tol, `${msg}：${a} ≠ ${b}`);

describe("母图快照的存档形态（packSnap / snapOk / snapField）", () => {
  it("打包再展开：底稿地类、海与湖、陆格的基底高程都回得来", () => {
    const { snap, hm } = fixture({ sea: true }), f = snapField(snap, gridGeom(M))!;
    assert.ok(snapOk(snap));
    assert.deepStrictEqual([f.cols, f.rows], [N, N]);
    assert.deepStrictEqual([f.cells[0][0], f.cells[1][0], f.cells[3][3], f.cells[7][7]], ["water", "plain", "water", "hill"]);
    assert.deepStrictEqual([f.sea[at(0, 0)], f.sea[at(3, 3)], f.sea[at(0, 1)]], [1, 0, 0], "最南一行是海、湖不是");
    for (const [c, r] of [[0, 1], [5, 5], [7, 7], [1, 6]]) near(f.m[at(c, r)], hm[at(c, r)], 1e-3, `(${c},${r}) 的基底`);
    assert.ok(f.has.every(v => v === 1));
    assert.strictEqual(snapField(snap, gridGeom(M)), f, "同一份快照、同一几何＝同一份展开");
  });
  it("紧凑存法：误差不过半级，没有数据的样点照旧，体积小一大截；坏档拒收", () => {
    const W = 90, H = 70, z = Float32Array.from({ length: W * H }, (_, i) => i % 11 === 3 ? NaN : i === 40 ? -11034.5 : i === 41 ? 8848.86 : 900 * Math.sin(i / 37) * Math.cos((i / W | 0) / 9) - 200);
    const bb = { lonMin: 0, lonMax: W, latMin: 0, latMax: H }, cls = new Uint16Array(W * H), pack = (q?: number): TerrainSnap => ({ ...packSnap(bb, 1, W, H, ["plain", "water"], 1, cls, 1, W, H, z, q), v: 4, src: "import" });
    const a = snapHeights(pack())!, plain = pack();
    assert.strictEqual(plain.q, undefined, "不给 q＝老存法，一个键都不多");
    for (let i = 0; i < z.length; i++) assert.ok(Object.is(a[i], z[i]), "老存法逐位");
    for (const q of [1, 20, 100, 1000]) {
      const s = pack(q), b = snapHeights(s)!;
      assert.ok(snapOk(s) && snapOk(JSON.parse(JSON.stringify(s))));
      for (let i = 0; i < z.length; i++) assert.ok(z[i] !== z[i] ? b[i] !== b[i] : Math.abs(b[i] - z[i]) <= 0.5 / q + 1e-3, `q ${q} 第 ${i} 个：${b[i]} / ${z[i]}`);
    }
    const s = pack(20);
    assert.ok(s.h.length < plain.h.length * 0.6, `${s.h.length} / ${plain.h.length}`);
    for (const bad of [{ q: 0 }, { q: 1.5 }, { q: 1001 }, { q: "20" }, { h: s.h.slice(0, -4) }, { h: s.h + "AAAA" }, { h: "////" + s.h.slice(4) }, { h: "*".repeat(s.h.length) }, { q: undefined }])
      assert.ok(!snapOk({ ...s, ...bad }), JSON.stringify(bad).slice(0, 40));
  });
  it("样点比网格粗时按双三次取：线性坡面上，四个样点都在范围内的格读数落在坡面上（贴边一个样点之内沿用边缘样点，略平）", () => {
    const cls = new Uint16Array(N * N), hm = new Float32Array(16);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) hm[r * 4 + c] = 100 + 40 * (c + 0.5) * 2 + 10 * (r + 0.5) * 2;   // 样点在 2° 格的格心
    const f = snapField(packSnap(BB, 1, N, N, ["plain"], -1, cls, 2, 4, 4, hm), gridGeom(M))!;
    for (const [c, r] of [[3, 3], [3, 4], [4, 3], [4, 4]]) near(f.m[at(c, r)], 100 + 40 * (c + 0.5) + 10 * (r + 0.5), 1e-3, `(${c},${r})`);
    assert.ok(Math.abs(f.m[at(0, 0)] - (100 + 40 * 0.5 + 10 * 0.5)) < 40, "贴边的格偏差不过半个样点的落差");
  });
  it("挨着水的陆格不低于那片水面：样点低于湖面的岸格被钳到湖面之上 2 m", () => {
    const f = snapField(fixture({ low: true }).snap, gridGeom(M))!;
    assert.strictEqual(f.m[at(2, 3)], 282);
    assert.strictEqual(f.m[at(1, 3)], 300 + 10 + 15, "够高的格不动");
  });
  it("网格比快照大：范围外的格是平原、不带高程", () => {
    const big: Meta = { ...M, gridN: 10, bbox: { lonMin: -1, lonMax: 9, latMin: -1, latMax: 9 } };
    const f = snapField(fixture().snap, gridGeom(big))!, g = gridOf(big, fixture().snap);
    assert.deepStrictEqual([f.has[0], f.cells[0][0], f.has[4 * 10 + 4], f.cells[4][4]], [0, "plain", 1, "water"]);
    assert.strictEqual(snapDh(big, g)![0], 0);
  });
  it("坏档当没有：行程总长、样点字节数、尺寸、类号对不上都不展开，校验出声", () => {
    const ok = fixture().snap;
    const bad: TerrainSnap[] = [{ ...ok, runs: ok.runs.slice(2) }, { ...ok, h: ok.h.slice(4) }, { ...ok, cols: 4096 }, { ...ok, runs: [9, N * N] }, { ...ok, sea: 7 }, { ...ok, names: [] }];
    for (const s of bad) { assert.ok(!snapOk(s)); assert.strictEqual(snapField(s, gridGeom(M)), null); }
    const w = (s: unknown): World => ({ meta: { ...M }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], terrainSnap: s as TerrainSnap });
    assert.ok(validateWorld(w(ok)).warnings.every(x => x.path !== "terrainSnap"));
    for (const s of bad) assert.ok(validateWorld(w(s)).fatal.some(x => x.path === "terrainSnap"), "用着它的图不许照开成整幅平原");
    assert.ok(gridOf(M, bad[0]).cells.every(row => row.every(t => t === "plain")), "快照用不了的图整幅平原");
    assert.ok(gridOf(M, undefined).cells.every(row => row.every(t => t === "plain")));
  });
});

describe("母图快照在高程场与侵蚀输入里＝垫在涂改之下的一层高程涂改", () => {
  /** 等价的那张图：空白平原 + 逐格地貌章 + 逐格高程涂改（dh＝快照基底 − 类型基底） */
  function twin(relief: number): { m: Meta; g: Grid; hov: HeightOverride[] } {
    const { cls, hm } = fixture(), m: Meta = { ...M, terrain: "plain", relief }, ov: TerrainOverride[] = [], hov: HeightOverride[] = [];
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) ov.push({ lon: c + 0.5, lat: r + 0.5, t: NAMES[cls[at(c, r)]] });
    const g = buildGridCells(m, ov, 0), rel = buildSurface(m, [], g, 0).field;
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (cls[at(c, r)] !== LAKE) hov.push({ lon: c + 0.5, lat: r + 0.5, dh: hm[at(c, r)] / U - rel[at(c, r)] });
    return { m, g, hov };
  }
  for (const relief of [0, 0.6]) it(`与逐格涂改的那张图逐格相同：高程场、水面、侵蚀输入的涂改栅格（地势起伏 ${relief}）`, () => {
    const m: Meta = { ...M, relief }, g = gridOf(m, fixture().snap), T = twin(relief);
    assert.deepStrictEqual(g.cells, T.g.cells);
    const a = buildSurface(m, [], g, 0), b = buildSurface(T.m, T.hov, T.g, 0);
    for (let i = 0; i < N * N; i++) { near(a.field[i], b.field[i], 2e-6, `场 ${i}`); near(a.wsurf[i], b.wsurf[i], 2e-6, `水面 ${i}`); }
    near(a.field[at(1, 1)] * U, 300 + 10 + 5, 0.01, "陆格读快照的基底");
    assert.ok(erodeGate(m, [], g, 0) && erodeGate(T.m, T.hov, T.g, 0));
    const ia = erodeInput(m, [], g, 0)!, ib = erodeInput(T.m, T.hov, T.g, 0)!;
    for (let i = 0; i < N * N; i++) { near(ia.hovGrid[i], ib.hovGrid[i], 2e-6, `涂改栅格 ${i}`); near(ia.wsurf[i], ib.wsurf[i], 2e-6, `侵蚀的水面 ${i}`); }
  });
  it("用户的高程涂改叠在快照之上", () => {
    const g = gridOf(M, fixture().snap), f0 = buildSurface(M, [], g, 0).field, f1 = buildSurface(M, [{ lon: 1.5, lat: 1.5, dh: 0.05 }], g, 0).field;
    near(f1[at(1, 1)] - f0[at(1, 1)], 0.05, 1e-6, "涂的那一格");
    assert.strictEqual(f1[at(5, 1)], f0[at(5, 1)]);
  });
  it("湖面由岸定：岸格最低处就是湖面；切到图幅边的湖仍是湖，快照里的海钉在 0", () => {
    const g = gridOf(M, fixture({ low: true }).snap), s = buildSurface(M, [], g, 0);
    near(s.wsurf[at(3, 3)] * U, 282, 0.01, "湖面＝被钳过的那格岸");
    const ge = gridOf(M, fixture({ lakeAtEdge: true, sea: true }).snap), se = buildSurface(M, [], ge, 0);
    assert.ok(se.wsurf[at(7, 3)] * U > 300, `贴着东边的湖不是海：水面 ${se.wsurf[at(7, 3)] * U} m`);
    assert.strictEqual(se.wsurf[at(4, 0)], 0, "最南一行是海");
  });
  it("地貌笔把地貌换掉的格不再读快照，回到那种地貌的类型高度；只换生态的格照读", () => {
    const { snap } = fixture(), g0 = gridOf(M, snap), d0 = snapDh(M, g0)!;
    const g1 = gridOf(M, snap, [{ lon: 1.5, lat: 1.5, t: "hill" }, { lon: 5.5, lat: 1.5, t: "plain/forest" }]), d1 = snapDh(M, g1)!;
    assert.strictEqual(d1[at(1, 1)], 0);
    near(buildSurface(M, [], g1, 0).field[at(1, 1)], baseElev(M, g1)[at(1, 1)], 1e-6, "换成丘陵的那格＝丘陵的类型基底");
    assert.ok(d1[at(5, 1)] !== 0 && Math.abs(d1[at(5, 1)] - d0[at(5, 1)]) < 1e-6, "只换生态：照读快照");
    assert.strictEqual(snapDh(M, g0), d0, "按 Grid 记忆");
  });
  it("没有快照的图不挂它、也没有这层增量", () => {
    const m: Meta = { ...M, terrain: "plain" }, g = buildGridCells(m, [], 0);
    assert.strictEqual(g.snap, undefined);
    assert.strictEqual(snapDh(m, g), null);
    assert.ok(!erodeGate(m, [], g, 0), "空白平原、无起伏无涂改：侵蚀门照旧关着");
  });
});

describe("母图快照跟着世界走：撤销栈按引用带着，从快照图再生成战术图沿用同一份", () => {
  const world = (): World => ({ meta: { ...M, 名称: "快照图", mapKind: "tactical" }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], terrainSnap: fixture().snap });
  it("撤销还原出来的是同一个快照对象，栈里不存它的副本；丢掉快照的那一步也撤得回来", () => {
    const h = createHistory(), w = world(), snap = w.terrainSnap!;
    assert.ok(h.push(w));
    w.terrainOverrides.push({ lon: 1.5, lat: 1.5, t: "hill" });
    assert.ok(h.push(w));
    delete w.terrainSnap; w.meta.terrain = "plain";
    const back = h.undo(w)!;
    assert.strictEqual(back.terrainSnap, snap);
    assert.strictEqual(back.meta.terrain, "snapshot");
    assert.ok(h.stats().bytes < 2000, `栈里 ${h.stats().bytes} 字节`);
    assert.strictEqual(h.redo(back)!.terrainSnap, undefined, "重做回到丢掉之后");
    const h2 = createHistory(), w2 = world();
    h2.push(w2);
    assert.strictEqual(h2.revert(w2), null, "没改过：不回滚");
  });
  it("从快照图里的事件再生成一张：底稿是同一个对象，子图范围内照读", () => {
    const src = world(), ev = { id: "e1", 名称: "湖边", type: "event" as const, lon: 4, lat: 4, year: 0 };
    const kid = createTacticalWorld(src, ev, 20, { today: "2026-11-19" });
    assert.strictEqual(kid.meta.terrain, "snapshot");
    assert.strictEqual(kid.terrainSnap, src.terrainSnap);
    const g = buildGridCells(kid.meta, kid.terrainOverrides, 0, undefined, snapField(kid.terrainSnap, gridGeom(kid.meta)));
    assert.ok(g.snap && g.cells.some(row => row.includes("water")), "湖在子图范围里");
  });
});
