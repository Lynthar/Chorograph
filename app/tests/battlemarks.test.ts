/* 战场上发生的事：开火线（播放时的动画与停着的样子）、标注带的战场记号、部队「起火」状态、轨道归派系。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { drawFireLine, drawFireShot, drawRaid, fireTick, RAID_MS, type FireRun } from "../src/render/fire.ts";
import { drawNoteMark, NOTE_MARK_DX, noteMarkOf, strikeTick } from "../src/render/notemarks.ts";
import { drawEdges, drawOps, drawShots } from "../src/render/edges.ts";
import { drawOverlay } from "../src/render/overlay.ts";
import { drawNodes, noteHit } from "../src/render/nodes.ts";
import { drawStateIcon } from "../src/render/units.ts";
import { createLabelField } from "../src/render/labels.ts";
import { legendItems } from "../src/render/legend.ts";
import { pickNode } from "../src/render/pick.ts";
import { addLabel, addOp, applyEdgeForm, applyNodeForm, opPts, removeFaction, type NodeFormValues } from "../src/app/editops.ts";
import { EDGE_STYLE, nodeTitle, NOTE_MARKS, noteMarkChoices, UNIT_STATUS } from "../src/core/constants.ts";
import type { Camera } from "../src/core/projection.ts";
import type { Edge, Meta, NoteMark, Op, World, WorldNode } from "../src/core/types.ts";

const cam: Camera = { lon0: 0, lat0: 0, degPerPx: 0.001, w: 800, h: 600, flat: true };
const meta = { worldModel: "flat", kmPerDeg: 111, mapKind: "tactical", bbox: { lonMin: -1, lonMax: 1, latMin: -1, latMax: 1 } } as Meta;
const world = (o: Partial<World>): World => ({ meta, factions: [{ id: "f", 名称: "红", color: "#cc3333" }], nodes: [], edges: [], decor: [], units: [], ...o }) as unknown as World;
/** 记下每一笔 stroke / fill 的颜色与当时路径的点 */
function recorder() {
  const log: { op: string; style: unknown; pts: [number, number][] }[] = []; let pts: [number, number][] = [];
  const own: Record<string, unknown> = { globalAlpha: 1 };
  const fn: Record<string, unknown> = {
    beginPath: () => { pts = []; }, moveTo: (x: number, y: number) => { pts.push([x, y]); }, lineTo: (x: number, y: number) => { pts.push([x, y]); },
    arc: (x: number, y: number) => { pts.push([x, y]); }, measureText: (s: string) => ({ width: String(s).length * 10 }),
    stroke: () => { log.push({ op: "stroke", style: own.strokeStyle, pts }); }, fill: () => { log.push({ op: "fill", style: own.fillStyle, pts }); },
    fillText: (s: string, x: number, y: number) => { log.push({ op: "text", style: s, pts: [[x, y]] }); }
  };
  const ctx = new Proxy(own, { get: (t, k) => k in t ? t[k as string] : fn[k as string] ?? (() => undefined), set: (t, k, v) => { t[k as string] = v; return true; } });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log };
}

