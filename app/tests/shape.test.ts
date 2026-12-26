/* 照描述摆地形（cli/shape）：峰高、河、关口、湖与岛都落在写的地方；重跑只换地形；写错的描述一次说全 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { SHAPE_KEYS } from "../cli/keys.ts";
import { asset } from "../cli/assets.ts";
import { shapeWorld, type Pt, type ShapeMade, type ShapeSpec } from "../cli/shape.ts";
import { checkShape, gapReport } from "../cli/shapefile.ts";
import { lintScene } from "../cli/lint.ts";
import { cellOf, heightM, isWater, openWorld, sceneAt, spotOf, type Scene } from "../cli/scene.ts";
import { bedDepth } from "../src/core/elev.ts";
import { effortRoute } from "../src/core/route.ts";
import { blankWorld } from "../src/core/world.ts";
import { blankTacticalWorld } from "../src/core/tactical.ts";
import type { World } from "../src/core/types.ts";

const DEMO = JSON.parse(asset("shape.json")) as ShapeSpec;
const flat = (bbox = { lonMin: 0, lonMax: 16, latMin: 0, latMax: 11 }): World => blankWorld({ 名称: "t", worldModel: "flat", kmPerDeg: 100, terrain: "plain", bbox }, "2026-01-01");
const build = (w: World, s: ShapeSpec): { w: World; made: ShapeMade; s: Scene } => { const made = shapeWorld(w, s), m = openWorld(structuredClone(w)); return { w, made, s: sceneAt(m, 0, true) }; };
const water = (s: Scene, p: Pt): boolean => { const c = cellOf(s.g, p[0], p[1])!; return isWater(s.g.cells[c[0]][c[1]]); };
const demo = build(flat(), DEMO);

describe("照描述摆地形：样例那一份", () => {
  it("每座山的最高处恰是写的峰高，屏上读到的也是；落在写的走向上", () => {
    const want = [...DEMO.mountains!, ...DEMO.land!.filter(q => q.height)];
    assert.strictEqual(demo.made.mountains.length, want.length);
    demo.made.mountains.forEach((m, i) => {
      assert.ok(Math.abs(m.top - want[i].height!) < 1, `${m.name} ${m.top}`);
      assert.ok(Math.abs(heightM(demo.s, m.at[0], m.at[1]) - want[i].height!) < 2, `${m.name} 屏上 ${heightM(demo.s, m.at[0], m.at[1])}`);
    });
    const [x, y] = demo.made.mountains[0].at;
    assert.ok(x > 0.5 && x < 12 && Math.abs(y - 8.75) < 1, `${x},${y}`);
    assert.ok(heightM(demo.s, 7, 4.5) < 400, "山外是平地");
  });
  it("河从写的源头流到海或另一条河，河床一路不升，检查一条提醒都没有", () => {
    assert.deepStrictEqual(demo.made.rivers.map(r => r.end), ["海", "界河"]);
    for (const e of demo.w.edges) {
      const h = e.pts!.filter(p => !water(demo.s, p as Pt)).map(p => heightM(demo.s, p[0], p[1]));
      let lo = Infinity, up = 0;
      for (const v of h) { up = Math.max(up, v - lo); lo = Math.min(lo, v); }
      assert.ok(up < 25 && h[0] - h[h.length - 1] > 300, `${e.名称} 回升 ${up.toFixed(0)}，落差 ${(h[0] - h[h.length - 1]).toFixed(0)}`);
      assert.strictEqual(e.ws!.length, e.pts!.length);
      assert.ok(e.ws![0] < e.ws![e.ws!.length - 1] / 2 && e.ws![e.ws!.length - 1] === e.widthM);
    }
    assert.ok(water(demo.s, demo.made.rivers[0].at));
    assert.deepStrictEqual(lintScene(demo.s).filter(f => f.level !== "note"), []);
  });
  it("关口底下是平地、比两边低得多，附近的路从它过；报告数得出几处真的走关口", () => {
    const g = demo.made.gaps[0], [r, c] = cellOf(demo.s.g, g.at[0], g.at[1])!;
    assert.strictEqual(demo.s.g.cells[r][c], "plain");
    assert.ok(Math.hypot(g.at[0] - 6.6, g.at[1] - 8.6) < 1e-9, "通道恰好穿过写的那一点");
    const at = heightM(demo.s, g.at[0], g.at[1]);
    assert.ok(at < 1200 && heightM(demo.s, g.at[0] - 0.6, g.at[1]) > at + 500 && heightM(demo.s, g.at[0] + 0.6, g.at[1]) > at + 500, `垭口 ${at}`);
    const go = effortRoute({ ...demo.w.meta, marchVer: 3 }, demo.s.g, undefined, [g.at[0] + 0.3, 7], [g.at[0] + 0.3, 10], "land");
    assert.ok(go.path.some(p => Math.hypot(p[0] - g.at[0], p[1] - g.at[1]) < 0.2), "没走关口");
    const said = gapReport(demo.s, demo.made.gaps);
    assert.ok(said.length === 1 && /北岭：沿山取 \d 处.*「鹿门关」/.test(said[0]), said.join());
  });
  it("湖、岛、沙漠、海各在其位；带名称的都有标注", () => {
    const type = (p: Pt): string => { const c = cellOf(demo.s.g, p[0], p[1])!; return demo.s.g.cells[c[0]][c[1]]; };
    assert.deepStrictEqual([type([7.9, 2.6]), type([15.1, 3.4]) !== "water", type([3, 2]), type([15.5, 8])], ["water", true, "plain/desert", "water"]);
    assert.deepStrictEqual(demo.w.nodes.map(n => n.名称).sort(), ["北岭", "白水", "界河", "西沙", "镜湖"].sort());
  });
});

describe("重跑与换种子", () => {
  it("同一份描述两次逐字相同；换种子细部变、峰高不变", () => {
    const again = build(flat(), DEMO), other = build(flat(), { ...DEMO, seed: 5 });
    assert.deepStrictEqual(again.w, demo.w);
    assert.notStrictEqual(other.w.terrainSnap!.h, demo.w.terrainSnap!.h);
    assert.ok(Math.abs(other.made.mountains[0].top - 3200) < 1);
  });
  it("改了描述再跑：只换地形与同名的河，城、疆域、部队、手画的河与挪过的标注都在", () => {
    const w = structuredClone(demo.w);
    w.factions.push({ id: "f", 名称: "甲", paint: [{ runs: { pd: 0.1, d: [1, 1, 5] } }] }); w.nodes.push({ id: "c", 名称: "城", type: "city", lon: 7, lat: 4 });
    w.edges.push({ type: "river", 名称: "小溪", pts: [[1, 5], [2, 5]] }); w.units = [{ id: "u", 名称: "队", kind: "linf", track: [{ t: 0, lon: 5, lat: 5 }] }];
    w.edges[0].note = "留着"; const lab = w.nodes.find(n => n.名称 === "北岭")!; lab.lon = 4.4;
    const keep = structuredClone({ f: w.factions, n: w.nodes, u: w.units });
    shapeWorld(w, { ...DEMO, mountains: DEMO.mountains!.slice(0, 1), rivers: [{ ...DEMO.rivers![0], widthM: 900 }, DEMO.rivers![1]] });
    assert.deepStrictEqual({ f: w.factions, n: w.nodes, u: w.units }, keep);
    assert.deepStrictEqual(w.edges.map(e => [e.名称, e.widthM, e.note]), [["界河", 900, "留着"], ["白水", 260, undefined], ["小溪", undefined, undefined]]);
  });
});

describe("尺度与坐标", () => {
  it("球面上高纬的圆也是写的那么大", () => {
    const w = blankWorld({ 名称: "t", worldModel: "sphere", planetRadiusKm: 6371, terrain: "plain", bbox: { lonMin: 0, lonMax: 60, latMin: 45, latMax: 75 } }, "2026-01-01"), { s } = build(w, { land: [{ at: [30, 62], km: 1200 }], rough: 0 });
    let km2 = 0, x0 = Infinity, x1 = -Infinity;
    s.g.cells.forEach((row, r) => row.forEach((t, c) => { if (isWater(t)) return; const lat = 45 + (r + 0.5) * s.g.step; km2 += (s.g.step * 111.19) ** 2 * Math.cos(lat * Math.PI / 180); x0 = Math.min(x0, c); x1 = Math.max(x1, c); }));
    assert.ok(Math.abs(km2 / (Math.PI * 600 ** 2) - 1) < 0.04, `${Math.round(km2)} km²`);
    assert.ok((x1 - x0) * s.g.step > 20, "东西按纬度放宽");
  });
  it("经度压过的战术图：描述里写真实经纬，东西落在真实的位置", () => {
    const w = blankTacticalWorld({ 名称: "t", lon: 116.8, lat: 40, diaKm: 60, battleYear: 383, lonRef: true }, "2026-01-01");
    const { s, made } = build(w, { plain: 30, lakes: [{ 名称: "湖", at: [117.05, 40.1], km: 6, level: 28 }], mountains: [{ line: [[116.5, 39.9], [116.7, 39.85]], width: 5, height: 300 }], rivers: [{ 名称: "河", line: [[116.7, 40.2], [116.9, 40.15], [117.02, 40.1]] }] });
    const p = spotOf(s.w, "117.05,40.1"), q = spotOf(s.w, "116.6,39.87"), c = cellOf(s.g, p.lon, p.lat)!;
    assert.ok(water(s, [p.lon, p.lat]));
    assert.ok(Math.abs(s.s.wsurf![c[0] * s.g.cols + c[1]] * s.U - 28) < 1.5, "湖面");
    assert.ok(heightM(s, q.lon, q.lat) > 100, `山 ${heightM(s, q.lon, q.lat)}`);
    assert.deepStrictEqual([made.rivers[0].end, made.mountains.length], ["湖", 1]);
  });
  it("河的末端差一点到海或湖会接上；越过另一条河就在那里汇入", () => {
    const { made, w } = build(flat(), { sea: [{ poly: [[12, -1], [17, -1], [17, 12], [12, 12]] }], rough: 0, lakes: [{ 名称: "湖", at: [4, 9], km: 80 }],
      rivers: [{ 名称: "甲", line: [[2, 5], [11.8, 5.2]] }, { 名称: "乙", line: [[6, 9], [6.4, 7], [7, 3]] }, { 名称: "丙", line: [[4.45, 9], [8, 9.2], [13, 9]] }] });
    assert.deepStrictEqual(made.rivers.map(r => r.end), ["海", "甲", "海"]);
    assert.ok(made.rivers[1].at[1] > 4.9, `乙停在 ${made.rivers[1].at}`);
    const c = w.edges.find(e => e.名称 === "丙")!.pts![0];
    assert.ok(Math.hypot(c[0] - 4, c[1] - 9) < 0.42, `丙的源头 ${c}`);
  });
});

describe("海有多深", () => {
  const strait: ShapeSpec = { land: [{ poly: [[0, 0], [16, 0], [16, 4], [0, 4]] }, { poly: [[0, 7], [16, 7], [16, 11], [0, 11]] }], rough: 0.5, seabed: [{ poly: [[4, 3], [12, 3], [12, 8], [4, 8]], depth: 12 }, { line: [[3, 5.2], [8, 6], [13, 5.2]], width: 30, depth: 100 }] };
  const depth = (s: Scene, p: Pt): number => { const [r, c] = cellOf(s.g, p[0], p[1])!; return bedDepth(s.w.meta, [], s.g, 0)![r * s.g.cols + c]; };
  it("写多深就是多深，后写的盖先写的；水道从写的每一点底下过；岸线一格不动", () => {
    const { s, made } = build(flat(), strait), bare = build(flat(), { ...strait, seabed: undefined }).s;
    for (const p of [[5, 5.52], [8, 6], [11, 5.52]] as Pt[]) assert.ok(Math.abs(depth(s, p) - 100) < 0.1, `水道 ${p}：${depth(s, p)}`);
    for (const p of [[8, 5], [6, 6.4], [10, 6.4]] as Pt[]) assert.ok(Math.abs(depth(s, p) - 12) < 0.1, `礁滩 ${p}：${depth(s, p)}`);
    assert.strictEqual(depth(s, [1, 5.5]), depth(bare, [1, 5.5]), "圈外照旧");
    assert.deepStrictEqual(s.g.cells.map(r => r.map(isWater)), bare.g.cells.map(r => r.map(isWater)));
    assert.deepStrictEqual(made.notes, []);
  });
  it("圈在陆地上的不挖海，说一声；缺水深、水深写成负的都当场说", () => {
    const { s, made } = build(flat(), { ...strait, seabed: [{ at: [8, 2], km: 60, depth: 50 }] });
    assert.ok(!water(s, [8, 2]));
    assert.match(made.notes.join(), /seabed\[0\] 没圈到海/);
    assert.throws(() => checkShape({ seabed: [{ line: [[1, 1], [2, 2]] }, { at: [1, 1], km: 5, depth: -3 }, { depth: 5 }] }), (e: Error) => ["seabed[0]：缺 depth", "seabed[1].depth：要大于 0", "seabed[2]：缺 line"].every(x => e.message.includes(x)) || assert.fail(e.message));
  });
});

describe("写错的描述", () => {
  it("一次把毛病说全：不认得的键、坐标写成数、缺峰高、地面写错", () => {
    const bad = { ranges: [], mountains: [{ line: [[1, 2], [3]], peak: 3000 }, { height: 100 }], areas: [{ at: [1, 1], km: 50, cover: "sand" }, { at: [1, 1], km: -5, height: 3 }], rivers: [{ line: [[1, 1], [2, 2]] }], rough: 4 };
    assert.throws(() => checkShape(bad), (e: Error) => ["ranges：不认得的键，是不是想写「mountains」", "mountains[0].line：要写成", "mountains[0].peak：不认得的键，是不是想写「height」", "mountains[0]：缺 height", "mountains[1]：缺 line", `areas[0].cover："sand" 不认得`,
      "areas[1].km：要大于 0", "rivers[0]：缺 名称", "rough：在 0 到 1 之间"].every(x => e.message.includes(x)) || assert.fail(e.message));
    assert.strictEqual(checkShape(DEMO), DEMO);
  });
  it("说得通却做不出来的，当场说为什么", () => {
    const w = (): World => flat(), river = (line: Pt[], more = {}): ShapeSpec => ({ sea: [{ poly: [[12, -1], [17, -1], [17, 12], [12, 12]] }], rivers: [{ 名称: "甲", line, ...more }] });
    assert.throws(() => shapeWorld(w(), river([[2, 5], [6, 5]])), /末端没有归宿/);
    assert.throws(() => shapeWorld(w(), river([[52, 5], [56, 5]])), /整条在图外/);
    assert.throws(() => shapeWorld(w(), river([[2, 5], [13, 5]], { source: -3 })), /源头/);
    assert.throws(() => shapeWorld(w(), { mountains: [{ line: [[2, 8], [10, 8]], height: 2000, gaps: [{ at: [6, 3] }] }] }), /不在山上/);
    assert.throws(() => shapeWorld(w(), { land: [{ at: [40, 40], km: 100 }] }), /一格陆地都没有/);
    assert.throws(() => shapeWorld(w(), { lakes: [{ at: [5, 5], km: 1 }] }), /比一格还小/);
  });
  it("键表与 cli/shape.ts 的声明逐键一致", () => {
    const src = ts.createSourceFile("s.ts", readFileSync(path.join(import.meta.dirname, "../cli/shape.ts"), "utf8"), ts.ScriptTarget.ES2022, true), decl = new Map<string, string[]>();
    src.forEachChild(n => { if (ts.isInterfaceDeclaration(n)) decl.set(n.name.text, [...(n.heritageClauses || []).flatMap(h => h.types.flatMap(t => decl.get(t.expression.getText())!)), ...n.members.map(m => (m.name as ts.Identifier).text)]); });
    const same = { shape: "ShapeSpec", shapeMountain: "MountainSpec", shapeGap: "GapSpec", shapeArea: "AreaSpec", shapeRiver: "RiverSpec", shapeLake: "LakeSpec", shapeSea: "Place", shapeSeabed: "SeabedSpec" } as const;
    for (const [k, t] of Object.entries(same)) assert.deepStrictEqual(Object.keys(SHAPE_KEYS[k as keyof typeof same]).sort(), decl.get(t)!.slice().sort(), k);
  });
});
