/* 出图（shell/library 的 exportFrames 与 exportPng）：合成的那一刻地形已落定、视域与山顶高点是这一刻的；算不出的照出、在回执里说明。
   分帧的相位只取时间轴范围内的；出完拨回原时刻，中途被人动了就停。真的视域与标高点编排配假车道，画布与下载用替身。 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLibraryIO } from "../src/shell/library.ts";
import { parseHash } from "../src/shell/deeplink.ts";
import { landWorld } from "../src/shell/orchestrate.ts";
import { wireViewshed } from "../src/shell/viewshed.ts";
import { wireSpots } from "../src/shell/spots.ts";
import { effect } from "@preact/signals-core";
import { buildGridCells } from "../src/core/grid.ts";
import { coarseField, waterSurface } from "../src/core/elev.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { erodeDownSig, layersSig, libActionsSig, playingSig, ruleFieldSig, showToast, spotTableSig, tilesDownSig, toastDone, toastSig, uiPrefsSig, visMaskSig, worldSig, yearSig } from "../src/app/state.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";
import type { Host } from "../src/shell/host.ts";
import type { PeakTable } from "../src/core/spots.ts";
import type { VisReq, VisRes } from "../src/worker/routeProto.ts";

/** 每合成一帧记一笔：时刻、视野掩膜的圈心经度、地形落定了没有、峰表是不是这份地形的 */
interface Shot { t: number; eye: number | undefined; settled: boolean; peaks: boolean }
const shots: Shot[] = [], files: string[] = [];
let settled = true, onShot = (): void => {};
const g = globalThis as Record<string, unknown>;
g.BroadcastChannel = undefined;
g.addEventListener = () => {}; g.removeEventListener = () => {};
g.localStorage = { getItem: () => null };
/** 最小的 PNG（签名 + IHDR + IEND），够物理密度标记那一步认 */
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, ...new Array(17).fill(0), 0, 0, 0, 0, 73, 69, 78, 68, 0, 0, 0, 0]);
let empty = false;
const canvas = () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => () => {} }),
  toBlob: (cb: (b: Blob | null) => void) => {
    shots.push({ t: yearSig.peek(), eye: visMaskSig.peek().unit.get("u")?.vision?.bb.lonMin, settled, peaks: !!ruleFieldSig.peek() && spotTableSig.peek()?.f === ruleFieldSig.peek() });
    onShot(); cb(empty ? null : new Blob([PNG]));
  } });
g.document = { visibilityState: "visible", addEventListener: () => {}, getElementById: () => null,
  createElement: (tag: string) => tag === "canvas" ? canvas() : { set download(n: string) { files.push(n); }, click() {} } };

const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !ok(); i++) await wait(5); assert.ok(ok(), "等超时"); };
const told = (): string => toastSig.peek()?.text ?? "";
const LON = [100.2, 100.5, 100.8];