describe("开火线", () => {
  const op = (since: number, until: number): Op => ({ kind: "fire", pts: [[0, 0], [0.1, 0]], since, until });
  it("时段短过一发：打出去的那一发照样走完，再收", () => {
    const run: FireRun = new Map(), a = op(1, 2);
    assert.equal(fireTick(run, [a], 0.5, 0).size, 0, "还没到时段");
    assert.equal(fireTick(run, [a], 1.5, 100).get(a), 0);
    assert.equal(fireTick(run, [a], 2.5, 400).get(a), 300, "时段过了，弹还在飞");
    assert.equal(fireTick(run, [a], 9, 900).get(a), 800, "炸开也放完");
    assert.equal(fireTick(run, [a], 9, 1000).size, 0);
    assert.equal(run.size, 0, "收干净，不留着让画面白画");
  });
  it("时段没完就接着打；同时开打的错开，不齐射；别的线不管", () => {
    const run: FireRun = new Map(), a = op(1, 9), b = op(1, 9), t: Op = { kind: "trail", pts: [[0, 0], [1, 1]] };
    const first = fireTick(run, [t, a, b], 2, 0);
    assert.deepEqual([first.get(a), first.has(t)], [0, false]);
    assert.ok(first.get(b)! < 0, "第二条晚一点打");
    const seen = new Set<number>(); let max = 0;
    for (let now = 0; now < 5000; now += 10) { const ms = fireTick(run, [t, a, b], 2, now).get(a)!; max = Math.max(max, ms); seen.add(Math.floor((now - ms) / 10)); }
    assert.ok(seen.size >= 3 && max < 2000, `五秒里打了 ${seen.size} 发`);
  });
  it("弹头从射手飞到目标，再在目标处炸开；停着时线与星芒都在", () => {
    const pts: [number, number][] = [[100, 100], [300, 100]];
    const heads = [0.1, 0.5, 0.9].map(k => { const r = recorder(); drawFireShot(r.ctx, pts, "#c33", 480 * k); return r.log.filter(q => q.op === "fill").pop()!.pts[0][0]; });
    assert.ok(heads[0] < heads[1] && heads[1] < heads[2] && Math.abs(heads[1] - 200) < 2, heads.join());
    const boom = recorder(); drawFireShot(boom.ctx, pts, "#c33", 600);
    const star = boom.log.find(q => q.op === "fill")!;
    assert.ok(star.pts.length === 16 && star.pts.every(p => Math.hypot(p[0] - 300, p[1] - 100) < 16), "星芒在目标处");
    const still = recorder(); drawFireLine(still.ctx, pts, "#c33", false, false);
    assert.ok(still.log.some(q => q.op === "stroke" && q.style === "#c33" && q.pts.length === 2 && q.pts[0][0] === 100));
    assert.ok(still.log.find(q => q.op === "fill")!.pts.every(p => p[0] > 270 && p[0] < 296), "停着的星芒在目标跟前，不压在目标点上");
    const playing = recorder(); drawFireLine(playing.ctx, pts, "#c33", false, true);
    assert.deepEqual(playing.log.map(q => q.op), ["stroke"], "在放时线身只留一道淡线");
  });
  it("掉头：星芒换到另一头；时段外只画还在飞的", () => {
    const o = { ...op(1, 2), side: "f", reverse: true } as Op, w = world({ ops: [o] });
    const r = recorder(); drawOps(r.ctx, cam, w, 1.5);
    assert.ok(r.log.find(q => q.op === "fill")!.pts.every(p => p[0] > 400 && p[0] < 425), "原来的起点在屏幕正中，星芒挪到它跟前");
    assert.ok(r.log.some(q => q.style === "#cc3333"), "线色＝射手的派系");
    const off = recorder(); drawOps(off.ctx, cam, w, 5); assert.equal(off.log.length, 0);
    const fly = recorder(); drawOps(fly.ctx, cam, w, 5, null, null, null, new Map([[o, 200]])); drawShots(fly.ctx, cam, w, new Map([[o, 200]])); assert.ok(fly.log.length > 1);
  });
  it("打在部队身上：爆炸画在部队记号之后，不被盖住；关了作战线层就不画", () => {
    const o = { ...op(1, 2), side: "f" } as Op, w = world({ ops: [o], units: [{ id: "u", 名称: "靶", kind: "linf", color: "#13579b", track: [{ t: 0, lon: 0.1, lat: 0 }] }] as unknown as World["units"] });
    const run = (layers: Record<string, boolean>): unknown[] => { const r = recorder(); drawOverlay(r.ctx, cam, meta, w, 1.5, 1, { layers: { spots: false, contour: false, graticule: false, ...layers }, fire: new Map([[o, 600]]) }); return r.log.map(q => q.style); };
    const all = run({}), hit = all.lastIndexOf("#e8791a"), unit = all.indexOf("靶");   // 部队的名字与记号在同一趟里画
    assert.ok(unit >= 0 && hit > unit, `先画部队再画爆炸（${unit} / ${hit}）`);
    assert.ok(!run({ arrows: false }).includes("#e8791a"));
  });
  it("画出来只留两头；别的线照旧留着折点", () => {
    const w = world({}), p: [number, number][] = [[0, 0], [0.5, 0.2], [1, 0]];
    addOp(w, null, "fire", p); addOp(w, null, "trail", p);
    assert.deepEqual(w.ops!.map(o => o.pts.length), [2, 3]);
    assert.deepEqual(opPts("fire", p), [[0, 0], [1, 0]]);
  });
});

