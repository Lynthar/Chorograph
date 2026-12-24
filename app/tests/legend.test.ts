/* 屏上的图例：条目只来自这一刻图上真有的东西，图样由画图的那几支函数画。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CELL, legendItems, legendRows } from "../src/render/legend.ts";
import { drawNodes, tacBadgeBox } from "../src/render/nodes.ts";
import { NODE_STYLE } from "../src/core/constants.ts";
import { createLabelField } from "../src/render/labels.ts";
import { drawSpotHeights } from "../src/render/spots.ts";
import { pickNode } from "../src/render/pick.ts";
import type { Camera } from "../src/core/projection.ts";
import type { Meta, World, WorldNode } from "../src/core/types.ts";
import type { SightRes } from "../src/worker/routeProto.ts";
import type { Grid } from "../src/core/grid.ts";
import type { SpotTable } from "../src/core/spots.ts";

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
    nodes: [{ id: "a", type: "capital", faction: "f", lon: 0, lat: 0 }, { id: "b", type: "ford", lon: 0, lat: 0, since: 5, radiusKm: 3 }, { id: "t", type: "label", 名称: "字", lon: 0, lat: 0 },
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

describe("图例里的派系：这一刻图上有它的东西才列", () => {
  const two = (o: object, meta: Meta = tac): World => world({ factions: [{ id: "f", 名称: "红", color: "#cc3333" }, { id: "g", 名称: "蓝", color: "#3333cc" }], ...o }, meta);
  const facs = (w: World, T = 0, layers: Record<string, boolean> = {}): string[] => legendItems(w, T, layers, w.meta).facs.map(f => f.id);
  const city = (o: object) => ({ id: "a", type: "city", lon: 0, lat: 0, ...o }), span = [[0, 0], [1, 1]];
  it("什么都没有的不列，哪怕正在它的存续时段里", () => {
    assert.deepEqual(facs(two({})), []);
    assert.deepEqual(facs(two({ nodes: [city({})] })), []);
  });
  it("地点跟着当刻的归属走；地点层关了还有它围出的范围，两样都关才收", () => {
    const w = two({ nodes: [city({ owners: [{ faction: "f", until: 5 }, { faction: "g", since: 5 }] })] });
    assert.deepEqual([facs(w, 0), facs(w, 5)], [["f"], ["g"]]);
    assert.deepEqual(facs(w, 0, { nodes: false }), ["f"]);
    assert.deepEqual(facs(w, 0, { nodes: false, politics: false }), []);
  });
  it("事件点与标注归各自的层；屏幕角标注不随地点层", () => {
    const ev = two({ nodes: [city({ type: "event", year: 0, faction: "f" })] }), note = two({ nodes: [city({ type: "label", 名称: "字", faction: "f" })] }), off = { politics: false };
    assert.deepEqual([facs(ev, 0, off), facs(ev, 0, { ...off, events: false })], [["f"], []]);
    assert.deepEqual([facs(note, 0, off), facs(note, 0, { ...off, notes: false })], [["f"], []]);
    const pin = two({ nodes: [city({ type: "label", 名称: "字", pin: "ne", faction: "f" })] });
    assert.deepEqual([facs(pin, 0, { ...off, nodes: false }), facs(pin, 0, { ...off, notes: false })], [["f"], []]);
  });
  it("涂域看当刻生效、涂过东西的层；影响范围看围它的地点在不在", () => {
    const paint = (o: object) => two({ factions: [{ id: "f", color: "#c33", paint: [{ cells: [[0, 0]], ...o }] }] });
    assert.deepEqual([facs(paint({ since: 5 }), 0), facs(paint({ since: 5 }), 5), facs(paint({}), 0, { politics: false })], [[], ["f"], []]);
    assert.deepEqual([facs(paint({ cells: [] })), facs(paint({ cells: undefined, runs: { pd: .1, d: [] } })), facs(paint({ cells: undefined, runs: { pd: .1, d: [1, 1, 2] } }))], [[], [], ["f"]]);
    const reach = (o: object) => two({ factions: [{ id: "f", color: "#c33", territory: ["a"] }], nodes: [city({ since: 5, ...o })] });
    assert.deepEqual([facs(reach({}), 0), facs(reach({}), 5)], [[], ["f"]]);
  });
  it("部队未入场不算、改属了归新的；部队层关了还画着它的圈就仍列", () => {
    const w = two({ units: [{ id: "u", kind: "rng", range: 2, faction: "f", track: [{ t: 1, lon: 0, lat: 0 }, { t: 5, lon: 0, lat: 0, faction: "g" }] }] });
    assert.deepEqual([facs(w, 0), facs(w, 1), facs(w, 5)], [[], ["f"], ["g"]]);
    assert.deepEqual([facs(w, 1, { units: false }), facs(w, 1, { units: false, ranges: false })], [["f"], []]);
  });
  it("用它颜色的线：归了它的轨道、作战线；别的线型不取派系色", () => {
    const only = { politics: false, nodes: false };
    const edge = (type: string) => two({ edges: [{ type, faction: "f", pts: span }] });
    assert.deepEqual([facs(edge("rail")), facs(edge("rail"), 0, { rail: false }), facs(edge("road"))], [["f"], [], []]);
    const op = two({ ops: [{ kind: "trail", side: "f", pts: span, since: 5 }] });
    assert.deepEqual([facs(op, 0), facs(op, 5), facs(op, 5, { arrows: false })], [[], ["f"], []]);
    const ev = two({ nodes: [city({ type: "event", year: 1, ops: [{ kind: "attack", side: "g", pts: span }] })] });
    assert.deepEqual([facs(ev, 0, only), facs(ev, 1, only)], [[], ["g"]]);
  });
  it("地点范围与地点的圈也用它的颜色", () => {
    const only = { politics: false, nodes: false }, w = two({ nodes: [city({ faction: "f", radiusKm: 3 })] }), fire = two({ nodes: [city({ faction: "g", ranges: [{ km: 3 }] })] });
    assert.deepEqual([facs(w, 0, only), facs(w, 0, { ...only, range: false })], [["f"], []]);
    assert.deepEqual([facs(fire, 0, only), facs(fire, 0, { ...only, ranges: false })], [["g"], []]);
  });
  it("过了存续时段、地点还画成它的颜色的照列；疆域随它一起收", () => {
    const gone = (o: object) => two({ factions: [{ id: "f", color: "#c33", until: 5, ...o }], nodes: [city({ faction: "f" })] });
    assert.deepEqual([facs(gone({}), 6), facs(gone({}), 6, { nodes: false })], [["f"], []]);
  });
  it("出图那份与屏上同一份派系", () => {
    const w = two({ nodes: [city({ faction: "g" })] });
    assert.deepEqual(legendRows(legendItems(w, 0, {}, tac), false).map(r => r.label), ["蓝"]);
  });
});

describe("图样分得清", () => {
  /** 逐笔记下来的画布：描边连同线宽、颜色、虚线与各点（折进 translate） */
  type Pen = { w: number; col: string; dash: number[]; ys: number[] };
  const pens = (id: string, items: ReturnType<typeof legendItems>): { pens: Pen[]; log: string } => {
    const out: Pen[] = [], log: string[] = [], stack: [number, number][] = [];
    let tx = 0, ty = 0, ys: number[] = [], dash: number[] = [];
    const own: Record<string, unknown> = {
      globalAlpha: 1, measureText: () => ({ width: 0 }), save: () => { stack.push([tx, ty]); }, restore: () => { [tx, ty] = stack.pop()!; dash = []; }, translate: (x: number, y: number) => { tx += x; ty += y; },
      setLineDash: (d: number[]) => { dash = d; }, beginPath: () => { ys = []; }, moveTo: (_x: number, y: number) => { ys.push(y + ty); }, lineTo: (_x: number, y: number) => { ys.push(y + ty); },
      stroke: () => { out.push({ w: own.lineWidth as number, col: String(own.strokeStyle), dash, ys }); log.push("描" + own.lineWidth + dash); }, fill: () => { log.push("填" + own.fillStyle); }
    };
    const g = new Proxy(own, { get: (t, p) => p in t ? t[p as string] : () => undefined, set: (t, p, v) => { t[p as string] = v; return true; } }) as unknown as CanvasRenderingContext2D;
    legendRows(items, true).find(r => r.id === id)!.draw(g, CELL.x, CELL.y);
    return { pens: out, log: log.join("|") };
  };
  it("道路在一倍屏上也看得出是双线：浅芯占满一行像素，上下各压着一行深边", () => {
    const [edge, core] = pens("e:road", legendItems(world({ edges: [{ type: "road", pts: [[0, 0], [1, 1]] }] }), 0, {}, tac)).pens;
    const rows = (p: Pen): number[] => { const a = p.ys[0] - p.w / 2, b = p.ys[0] + p.w / 2; return [...Array(CELL.h).keys()].filter(k => Math.min(b, k + 1) - Math.max(a, k) > .95); };
    assert.notEqual(edge.col, core.col);
    const [k] = rows(core);
    assert.deepEqual(rows(core), [k], "浅芯恰好一行");
    assert.deepEqual(rows(edge), [k - 1, k, k + 1]);
  });
  it("火力圈、视野圈、雷达圈、探测圈、地点范围五样两两不同，斜纹只有火力圈有", () => {
    const w = world({
      nodes: [{ id: "a", type: "city", lon: 0, lat: 0, radiusKm: 3 }],
      units: [{ id: "u", kind: "rng", range: 2, vision: 9, radar: 30, track: [{ t: 0, lon: 0, lat: 0 }] }]
    }, { ...tac, period: "modern" });
    const it0 = legendItems(w, 0, {}, w.meta, { detect: new Map([["u", [{ owner: "unit", id: "x", ring: "radar", hit: { inRange: true, seen: true } } as unknown as SightRes]]]) });
    const ids = ["r:fire", "r:vision", "r:radar", "detect", "range"], got = ids.map(id => pens(id, it0)), logs = got.map(q => q.log);
    assert.equal(new Set(logs).size, ids.length, logs.join("\n"));
    assert.deepEqual(ids.filter((_, i) => got[i].pens.some(p => p.ys.length >= 8)), ["r:fire"], "一笔描出四道以上的线＝斜纹");
  });
});