describe("出图：分帧与单张", () => {
  let peaks: () => Promise<PeakTable | null>;
  let off: () => void, fail: (o: VisReq[]) => boolean, waiters: (() => void)[], ctx: ShellCtx;
  beforeEach(() => {
    shots.length = files.length = 0; settled = true; waiters = []; empty = false; fail = () => false; onShot = () => {};
    toastSig.value = null; ruleFieldSig.value = null; spotTableSig.value = null; peaks = async () => { await wait(5); return { idx: new Int32Array(0), prom: new Float32Array(0) }; }; erodeDownSig.value = tilesDownSig.value = false;
    uiPrefsSig.value = { ...uiPrefsSig.peek(), legend: false };
    layersSig.value = { ...layersSig.peek(), vision: true, terrain: false, spots: true };
    ctx = { canvas: canvas(), ov: canvas(), DPR: 1, meta: {}, view: { lon0: 100.5, lat0: 30.5, degPerPx: 0.001 }, grid: null, R: { maxDim: () => 4096 }, repaint: null, mapId: null, fcache: {},
      routeClient: { setViewField() {}, sight: async () => [], peaks: () => peaks(),
        viewshed: async (obs: VisReq[]): Promise<VisRes[] | null> => {
          await wait(5);
          return fail(obs) ? null : obs.map(o => ({ owner: o.owner, id: o.id, ring: o.ring, idx: o.idx, mask: { bb: { lonMin: o.lon, lonMax: o.lon, latMin: o.lat, latMax: o.lat }, cols: 1, rows: 1, vis: new Uint8Array([1]), nVis: 1, nIn: 1, eyeOff: 0 } }));
        } } } as unknown as ShellCtx;
    const host = { settled: () => settled ? Promise.resolve() : new Promise<void>(r => { waiters.push(r); }), pxSize: () => [100, 80], cssSize: () => [100, 80], viewBB: () => ({}), setView() {} } as unknown as Host;
    createLibraryIO(ctx, parseHash(""), host).bindLib();
    const offs = [wireViewshed(ctx), wireSpots(ctx)];
    off = () => { for (const f of offs) f(); };
    const w = normalizeWorld({ meta: { 名称: "战", worldModel: "flat", kmPerDeg: 111.19, terrain: "plain", mapKind: "tactical", tacSpan: [0, 20], bbox: { lonMin: 100, lonMax: 101, latMin: 30, latMax: 31 },
      phases: [10, 11, 12].map((t, i) => ({ t, 名称: "相位" + "甲乙丙"[i] })) }, nodes: [],
      units: [{ id: "u", kind: "army", vision: 3, track: [10, 11, 12].map((t, i) => ({ t, lon: LON[i], lat: 30.5 })) }] });
    landWorld(ctx, w, "m", 3);
    ctx.grid = buildGridCells(ctx.meta, [], 3); ctx.wsurf = waterSurface(ctx.meta, ctx.grid);
    ruleFieldSig.value = ctx.ruleField = coarseField(ctx.grid, new Float32Array(ctx.grid.cols * ctx.grid.rows));
  });
  afterEach(() => { off(); worldSig.value = null; ruleFieldSig.value = null; });
  const go = (): void => libActionsSig.peek()!.exportFrames();
  const one = (): void => libActionsSig.peek()!.exportPng();
  const ended = (): Promise<void> => until(() => /已导出/.test(told()));

  it("每一帧画的是这一刻的视域圈；出完拨回原时刻", async () => {
    go(); await ended();
    assert.deepStrictEqual(shots.map(s => [s.t, s.eye]), [[10, LON[0]], [11, LON[1]], [12, LON[2]]]);
    assert.strictEqual(yearSig.peek(), 3);
    assert.deepStrictEqual(files, ["战_帧1_相位甲_SE0·1月11日.png", "战_帧2_相位乙_SE0·1月12日.png", "战_帧3_相位丙_SE0·1月13日.png"]);
    assert.strictEqual(told(), "已导出 3 帧");
  });
  it("地形还在算就等它换上屏再合成", async () => {
    settled = false;
    go(); await wait(150);
    assert.strictEqual(shots.length, 0);
    settled = true; waiters.forEach(r => r());
    await ended();
    assert.deepStrictEqual(shots.map(s => s.settled), [true, true, true]);
  });
  it("哪一帧的视域算不出就点名哪一帧，图照出", async () => {
    fail = obs => obs[0].lon === LON[1];
    go(); await ended();
    assert.strictEqual(shots.length, 3);
    assert.match(told(), /第 2 帧的视域圈没算出来/);
    assert.strictEqual(toastSig.peek()!.err, true);
  });
  it("哪一帧的侵蚀算不出就点名哪一帧，图照出", async () => {
    onShot = () => { erodeDownSig.value = shots.length === 1; };   // 只有第二帧等到的是「算不出」
    go(); await ended();
    assert.strictEqual(shots.length, 3);
    assert.strictEqual(told(), "已导出 3 帧；第 2 帧的侵蚀没算出来，按屏上当时的地形出的图");
    assert.strictEqual(toastSig.peek()!.err, true);
  });
  it("时间轴范围外的相位不出，回执说跳过几个", async () => {
    worldSig.peek()!.meta.phases!.push({ t: 40 });
    go(); await ended();
    assert.deepStrictEqual(shots.map(s => s.t), [10, 11, 12]);
    assert.match(told(), /1 个相位在时间轴的起止之外/);
  });
  it("出到一半有人拨了时间轴：停下，说停在哪，不把时刻拨回去", async () => {
    onShot = () => { if (shots.length === 2) yearSig.value = 5; };
    go(); await ended();
    assert.deepStrictEqual([shots.length, yearSig.peek()], [2, 5]);
    assert.match(told(), /已导出 2 帧；.*后面 1 帧没出/);
  });
  it("等着的时候有人拨了时间轴：当场停，不等那一刻的地形算完", async () => {
    settled = false;
    go(); await wait(50);
    assert.deepStrictEqual([told(), toastSig.peek()!.hold], ["分帧出图 1 / 3", true]);
    yearSig.value = 5;
    await ended();
    assert.deepStrictEqual([shots.length, yearSig.peek(), settled], [0, 5, false]);
  });
  it("合成不出来的帧不算导出", async () => {
    empty = true;
    go(); await ended();
    assert.match(told(), /已导出 0 帧；第 1、2、3 帧没合成出来/);
    assert.deepStrictEqual(files, []);
  });
  it("没有相位：说去哪记", () => {
    delete worldSig.peek()!.meta.phases;
    go();
    assert.match(told(), /时间轴的「相位」/);
    assert.strictEqual(shots.length, 0);
  });
  /** 换成有山的地形（最高处 h 抽象单位）；每拨一个时刻换一份场＝每个时段地形不同 */
  const hilly = (h: number): (() => void) => effect(() => { const t = yearSig.value; ruleFieldSig.value = ctx.ruleField = coarseField(ctx.grid!, new Float32Array(ctx.grid!.cols * ctx.grid!.rows).fill(h + t / 1000)); });
  it("山顶高点等这一刻地形的峰表到了再合成：分帧每一张、拨了时刻立刻出的单张都是", async () => {
    peaks = async () => { await wait(60); return { idx: new Int32Array(0), prom: new Float32Array(0) }; };
    const stop = hilly(3);
    go(); await ended();
    assert.deepStrictEqual(shots.map(s => s.peaks), [true, true, true]);
    assert.strictEqual(told(), "已导出 3 帧");
    toastSig.value = null; yearSig.value = 15;
    one(); await ended(); stop();
    assert.deepStrictEqual([shots[3].t, shots[3].peaks], [15, true]);
    assert.ok(!/高点/.test(told()), told());
  });
  it("峰表算不出、或者迟迟不来：照出，回执里说高点没标", async () => {
    const warn = console.warn, st = g.setTimeout as typeof setTimeout; console.warn = () => {};
    const stop = hilly(3);
    try {
      peaks = () => Promise.reject(new Error("坏"));
      yearSig.value = 11;
      one(); await ended();
      assert.match(told(), /像素；高点没算出来，图上没标/);
      assert.strictEqual(toastSig.peek()!.err, true);
      toastSig.value = null;
      go(); await ended();
      assert.match(told(), /第 1、2、3 帧的高点没算出来，图上没标/);
      toastSig.value = null; peaks = () => new Promise(() => {});
      g.setTimeout = (fn: () => void, ms: number) => st(fn, ms >= 5000 ? 20 : ms);
      yearSig.value = 16;
      one(); await ended();
      assert.match(told(), /高点没算出来/);
      assert.strictEqual(shots.length, 5);
    } finally { console.warn = warn; g.setTimeout = st; stop(); }
  });
  it("标高点层关着、或全图没有够得着门槛的地：不等峰表，也不说缺了什么", async () => {
    peaks = () => new Promise(() => {});
    let stop = hilly(0.1);
    one(); await ended(); stop();
    assert.strictEqual(told(), "已导出 PNG：清晰度 ×1 · 当前视野 · 100 × 80 像素");
    toastSig.value = null;
    layersSig.value = { ...layersSig.peek(), spots: false };
    stop = hilly(3);
    one(); await ended(); stop();
    assert.strictEqual(told(), "已导出 PNG：清晰度 ×1 · 当前视野 · 100 × 80 像素");
    assert.strictEqual(shots.length, 2);
  });
  it("还没出完再点一次不会起第二趟", async () => {
    go(); go(); await ended(); await wait(150);
    assert.strictEqual(shots.length, 3);
  });

  /** 从现在起说过的话 */
  const listen = (): { all: string[]; stop(): void } => { const all: string[] = []; return { all, stop: toastSig.subscribe(t => { if (t) all.push(t.text); }) }; };
  it("出图 PNG：地形还在算就等它换上屏再合成，等的时候说一声", async () => {
    settled = false;
    one(); await wait(600);
    assert.strictEqual(shots.length, 0);
    assert.match(told(), /^等地形算完再出图/);
    assert.strictEqual(toastSig.peek()!.hold, true, "不自己收起");
    showToast("已保存别的");
    assert.strictEqual(told(), "已保存别的");
    toastDone(toastSig.peek()!);
    assert.match(told(), /^等地形算完再出图/, "别的回执收起之后它再回来");
    settled = true; waiters.forEach(r => r());
    await ended();
    assert.deepStrictEqual(shots.map(s => s.settled), [true]);
    assert.deepStrictEqual(files, ["战_SE0·1月4日.png"]);
    assert.strictEqual(told(), "已导出 PNG：清晰度 ×1 · 当前视野 · 100 × 80 像素");
    await wait(20);
    assert.ok(!toastSig.peek()!.hold);
    toastDone(toastSig.peek()!);
    assert.match(told(), /^已导出 PNG/, "出完了就不再回来");
  });
  it("出图 PNG：地形早就落定就当场出，不说在等；刚拨过时刻的等到这一刻的视域圈", async () => {
    const h = listen();
    yearSig.value = 11;
    one(); await ended(); h.stop();
    assert.deepStrictEqual(shots.map(s => [s.t, s.eye]), [[11, LON[1]]]);
    assert.ok(!h.all.some(t => /等地形/.test(t)), h.all.join(" | "));
  });
  it("出图 PNG：侵蚀或视域算不出也照出，回执里说缺了什么", async () => {
    erodeDownSig.value = true;
    one(); await ended();
    assert.match(told(), /^已导出 PNG：.*像素；侵蚀计算不可用/);
    assert.strictEqual(toastSig.peek()!.err, true);
    erodeDownSig.value = false; toastSig.value = null; fail = () => true;
    yearSig.value = 12;
    one(); await ended();
    assert.match(told(), /视域圈没算出来/);
    assert.strictEqual(shots.length, 2);
  });
  it("出图 PNG：等的时候换了图就不出，说一声；再点不起第二张", async () => {
    settled = false;
    one(); one(); await wait(600);
    assert.strictEqual(toastSig.peek()!.hold, true);
    landWorld(ctx, normalizeWorld({ meta: { ...worldSig.peek()!.meta, 名称: "另一张" }, nodes: [] }), "另一张", 3);
    await until(() => /换了图/.test(told()));
    assert.deepStrictEqual([shots.length, settled], [0, false], "当场说，不用等新图算完");
    waiters.length = 0;
    one(); one(); await wait(20);
    settled = true; waiters.forEach(r => r());
    await ended(); await wait(50);
    assert.strictEqual(shots.length, 1);
  });
  it("出图 PNG：在播放就先停下，出的是停住的那一刻", async () => {
    playingSig.value = true;
    one(); await ended();
    assert.strictEqual(playingSig.peek(), false);
    assert.strictEqual(shots.length, 1);
  });
});