describe("战场记号（标注的 mark）", () => {
  const V: NodeFormValues = { 名称: "", note: "", link: "", kv: "" };
  const m = (t: string): number => t.length * 10;
  it("每种都画得出、互不相同；屏幕角标注与认不得的值不画", () => {
    const shapes = (Object.keys(NOTE_MARKS) as NoteMark[]).map(k => { const r = recorder(); drawNoteMark(r.ctx, k, 0, 0, "#123456"); assert.ok(r.log.length > 1, k); return JSON.stringify(r.log.map(q => q.pts)); });
    assert.equal(new Set(shapes).size, 4);
    const n = { id: "a", type: "label", lon: 0, lat: 0, mark: "death" } as WorldNode;
    assert.equal(noteMarkOf(n), "death");
    assert.equal(noteMarkOf({ ...n, pin: "nw" }), null);
    assert.equal(noteMarkOf({ ...n, mark: "toString" as NoteMark }), null);
    assert.equal(noteMarkOf({ ...n, type: "city" }), null);
  });
  it("字排在记号右边，画与点同一处；不写字也画得出、点得中", () => {
    const n = { id: "a", type: "label", 名称: "主将", lon: 0, lat: 0, mark: "death" } as WorldNode, w = world({ nodes: [n] });
    const r = recorder(); drawNodes(r.ctx, cam, meta, w, 0, {}, new Set(), () => "#000", createLabelField());
    const txt = r.log.find(q => q.op === "text")!;
    assert.deepEqual([txt.style, txt.pts[0][0]], ["主将", 400 + NOTE_MARK_DX]);
    assert.ok(noteHit(m, n, 400, 300, 400 + NOTE_MARK_DX + 15, 300), "点在字上");
    assert.ok(!noteHit(m, n, 400, 300, 400 - 25, 300), "左边没有字");
    const bare = world({ nodes: [{ ...n, 名称: "" }] }), q = recorder();
    drawNodes(q.ctx, cam, meta, bare, 0, {}, new Set(), () => "#000", createLabelField());
    assert.ok(q.log.length > 0 && !q.log.some(x => x.op === "text"));
    assert.equal(pickNode(cam, meta, bare, 0, 403, 298, { measure: m })?.id, "a");
  });
  it("表单：带记号的可以清空文字；去掉记号又没有字的落成记号名，不留隐形标注；没传就不动", () => {
    const w = world({}), n = addLabel(w, "新标注", 0, 0);
    applyNodeForm(n, { ...V, 名称: "", mark: "sunk" });
    assert.deepEqual([n.mark, n.名称, nodeTitle(n)], ["sunk", "", "沉没"]);
    applyNodeForm(n, { ...V }); assert.equal(n.mark, "sunk");
    applyNodeForm(n, { ...V, mark: "" });
    assert.deepEqual(["mark" in n, n.名称], [false, "沉没"]);
    applyNodeForm(n, { ...V, mark: "fire" }); applyNodeForm(n, { ...V, pin: "nw" });
    assert.deepEqual([n.mark, n.pin, n.名称], ["fire", "nw", "起火"], "屏幕角上不画记号，没字就看不见");
    applyNodeForm(n, { ...V, mark: "__proto__" }); assert.ok(!("mark" in n));
  });
  it("图例只列这一刻真在图上的；关掉标注层就不列", () => {
    const w = world({ nodes: [{ id: "a", type: "label", lon: 0, lat: 0, mark: "fire", since: 5 }, { id: "b", type: "label", lon: 0, lat: 0, mark: "death" }] as WorldNode[] });
    assert.deepEqual(legendItems(w, 1, {}, meta).marks, ["death"]);
    assert.deepEqual(legendItems(w, 6, {}, meta).marks, ["fire", "death"]);
    assert.deepEqual(legendItems(w, 6, { notes: false }, meta).marks, []);
  });
});

