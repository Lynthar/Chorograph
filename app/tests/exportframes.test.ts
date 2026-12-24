/* 分帧出图（shell/library.exportFrames）：每一帧合成的那一刻，地形已落定、视域是这一刻的；算不出视域的照出、在回执里点名；
   相位只取时间轴范围内的；出完拨回原时刻，中途被人动了就停。真的视域编排配假车道，画布与下载用替身。 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLibraryIO } from "../src/shell/library.ts";
import { parseHash } from "../src/shell/deeplink.ts";
import { landWorld } from "../src/shell/orchestrate.ts";
import { wireViewshed } from "../src/shell/viewshed.ts";
import { buildGridCells } from "../src/core/grid.ts";
import { coarseField, waterSurface } from "../src/core/elev.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { layersSig, libActionsSig, ruleFieldSig, toastSig, uiPrefsSig, visMaskSig, worldSig, yearSig } from "../src/app/state.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";
import type { Host } from "../src/shell/host.ts";
import type { VisReq, VisRes } from "../src/worker/routeProto.ts";

/** 每合成一帧记一笔：时刻、视野掩膜的圈心经度、地形落定了没有 */
interface Shot { t: number; eye: number | undefined; settled: boolean }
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
    shots.push({ t: yearSig.peek(), eye: visMaskSig.peek().unit.get("u")?.vision?.bb.lonMin, settled });
    onShot(); cb(empty ? null : new Blob([PNG]));
  } });
g.document = { visibilityState: "visible", addEventListener: () => {}, getElementById: () => null,
  createElement: (tag: string) => tag === "canvas" ? canvas() : { set download(n: string) { files.push(n); }, click() {} } };

const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !ok(); i++) await wait(5); assert.ok(ok(), "等超时"); };
const told = (): string => toastSig.peek()?.text ?? "";
const LON = [100.2, 100.5, 100.8];

describe("分帧出图", () => {
  let off: () => void, fail: (o: VisReq[]) => boolean, waiters: (() => void)[], ctx: ShellCtx;
  beforeEach(() => {
    shots.length = files.length = 0; settled = true; waiters = []; empty = false; fail = () => false; onShot = () => {};
    toastSig.value = null; ruleFieldSig.value = null;
    uiPrefsSig.value = { ...uiPrefsSig.peek(), legend: false };
    layersSig.value = { ...layersSig.peek(), vision: true, terrain: false };
    ctx = { canvas: canvas(), ov: canvas(), DPR: 1, meta: {}, view: { lon0: 100.5, lat0: 30.5, degPerPx: 0.001 }, grid: null, R: { maxDim: () => 4096 }, repaint: null, mapId: null, fcache: {},
      routeClient: { setViewField() {}, sight: async () => [],
        viewshed: async (obs: VisReq[]): Promise<VisRes[] | null> => {
          await wait(5);
          return fail(obs) ? null : obs.map(o => ({ owner: o.owner, id: o.id, ring: o.ring, idx: o.idx, mask: { bb: { lonMin: o.lon, lonMax: o.lon, latMin: o.lat, latMax: o.lat }, cols: 1, rows: 1, vis: new Uint8Array([1]), nVis: 1, nIn: 1, eyeOff: 0 } }));
        } } } as unknown as ShellCtx;
    const host = { settled: () => settled ? Promise.resolve() : new Promise<void>(r => { waiters.push(r); }), pxSize: () => [100, 80], cssSize: () => [100, 80], viewBB: () => ({}), setView() {} } as unknown as Host;
    createLibraryIO(ctx, parseHash(""), host).bindLib();
    off = wireViewshed(ctx);
    const w = normalizeWorld({ meta: { 名称: "战", worldModel: "flat", kmPerDeg: 111.19, terrain: "plain", mapKind: "tactical", tacSpan: [0, 20], bbox: { lonMin: 100, lonMax: 101, latMin: 30, latMax: 31 },
      phases: [10, 11, 12].map((t, i) => ({ t, 名称: "相位" + "甲乙丙"[i] })) }, nodes: [],
      units: [{ id: "u", kind: "rng", vision: 3, track: [10, 11, 12].map((t, i) => ({ t, lon: LON[i], lat: 30.5 })) }] });
    landWorld(ctx, w, "m", 3);
    ctx.grid = buildGridCells(ctx.meta, [], 3); ctx.wsurf = waterSurface(ctx.meta, ctx.grid);
    ruleFieldSig.value = ctx.ruleField = coarseField(ctx.grid, new Float32Array(ctx.grid.cols * ctx.grid.rows));
  });
  afterEach(() => { off(); worldSig.value = null; ruleFieldSig.value = null; });
  const go = (): void => libActionsSig.peek()!.exportFrames();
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
  it("还没出完再点一次不会起第二趟", async () => {
    go(); go(); await ended(); await wait(150);
    assert.strictEqual(shots.length, 3);
  });
});
