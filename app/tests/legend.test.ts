/* 屏上的图例：条目只来自这一刻图上真有的东西，图样由画图的那几支函数画。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { legendItems, legendRows } from "../src/render/legend.ts";
import { drawNodes } from "../src/render/nodes.ts";
import { createLabelField } from "../src/render/labels.ts";
import { pickNode } from "../src/render/pick.ts";
import type { Camera } from "../src/core/projection.ts";
import type { Meta, World, WorldNode } from "../src/core/types.ts";
import type { SightRes } from "../src/worker/routeProto.ts";

const tac = { worldModel: "flat", kmPerDeg: 111, mapKind: "tactical", bbox: { lonMin: -1, lonMax: 1, latMin: -1, latMax: 1 } } as Meta;
const world = (o: object, meta: Meta = tac): World => ({ meta, factions: [{ id: "f", 名称: "红", color: "#cc3333" }], nodes: [], edges: [], decor: [], units: [], terrainOverrides: [], ...o }) as unknown as World;
/** 认得出每一笔的画布：记下描了几笔、填了几笔、写了什么字 */
function recorder(): { ctx: CanvasRenderingContext2D; strokes: number[]; n: () => number; texts: string[] } {
  const strokes: number[] = [], texts: string[] = []; let k = 0;
  const own: Record<string, unknown> = { globalAlpha: 1, measureText: (s: string) => ({ width: s.length * 10 }), stroke: () => { k++; }, fill: () => { k++; }, fillRect: () => { k++; }, fillText: (s: string) => { k++; texts.push(s); } };
  const ctx = new Proxy(own, { get: (t, p) => p in t ? t[p as string] : () => undefined, set: (t, p, v) => { t[p as string] = v; return true; } });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes, n: () => k, texts };
}
const labels = (w: World, T: number, layers: Record<string, boolean> = {}, seen = {}): string[] => legendRows(legendItems(w, T, layers, w.meta, seen), true).map(r => r.label);

describe("屏上图例的条目", () => {
  const full = world({
    nodes: [{ id: "a", type: "capital", lon: 0, lat: 0 }, { id: "b", type: "ford", lon: 0, lat: 0, since: 5, radiusKm: 3 }, { id: "t", type: "label", 名称: "字", lon: 0, lat: 0 },
      { id: "e", type: "event", year: 1, lon: 0, lat: 0, tacmap: { id: "m" }, ops: [{ kind: "attack", pts: [[0, 0], [1, 1]] }] }],
    edges: [{ type: "rail", pts: [[0, 0], [1, 1]] }, { type: "wall", pts: [[0, 0], [1, 1]], since: 5 }],
    ops: [{ kind: "supply", pts: [[0, 0], [1, 1]], since: 5 }, { kind: "fire", pts: [[0, 0], [1, 1]] }],
    units: [{ id: "u", kind: "rng", range: 2, vision: 9, track: [{ t: 0, lon: 0, lat: 0, facing: 90 }] }]
  });
  it("地点类型、线型、作战线、圈都只列这一刻在场的", () => {
    const at0 = legendItems(full, 0, {}, tac);
    assert.deepEqual(at0.nodeTypes, ["capital", "event"], "标注自己就是字，不列");
    assert.deepEqual(at0.edges, ["rail"]);
    assert.deepEqual(at0.ops, ["fire"], "事件点上的线要到事件那天");
    assert.deepEqual(at0.rings, ["fire", "vision"]);
    assert.equal(at0.nodeRange, false);
    const at5 = legendItems(full, 5, {}, tac);
    assert.deepEqual(at5.nodeTypes, ["capital", "ford", "event"]);
    assert.deepEqual([at5.edges, at5.ops, at5.nodeRange], [["rail", "wall"], ["supply", "fire"], true]);
    assert.deepEqual(legendItems(full, 1, {}, tac).ops, ["attack", "fire"]);
  });
  it("关掉的层不列；火力与视野只在战术图上有，雷达只在现代图上有", () => {
    const off = legendItems(full, 5, { nodes: false, rail: false, arrows: false, ranges: false, range: false }, tac);
    assert.deepEqual([off.nodeTypes, off.edges, off.ops, off.rings, off.nodeRange, off.tacEv], [[], ["wall"], [], ["vision"], false, false]);
    assert.deepEqual(legendItems(full, 5, { events: false }, tac).nodeTypes, ["capital", "ford"]);
    const strat = world({ units: full.units }, { worldModel: "flat" } as Meta);
    assert.deepEqual(legendItems(strat, 0, {}, strat.meta).rings, []);
    const radar = world({ units: [{ id: "u", kind: "maa", radar: 30, track: [{ t: 0, lon: 0, lat: 0 }] }] });
    assert.deepEqual(legendItems(radar, 0, {}, tac).rings, []);
    assert.deepEqual(legendItems(radar, 0, {}, { ...tac, period: "modern" }).rings, ["radar"]);
  });
  it("火力写成 0 的、没有投射能力的兵种不算有火力圈；地点的圈同算", () => {
    const u = (o: object) => world({ units: [{ id: "u", kind: "rng", track: [{ t: 0, lon: 0, lat: 0 }], ...o }] });
    assert.deepEqual(legendItems(u({ range: 0 }), 0, {}, tac).rings, []);
    assert.deepEqual(legendItems(u({ range: 5, kind: "lcav" }), 0, {}, tac).rings, []);
    assert.deepEqual(legendItems(world({ nodes: [{ id: "a", type: "fortress", lon: 0, lat: 0, ranges: [{ km: 3 }], vision: 8 }] }), 0, {}, tac).rings, ["fire", "vision"]);
  });
  it("探测圈只在真有飞机被看见时列", () => {
    const see = (seen: boolean) => new Map([["u", [{ owner: "unit", id: "x", ring: "radar", hit: { inRange: true, seen } } as unknown as SightRes]]]);
    assert.equal(legendItems(full, 0, {}, tac, { detect: see(true) }).detect, true);
    assert.equal(legendItems(full, 0, {}, tac, { detect: see(false) }).detect, false);
    assert.equal(legendItems(full, 0, { units: false }, tac, { detect: see(true) }).detect, false);
  });
  it("没涂疆域的派系：据点围出的是实线，影响范围是虚线", () => {
    const w = (f: object) => world({ factions: [{ id: "f", color: "#c33", ...f }], nodes: [{ id: "a", type: "city", faction: "f", lon: 0, lat: 0 }] });
    assert.deepEqual(legendItems(w({}), 0, {}, tac).guess, ["hull"]);
    assert.deepEqual(legendItems(w({ territory: ["a"] }), 0, {}, tac).guess, ["reach"]);
    assert.deepEqual(legendItems(w({ paint: [{ cells: [[0, 0]] }] }), 0, {}, tac).guess, []);
    assert.deepEqual(legendItems(w({}), 0, { politics: false }, tac).guess, []);
  });
  it("部队记号的读法四样都有：形状、填充、深浅、角上的图标；朝向无从可取时不提箭头", () => {
    const row = labels(full, 0);
    for (const k of ["形状", "填充", "深浅", "箭头"]) assert.ok(row.some(t => t.startsWith(k)), `缺「${k}」：${row.join(" / ")}`);
    const still = world({ units: [{ id: "u", kind: "rng", track: [{ t: 0, lon: 0, lat: 0, st: "hold" }] }] });
    const r2 = labels(still, 0);
    assert.ok(r2.includes("防御") && !r2.some(t => t.startsWith("箭头")));
    assert.ok(!labels(world({}), 0).some(t => t.startsWith("填充")), "没有部队就不讲部队");
  });
  it("可靠性三档：图上有推断或传说时才讲，并说清实线是确证", () => {
    const w = world({ edges: [{ type: "road", pts: [[0, 0], [1, 1]], certainty: "legend" }] });
    const rows = labels(w, 0);
    assert.ok(rows.includes("确证") && rows.includes("传说") && !rows.includes("推断"));
    assert.ok(!labels(full, 0).includes("确证"));
  });
  it("空图什么都不列；等高线与高点按层与有没有来", () => {
    assert.deepEqual(labels(world({ factions: [] }), 0, { contour: false }), []);
    assert.equal(labels(world({ factions: [] }), 0, { contour: true, terrain: true }).length, 1);
    assert.equal(labels(world({ factions: [] }), 0, { contour: true, terrain: false }).length, 0);
    assert.equal(labels(world({ factions: [] }), 0, { contour: false }, { peaks: true }).length, 1);
  });
  it("每一行都画得出图样，行号互不相同", () => {
    const rows = legendRows(legendItems(full, 5, { contour: true }, tac, { peaks: true }), true);
    assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
    for (const r of rows) { const c = recorder(); r.draw(c.ctx, 0, 0); assert.ok(c.n() > 0, r.label); }
  });
  it("出图的那份不多出条目：只有派系、部队读法、战场记号与可靠性", () => {
    assert.deepEqual(legendRows(legendItems(full, 5, {}, tac), false).map(r => r.label), ["红", "填充：兵力（当前 ÷ 满编）", "深浅：士气"]);
  });
});