describe("轰炸记号", () => {
  const n = { id: "s", type: "label", 名称: "54 次", lon: 0.1, lat: 0, mark: "strike", faction: "f", since: 1, until: 2 } as WorldNode, ORANGE = "#e8791a";
  it("时段一到就开炸，时段过了那一轮也走完；屏幕角标注与别的记号不算", () => {
    const run: FireRun<WorldNode> = new Map(), others = [{ ...n, pin: "nw" }, { ...n, mark: "fire" }] as WorldNode[];
    assert.equal(strikeTick(run, [n, ...others], 0.5, 0).size, 0);
    assert.deepEqual([...strikeTick(run, [n, ...others], 1.5, 100)], [[n, 0]]);
    assert.equal(strikeTick(run, [n], 5, 100 + RAID_MS - 1).get(n), RAID_MS - 1);
    assert.equal(strikeTick(run, [n], 5, 100 + RAID_MS).size, 0);
    assert.equal(run.size, 0);
  });
  it("只有星芒在锚点四周先后炸开，没有落下的炸弹；一轮的头尾都不留东西", () => {
    const at = (ms: number) => { const r = recorder(); drawRaid(r.ctx, 200, 200, ms); return r.log.filter(q => q.op === "fill").map(q => q.style); };
    assert.deepEqual([at(-1), at(RAID_MS)], [[], []]);
    for (let ms = 0; ms < RAID_MS; ms += 10) {
      const fills = at(ms);
      assert.ok(fills.length > 0, `第 ${ms} 毫秒什么都没画`);
      assert.ok(fills.every(c => c === ORANGE), `第 ${ms} 毫秒画了星芒以外的东西`);
    }
  });
  it("炸点画在部队之后；关了标注层就不画；停着时只有剪影", () => {
    const w = world({ nodes: [n], units: [{ id: "u", 名称: "靶", kind: "linf", color: "#13579b", track: [{ t: 0, lon: 0.1, lat: 0 }] }] as unknown as World["units"] });
    const run = (layers: Record<string, boolean>, strike?: Map<WorldNode, number>): unknown[] => { const r = recorder(); drawOverlay(r.ctx, cam, meta, w, 1.5, 1, { layers: { spots: false, contour: false, graticule: false, ...layers }, strike }); return r.log.map(q => q.style); };
    const live = run({}, new Map([[n, RAID_MS - 20]]));
    assert.ok(live.lastIndexOf(ORANGE) > live.indexOf("靶"));
    assert.ok(!run({ notes: false }, new Map([[n, RAID_MS - 20]])).includes(ORANGE));
    const still = run({}); assert.ok(still.lastIndexOf(ORANGE) < still.indexOf("靶") && still.includes("54 次"));
  });
  it("清单里只给现代图；古代图上当前就是它时照列", () => {
    const keys = (m: boolean, cur?: string): string => noteMarkChoices(m, cur).map(c => c[0]).join();
    assert.deepEqual([keys(true), keys(false), keys(false, "strike")], ["fire,sunk,death,strike", "fire,sunk,death", "fire,sunk,death,strike"]);
  });
});

describe("部队「起火」状态与轨道归派系", () => {
  it("起火的图标与溃退的小旗不是一个样", () => {
    const icon = (st: string): string => { const r = recorder(); drawStateIcon(r.ctx, 0, 0, st, 7.5); return JSON.stringify(r.log); };
    assert.ok(UNIT_STATUS.burn && !UNIT_STATUS.burn.old);
    assert.equal(new Set(["march", "hold", "battle", "rout", "burn"].map(icon)).size, 5);
  });
  it("轨道归了派系就换成派系色，没归的与派系没了的回到原色；道路不看归属", () => {
    const cols = (e: Partial<Edge>, w0 = world({})): unknown[] => { const r = recorder(); drawEdges(r.ctx, cam, meta, { ...w0, edges: [{ type: "rail", pts: [[0, 0], [0.1, 0]], ...e } as Edge] }, 0, new Map(), {}, null, undefined); return r.log.map(q => q.style); };
    assert.equal(cols({ faction: "f" })[0], "#cc3333");
    assert.equal(cols({})[0], EDGE_STYLE.rail.color);
    assert.equal(cols({ faction: "没有" })[0], EDGE_STYLE.rail.color);
    assert.deepEqual(cols({ type: "road", faction: "f" }), cols({ type: "road" }));
    const e = { type: "rail", pts: [[0, 0], [1, 1]] } as Edge, w = world({ edges: [e] }), F = { 名称: "", note: "", kv: "", since: "", until: "" };
    applyEdgeForm(e, { ...F, faction: "f" }); assert.equal(e.faction, "f");
    applyEdgeForm(e, F); assert.equal(e.faction, "f", "没传就不动");
    removeFaction(w, "f"); assert.ok(!("faction" in e), "删派系不留悬空引用");
  });
});
