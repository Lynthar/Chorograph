/* 战场模板（core/battlefield）：独立新建的战术战场按模板生成的地形底稿与河。
   每种模板各生成一张，看的是产物：过得了存档校验、河在谷底且沿程只降、各模板说好的那样东西在图上。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { templateRivers, templateTerrain, tplOf, TPL_NAME, TPL_ORDER } from "../src/core/battlefield.ts";
import { blankTacticalWorld } from "../src/core/tactical.ts";
import { gridGeom } from "../src/core/grid.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { packRiv, snapField, snapOk } from "../src/core/snap.ts";
import { validateWorld } from "../src/core/validate.ts";
import { handleRouteMsg } from "../src/worker/routeProto.ts";
import type { Edge, TerrainSnap, TplKind, World } from "../src/core/types.ts";

const make = (tpl: TplKind, tplSeed: number, diaKm: number): { w: World; snap: TerrainSnap; edges: Edge[] } => {
  const w = blankTacticalWorld({ 名称: "模板", lon: 114, lat: 38, diaKm, battleYear: 1, tpl, tplSeed }, "d"), r = templateTerrain(w.meta, gridGeom(w.meta))!;
  w.terrainSnap = r.snap; w.edges = r.edges;
  return { w, snap: r.snap, edges: r.edges };
};
const VALLEY = make("valley", 3, 30), PASS = make("pass", 3, 60), HILLS = make("hills", 3, 30);
const ALL: [string, typeof VALLEY][] = [["河谷", VALLEY], ["山口", PASS], ["丘陵", HILLS]];
/** 一点挨着图廓的哪一边（两格之内）；不挨＝"" */
const sideOf = (w: World, p: [number, number]): string => {
  const g = gridGeom(w.meta), t = 2 * g.step, b = g.bb;
  return p[0] < b.lonMin + t ? "W" : p[0] > b.lonMin + g.cols * g.step - t ? "E" : p[1] < b.latMin + t ? "S" : p[1] > b.latMin + g.rows * g.step - t ? "N" : "";
};
const classesOf = (x: typeof VALLEY): Set<string> => new Set(snapField(x.snap, gridGeom(x.w.meta))!.cells.flat());
const rangeOf = (x: typeof VALLEY): number => { const m = snapField(x.snap, gridGeom(x.w.meta))!.m; let lo = Infinity, hi = -Infinity; for (const v of m) { if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo; };

describe("战场模板：建图那一刻的记号", () => {
  it("给了模板的战术战场：地形初稿记成快照，带模板键与种子，起伏种子同它；不给模板的照旧", () => {
    const m = blankTacticalWorld({ lon: 114, lat: 38, diaKm: 20, battleYear: 1, tpl: "valley", tplSeed: 7 }, "d").meta;
    assert.deepStrictEqual([m.terrain, m.tpl, m.tplSeed, m.reliefSeed, m.genSeed], ["snapshot", "valley", 7, 7, undefined]);
    assert.strictEqual(blankTacticalWorld({ lon: 114, lat: 38, diaKm: 20, battleYear: 1, tpl: "pass" }, "d").meta.tplSeed, 1, "没给种子按 1");
    const plain = blankTacticalWorld({ lon: 114, lat: 38, diaKm: 20, battleYear: 1 }, "d").meta;
    assert.ok(plain.terrain === "plain" && !("tpl" in plain) && !("tplSeed" in plain));
  });
  it("模板键来自存档：清单之外的值与原型链上的键都当没有，这样的图不生成底稿", () => {
    assert.deepStrictEqual(TPL_ORDER.map(k => typeof TPL_NAME[k]), ["string", "string", "string"]);
    for (const bad of ["toString", "__proto__", "coast", "", 3, null]) {
      const m = { ...VALLEY.w.meta, tpl: bad as TplKind };
      assert.strictEqual(tplOf(m), null);
      assert.strictEqual(templateTerrain(m, gridGeom(m)), null);
    }
    assert.strictEqual(templateTerrain({ ...VALLEY.w.meta, terrain: "plain" }, gridGeom(VALLEY.w.meta)), null, "地形初稿不是快照的图不生成");
  });
});

describe("战场模板：产物", () => {
  for (const [name, x] of ALL) {
    it(`${name}：底稿过得了检查，整张图过得了存档校验且没有提示`, () => {
      assert.ok(snapOk(x.snap) && x.snap.v === 3);
      const v = validateWorld(JSON.parse(JSON.stringify(x.w)));
      assert.ok(v.ok && v.warnings.length === 0, JSON.stringify([v.fatal, v.warnings]).slice(0, 300));
    });
    it(`${name}：有河；河是普通的河流连线，逐点带水面宽；河一直在谷底格里，谷底线沿程只降不升`, () => {
      assert.ok(x.edges.length >= 1);
      const g = gridGeom(x.w.meta), f = snapField(x.snap, g)!;
      for (const e of x.edges) {
        assert.ok(e.type === "river" && e.pts!.length >= 2 && e.ws!.length === e.pts!.length && e.ws!.every(v => v >= 1) && !e.gen && !e.mz);
        for (const p of e.pts!) {
          const c = Math.floor((p[0] - g.bb.lonMin) / g.step), r = Math.floor((p[1] - g.bb.latMin) / g.step);
          if (c >= 0 && r >= 0 && c < g.cols && r < g.rows) assert.ok(f.chan![r * g.cols + c] < Infinity, "河线上有一点不在谷底格里");
        }
      }
      let b = 0;
      for (const nv of f.vn!) { for (let q = 1; q < nv; q++) assert.ok(f.vz![b + q] <= f.vz![b + q - 1], "谷底线有回升"); b += nv; }
    });
  }
  it("河谷：最宽的那条河从图的一边进、另一边出，带着图外的来水（宽两百米以上）", () => {
    const main = VALLEY.edges.reduce((a, e) => (Math.max(...e.ws!) > Math.max(...a.ws!) ? e : a));
    const s0 = sideOf(VALLEY.w, main.pts![0]), s1 = sideOf(VALLEY.w, main.pts![main.pts!.length - 1]);
    assert.ok(s0 && s1 && s0 !== s1, `两头在「${s0}」「${s1}」`);
    assert.ok(Math.max(...main.ws!) >= 200);
  });
  it("山口：图上有山地，高差八百米以上；水分往山岭两侧，有河从相对的两条边流出去", () => {
    assert.ok(classesOf(PASS).has("mountain") && rangeOf(PASS) >= 800, `高差 ${rangeOf(PASS).toFixed(0)}`);
    const out = new Set(PASS.edges.map(e => sideOf(PASS.w, e.pts![e.pts!.length - 1])));
    assert.ok((out.has("W") && out.has("E")) || (out.has("S") && out.has("N")), [...out].join());
  });
  it("山口：河两侧的山坡没有被刻谷削平——带河道的展开比不带的最多低一百五十米", () => {
    const g = gridGeom(PASS.w.meta), f = snapField(PASS.snap, g)!, bare = { ...PASS.snap };
    delete bare.riv;
    const f0 = snapField(bare, g)!;
    let cut = 0;
    for (let i = 0; i < f.m.length; i++) cut = Math.max(cut, f0.m[i] - f.m[i]);
    assert.ok(cut < 150, `最深削了 ${cut.toFixed(0)} m`);
    assert.ok(PASS.snap.riv!.slope > HILLS.snap.riv!.slope, "山高的模板谷坡给得陡");
  });
  it("丘陵：没有山地，全图高差不过四百米", () => {
    assert.ok([...classesOf(HILLS)].every(t => t === "plain" || t.startsWith("hill")), [...classesOf(HILLS)].join());
    assert.ok(rangeOf(HILLS) < 400);
  });
  it("同一份输入出同一份结果（Worker 协议的 tpl 单走的也是这一份）；换一颗种子是另一片地形", () => {
    const again = handleRouteMsg({}, { t: "tpl", id: 5, meta: VALLEY.w.meta, geom: gridGeom(VALLEY.w.meta) });
    assert.deepStrictEqual(again, { t: "tpl", id: 5, snap: VALLEY.snap, edges: VALLEY.edges });
    assert.notStrictEqual(make("valley", 4, 30).snap.h, VALLEY.snap.h);
    assert.deepStrictEqual(handleRouteMsg({}, { t: "tpl", id: 6, meta: { ...VALLEY.w.meta, tpl: undefined }, geom: gridGeom(VALLEY.w.meta) }), { t: "tpl", id: 6, snap: null, edges: [] });
  });
  it("存过又打开的图上，模板带来的河一条不少地认得出；挪过、反过、改过宽、添了字段的都算改过，自己画的不算", () => {
    for (const [name, x] of ALL) {
      const w = normalizeWorld(JSON.parse(JSON.stringify(x.w)));
      assert.ok(w.edges.length === x.edges.length && w.edges.every(e => templateRivers(w).has(e)), name);
    }
    const saved = JSON.stringify(PASS.w), wide = VALLEY.edges.findIndex(e => e.ws!.some(v => v > 310));
    const change: [string, World, number, (e: Edge) => void][] = ([
      ["挪了一点", 0, e => { e.pts![1][0] += 1e-5; }], ["掉了个头", 1, e => { e.pts!.reverse(); e.ws!.reverse(); }], ["整条改成一个宽", 2, e => { delete e.ws; e.widthM = 80; }],
      ["起了名", 3, e => { e.名称 = "沙河"; }], ["加了时段", 4, e => { e.since = 2; }], ["调了曲流", 5, e => { e.mz = e.pts!.map(() => 1); }], ["记了可靠性", 6, e => { e.certainty = "legend"; }]
    ] as [string, number, (e: Edge) => void][]).map(([n, k, f]) => [n, JSON.parse(saved) as World, k, f]);
    change.push(["宽河的逐点宽翻倍", JSON.parse(JSON.stringify(VALLEY.w)), wide, e => { e.ws = e.ws!.map(v => 2 * v); }]);
    for (const [name, w, k, f] of change) {
      f(w.edges[k]);
      w.edges.push({ type: "river", pts: [[114, 38], [114.01, 38]], ws: [9, 9] });
      const got = templateRivers(w);
      assert.deepStrictEqual(w.edges.filter(e => !got.has(e)), [w.edges[k], w.edges[w.edges.length - 1]], name);
    }
  });
  it("没有模板键的图（从母图生成的）与底稿坏了的图：一条也不认", () => {
    const w = JSON.parse(JSON.stringify(VALLEY.w)) as World, bad = JSON.parse(JSON.stringify(VALLEY.w)) as World;
    delete w.meta.tpl;
    bad.terrainSnap!.riv!.d = "";
    assert.deepStrictEqual([templateRivers(w).size, templateRivers(bad).size, templateRivers({ ...w, terrainSnap: undefined }).size], [0, 0, 0]);
  });
  it("谷坡随快照存：打包河道时给的谷坡原样进存档，不给就是母图快照的那个数", () => {
    const one = [Float32Array.of(0, 0, 10, 150, 1, 0, 9, 150)];
    assert.strictEqual(packRiv(one, 100, 0.5).slope, 0.5);
    assert.strictEqual(packRiv(one, 100).slope, 0.15);
  });
});