describe("事件点已有战术图的角标", () => {
  const cam: Camera = { lon0: 0, lat0: 0, degPerPx: 0.001, w: 800, h: 600, flat: true };
  const ev = (o: object) => world({ nodes: [{ id: "e", type: "event", year: 1, lon: 0, lat: 0, ...o }] }, {} as Meta);
  /** 事件点附近画到的最远处（离锚点多少 px），与笔数 */
  const reach = (w: World): { n: number; far: number } => {
    let n = 0, far = 0;
    const own: Record<string, unknown> = { globalAlpha: 1, measureText: () => ({ width: 0 }), rect: (x: number, y: number, a: number, b: number) => { for (const [X, Y] of [[x, y], [x + a, y + b], [x, y + b], [x + a, y]]) far = Math.max(far, Math.hypot(X - 400, Y - 300)); }, fill: () => { n++; }, stroke: () => { n++; } };
    const ctx = new Proxy(own, { get: (t, p) => p in t ? t[p as string] : () => undefined, set: (t, p, v) => { t[p as string] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    drawNodes(ctx, cam, w.meta, w, 0, { editing: true }, new Set(), () => "#333", createLabelField());
    return { n, far };
  };
  it("有战术图的事件点多画一个角标，别的不画", () => {
    const base = reach(ev({})).n;
    assert.ok(reach(ev({ tacmap: { id: "m" } })).n > base);
    assert.equal(reach(ev({ type: "city", tacmap: { id: "m" } })).n, reach(ev({ type: "city" })).n);
  });
  it("角标整个落在事件点点得中的范围里", () => {
    const w = ev({ tacmap: { file: "x.json" } }), { far } = reach(w);
    assert.ok(far > 5, "量到了角标");
    const k = far / Math.SQRT2;
    assert.equal((pickNode(cam, w.meta, w, 0, 400 + k, 300 + k, { editing: true, measure: null }) as WorldNode | null)?.id, "e", `最远 ${far.toFixed(1)} px`);
  });
  it("图例按它在不在图上列", () => {
    assert.equal(legendItems(ev({ tacmap: { id: "m" } }), 0, {}, {}).tacEv, true);
    assert.equal(legendItems(ev({}), 0, {}, {}).tacEv, false);
  });
});