describe("高点一行按这一帧真标出来的山顶列", () => {
  /** 平面图上一座 800 m 的孤峰，正在图幅中央 */
  const N = 41, step = 0.05, bb = { lonMin: -1, lonMax: 1.05, latMin: -1, latMax: 1.05 };
  const meta = { worldModel: "flat", kmPerDeg: 111, bbox: bb, relief: 2000 } as unknown as Meta;
  const data = new Float32Array(N * N), top = 20 * N + 20;
  data[top] = 1;
  const tab = { f: { data, cols: N, rows: N, step, bb }, t: { idx: Int32Array.of(top), prom: Float32Array.of(Infinity) } } as unknown as SpotTable;
  const grid = { cells: new Array(4).fill("平原"), cols: 2, rows: 2, step: 1, bb } as unknown as Grid;
  const drawn = (cam: Partial<Camera>, t: SpotTable | null = tab, field = createLabelField()): boolean => drawSpotHeights(recorder().ctx, { lon0: 0, lat0: 0, degPerPx: 0.002, w: 800, h: 600, flat: true, ...cam }, meta, t, grid, new Float32Array(4), field, 0, false);
  it("画进视口里的才算：挪到屏外、峰表收着、被别的字占了位都不算", () => {
    assert.equal(drawn({}), true);
    assert.equal(drawn({ lon0: 5 }), false);
    assert.equal(drawn({ lon0: 0.89 }), false, "三角已出了屏边，只剩半截数字");
    assert.equal(drawn({}, null), false);
    const full = createLabelField(); full.claim({ x: 0, y: 0, w: 800, h: 600 });
    assert.equal(drawn({}, tab, full), false);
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
  const hit = (w: World, x: number, y: number): string | undefined => (pickNode(cam, w.meta, w, 0, x, y, { editing: true, measure: null }) as WorldNode | null)?.id;
  it("看得见的那张小图纸处处点得中；没有战术图的，那里点不中", () => {
    const w = ev({ tacmap: { file: "x.json" } }), b = tacBadgeBox(400, 300);
    for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1], [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]]) assert.equal(hit(w, x, y), "e", `${x},${y}`);
    assert.equal(hit(w, b.x1 + 2, b.y1 + 2), undefined);
    assert.equal(hit(ev({}), (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2), undefined);
  });
  it("让开正在发生与选中的两道圈，也不占名字的首选位", () => {
    const b = tacBadgeBox(0, 0), r = NODE_STYLE.event.r;
    assert.ok(Math.hypot(b.x0, b.y0) > r + 5 + 1.25, "选中圈画到 r+5、线宽 2.5");
    assert.ok(b.y0 > 7.5, "名字在右侧，高 15");
    assert.ok(b.x1 - b.x0 >= 10 && b.y1 - b.y0 >= 8, "认得出是一张图纸");
  });
  it("名字留在记号右边，不因为有小图纸翻到左边；也不压着小图纸", () => {
    const at = (o: object, also: object[] = []): { x: number; y: number } | undefined => {
      const said: Record<string, { x: number; y: number }> = {};
      const own: Record<string, unknown> = { globalAlpha: 1, measureText: (s: string) => ({ width: s.length * 13 }), fillText: (s: string, x: number, y: number) => { said[s] = { x, y }; } };
      const ctx = new Proxy(own, { get: (t, p) => p in t ? t[p as string] : () => undefined, set: (t, p, v) => { t[p as string] = v; return true; } }) as unknown as CanvasRenderingContext2D;
      const w = world({ nodes: [{ id: "e", type: "event", year: 0, 名称: "乙役", lon: 0, lat: 0, ...o }, ...also] }, {} as Meta);
      drawNodes(ctx, cam, w.meta, w, 0, { editing: true }, new Set(), () => "#333", createLabelField());
      return said[also.length ? "城" : "乙役"];
    };
    assert.deepEqual(at({ tacmap: { id: "m" } }), at({}));
    assert.ok(at({ tacmap: { id: "m" } })!.x > 400);
    /* 旁边的城，名字的首选位（记号右侧）正落在小图纸上：没有小图纸时放得下，有就得让开 */
    const city = [{ id: "c", type: "city", 名称: "城", lon: -0.004, lat: -0.017 }], b = tacBadgeBox(400, 300);
    const free = at({}, city)!, p = at({ tacmap: { id: "m" } }, city)!;
    assert.ok(free.x < b.x1 && free.x + 13 > b.x0 && Math.abs(free.y - (b.y0 + b.y1) / 2) < 7.5, "前置：首选位与小图纸相压");
    assert.notDeepEqual(p, free);
  });
  it("图例按它在不在图上列", () => {
    assert.equal(legendItems(ev({ tacmap: { id: "m" } }), 0, {}, {}).tacEv, true);
    assert.equal(legendItems(ev({}), 0, {}, {}).tacEv, false);
  });
});
