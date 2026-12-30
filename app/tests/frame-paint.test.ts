/* 帧绘制（shell/frame）交出去的东西：给渲染器的等高距（出图走真的合成 shell/library）、图上的高程数字、画到叠加层上的编辑示意落在哪。
   渲染器与画布用替身。 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/app/state.ts";
import { createHost, type Host } from "../src/shell/host.ts";
import { createLibraryIO } from "../src/shell/library.ts";
import { parseHash } from "../src/shell/deeplink.ts";
import { startFrameLoop } from "../src/shell/frame.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { buildGridCells } from "../src/core/grid.ts";
import { coarseField, elevSmooth, waterSurface, type RuleField } from "../src/core/elev.ts";
import { unproject } from "../src/core/projection.ts";
import { peakTable } from "../src/core/spots.ts";
import { viewFieldOf } from "../src/shell/viewshed.ts";
import { paintClimatePath } from "../src/app/editops.ts";
import { CLIMATE_ORDER, EDGE_STYLE } from "../src/core/constants.ts";
import { CLIMATE_SWATCH } from "../src/core/climzone.ts";
import { hexA } from "../src/core/util.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";
import type { PointerView } from "../src/shell/pointer.ts";
import type { TerrainRenderOpts } from "../src/render/renderer.ts";
import type { World } from "../src/core/types.ts";

const noop = (): undefined => undefined;
/** 叠加层上落过的笔：矩形取四角、折线逐点、圆取圆心，各带当时的填色与线色 */
let marks: { x: number; y: number; fill: unknown; stroke: unknown }[] = [];
/** 叠加层上写过的字，带当时的字色 */
let texts: { t: string; x: number; y: number; ink: unknown }[] = [];
/** 只为让绘制与合成真跑完的画布：量字给固定宽，记下落笔的位置，其余方法都是空的 */
function fakeCanvas(): HTMLCanvasElement {
  let path: [number, number][] = [];
  const put = (ps: [number, number][]): void => { for (const [x, y] of ps) marks.push({ x, y, fill: store.fillStyle, stroke: store.strokeStyle }); };
  const at = (x: number, y: number): void => { path.push([x, y]); };
  const store: Record<string, unknown> = { measureText: (s: string) => ({ width: String(s).length * 7 }), getLineDash: () => [], fillText: (t: string, x: number, y: number) => { texts.push({ t, x, y, ink: store.fillStyle }); },
    fillRect: (x: number, y: number, w: number, h: number) => put([[x, y], [x + w, y], [x, y + h], [x + w, y + h]]), beginPath: () => { path = []; }, moveTo: at, lineTo: at, arc: at, stroke: () => put(path), fill: () => put(path) };
  const g = new Proxy(store, { get: (o, k) => typeof k === "string" ? (k in o ? o[k] : noop) : undefined, set: (o, k, v) => { o[k as string] = v; return true; } });
  return { width: 800, height: 600, style: {}, getContext: () => g, toBlob: (cb: (b: null) => void) => cb(null), toDataURL: () => "data:," } as unknown as HTMLCanvasElement;
}
/** 造过的画布，按次序：出图合成用的那张排在最后 */
let made: HTMLCanvasElement[] = [];
const els: Record<string, unknown> = {};
const G = globalThis as Record<string, unknown>;
G.document = {
  getElementById: (id: string) => (els[id] ||= { dataset: {}, textContent: "", title: "", style: {}, clientWidth: 800, clientHeight: 600, classList: { toggle: noop } }),
  createElement: (tag: string) => { const c = tag === "a" ? { click: noop } : fakeCanvas(); if (tag !== "a") made.push(c as HTMLCanvasElement); return c; }, addEventListener: noop
};
G.requestAnimationFrame = () => 1; G.addEventListener = noop; G.BroadcastChannel = undefined;

/* 0.64°×0.16°、每度 100 km、1 km 一格；高程一条直坡，坡度处处相同，等高距只由每像素米数定 */
const W: World = normalizeWorld({ meta: { 名称: "坡", worldModel: "flat", kmPerDeg: 100, elevUnitM: 1000, terrain: "plain", gridN: 64, relief: 0, bbox: { lonMin: 0, latMin: 0, lonMax: 0.64, latMax: 0.16 } } });
const grid = buildGridCells(W.meta, [], 0);
/** slope＝米 / 米 */
const ramp = (slope: number): RuleField => coarseField(grid, Float32Array.from({ length: grid.cols * grid.rows }, (_, i) => 0.2 + (i % grid.cols) * slope));

let ctx: ShellCtx, host: Host, steps: number[] = [];
const ptr: { mxy: null; opStroke: { pts: [number, number][]; lastX: number; lastY: number; free?: "river" } | null; boxSel: null } = { mxy: null, opStroke: null, boxSel: null };
const paint = (): number => { steps = []; ctx.repaint!(); return steps[steps.length - 1]; };
const exportPng = async (whole: boolean, exportScale: 1 | 2 | 3 | 4): Promise<void> => {
  S.uiPrefsSig.value = { ...S.uiPrefsSig.peek(), exportFrame: whole, exportScale };
  steps = []; await S.libActionsSig.peek()!.exportPng();
};
beforeEach(() => {
  ctx = { canvas: fakeCanvas(), ov: fakeCanvas(), routeClient: { usingWorker: true }, DPR: 1, meta: { ...W.meta }, view: { lon0: 0.32, lat0: 0.08, degPerPx: 0.0001 },
    grid, elevField: null, ruleField: null, tileLayer: null, wsurf: waterSurface(W.meta, grid),
    R: { kind: "webgl2", render: (_: unknown, o: TerrainRenderOpts) => { steps.push(o.cStep! * 1000); }, rendererName: () => "替身", maxDim: () => 16384 },
    builtFor: null, repaint: null, onReframe: null, lib: null, mapId: null, baseVer: null, source: "browser", folderDir: null, fcache: {}, bootNote: "", savedAt: null, saveErr: null, libOpen: false } as unknown as ShellCtx;
  S.worldSig.value = { ...W, meta: ctx.meta };
  S.layersSig.value = { ...S.layersSig.peek(), terrain: true, contour: true, spots: false };
  host = { ...createHost(ctx), syncTiles: noop };
  const io = createLibraryIO(ctx, parseHash(""), host);
  io.bindLib();
  startFrameLoop(ctx, host, io, ptr as unknown as PointerView);
});

describe("整球图把视野移过 ±180°：锚在图上的编辑示意跟着画到眼前那一份世界", () => {
  /* 经跨满一圈、每度 100 km、5° 一格；视野在 180° 经线上，两侧各看得见 24° */
  const G0: World = normalizeWorld({ meta: { 名称: "球", worldModel: "sphere", terrain: "plain", gridN: 72, relief: 0, bbox: { lonMin: -180, latMin: -60, lonMax: 180, latMax: 60 } },
    factions: [{ id: "f", 名称: "红", color: "#cc3333", paint: [{ cells: [[174, 0], [-174, 0]] }] }] });
  const g0 = buildGridCells(G0.meta, [], 0);
  const RED = "rgba(204,51,51";
  /** 开着这张图、视野跨 180° 画一帧；返回 col 那个颜色在屏内（中间那一带，避开比例尺与图名）落笔的横坐标范围 */
  const seen = (w: World, col: string): [number, number] => {
    ctx.meta = w.meta; ctx.grid = g0; ctx.wsurf = waterSurface(w.meta, g0); S.ruleFieldSig.value = ctx.ruleField = null;
    Object.assign(ctx.view, { lon0: -180, lat0: 0, degPerPx: 0.06 });
    S.worldSig.value = { ...w };
    marks = []; paint();
    const xs = marks.filter(m => (String(m.fill).startsWith(col) || String(m.stroke).startsWith(col)) && m.x > 0 && m.x < 800 && m.y > 200 && m.y < 400).map(m => m.x);
    return [Math.min(...xs), Math.max(...xs)];
  };
  /** 174°E 在 300 px、174°W 在 500 px：两侧都要有 */
  const bothSides = ([a, b]: [number, number]): void => { assert.ok(a < 320, `180° 以西那一半：最左 ${a}`); assert.ok(b > 480, `以东那一半：最右 ${b}`); };
  const edit = (sub: typeof S.editSubSig.value): void => { S.modeSig.value = "edit"; S.editSubSig.value = sub; };
  afterEach(() => { S.modeSig.value = "browse"; S.editSubSig.value = "select"; S.terrainAxisSig.value = "lf"; S.upliftModeSig.value = "sculpt"; S.paintFactionSig.value = null; S.opDrawSig.value = null; S.routePtsSig.value = []; ptr.opStroke = null; });

  it("涂域底纹", () => { edit("paint"); S.paintFactionSig.value = "f"; S.layersSig.value = { ...S.layersSig.peek(), politics: false }; bothSides(seen(G0, RED)); });
  it("气候分区", () => {
    edit("terrain"); S.terrainAxisSig.value = "clim";
    CLIMATE_ORDER.forEach((c, k) => {   // 每一档都画得出来
      const w: World = { ...G0 };
      for (const lon of [174, -174]) paintClimatePath(w, [[lon, 0]], k + 1, 0);
      bothSides(seen(w, hexA(CLIMATE_SWATCH[c], 1).slice(0, 12)));
    });
  });
  it("造山目标", () => {
    edit("terrain"); S.terrainAxisSig.value = "height"; S.upliftModeSig.value = "peak";
    bothSides(seen({ ...G0, meta: { ...G0.meta, terrain: "auto", genVer: 2, genSeed: 6 }, upliftDraft: [{ lon: 172.5, lat: 2.5, step: 5, peakM: 3000 }, { lon: -172.5, lat: 2.5, step: 5, peakM: 3000 }] } as World, "rgba(194,87,27"));
  });
  for (const [name, col, set] of [
    ["画作战线", "#b0202a", () => { S.opDrawSig.value = { evId: null, kind: "attack" }; ptr.opStroke = { pts: [[174, 0], [-174, 2]], lastX: 0, lastY: 0 }; }],
    ["画河", EDGE_STYLE.river.color, () => { ptr.opStroke = { pts: [[174, 0], [-174, 2]], lastX: 0, lastY: 0, free: "river" }; }],
  ] as const) it(`${name}的预览`, () => { edit("select"); set(); bothSides(seen(G0, col)); });
  it("选中那条线的折点；出图时不画", async () => {
    const INK = "#3a2f22", w = { ...G0, edges: [{ id: "r", type: "road", pts: [[174, 0], [-174, 2]] }] } as World;
    edit("select"); S.selSig.value = { kind: "edge", id: "r" };
    bothSides(seen(w, INK));
    marks = []; await exportPng(false, 1); assert.ok(marks.length > 0 && marks.every(m => m.stroke !== INK));
    S.selSig.value = null; assert.deepEqual(seen(w, INK), [Infinity, -Infinity], "没选中就没有");
  });
  it("量距", () => { S.modeSig.value = "measure"; S.routePtsSig.value = [{ lon: 174, lat: 0 }, { lon: -174, lat: 2 }]; bothSides(seen(G0, "#b0202a")); });
});

describe("画没画齐写在 #hud 上：命令行出图等它变空才截", () => {
  const pend = (): string => (els.hud as { dataset: { pend: string } }).dataset.pend;
  /* 钟拨快：一层首算记 30 毫秒，一帧的额度只够两层 */
  const frame = (): void => { const rAF = G.requestAnimationFrame, now = performance.now; let t = now.call(performance); performance.now = () => (t += 30); G.requestAnimationFrame = () => 1; try { startFrameLoop(ctx, host, createLibraryIO(ctx, parseHash(""), host), ptr as unknown as PointerView); } finally { performance.now = now; G.requestAnimationFrame = rAF; } };
  afterEach(() => { S.visPendSig.value = S.spotPendSig.value = false; S.ruleFieldSig.value = null; });
  it("疆域一帧画不完就说缺疆域，几帧之后画齐了是空串", () => {
    S.layersSig.value = { ...S.layersSig.peek(), politics: true };
    S.worldSig.value = { ...W, meta: ctx.meta, factions: ["a", "b", "c", "d", "e"].map((id, i) => ({ id, 名称: id, color: "#cc3333", paint: [{ cells: [[0.1 + i / 10, 0.05]] }] })) } as unknown as World;
    const said: string[] = [];
    for (let k = 0; k < 4; k++) { frame(); said.push(pend()); }
    assert.deepEqual(said, ["疆域", "疆域", "", ""]);
  });
  it("视域、高点还在算也说；没有规则场时视域不会来，不等它", () => {
    S.visPendSig.value = S.spotPendSig.value = true;
    frame(); assert.equal(pend(), "高点");
    S.ruleFieldSig.value = ramp(0.05);
    frame(); assert.equal(pend(), "视域、高点");
    S.visPendSig.value = S.spotPendSig.value = false;
    frame(); assert.equal(pend(), "");
  });
});

describe("比例尺量的是画面中心那条纬线", () => {
  const G1: World = normalizeWorld({ meta: { 名称: "球", worldModel: "sphere", planetRadiusKm: 6371, terrain: "plain", gridN: 72, relief: 0, bbox: { lonMin: -180, latMin: -90, lonMax: 180, latMax: 90 } } });
  /** 比例尺上写的公里数、注的纬度，与照画出来的长短折出的每像素公里数 */
  const bar = (w: World, lat0: number, degPerPx: number): { km: number; note: string; perPx: number } => {
    const g = buildGridCells(w.meta, [], 0);
    ctx.meta = w.meta; ctx.grid = g; ctx.wsurf = waterSurface(w.meta, g); S.ruleFieldSig.value = ctx.ruleField = null;
    S.layersSig.value = { ...S.layersSig.peek(), graticule: false };
    Object.assign(ctx.view, { lon0: (w.meta.bbox!.lonMin + w.meta.bbox!.lonMax) / 2, lat0, degPerPx }); S.worldSig.value = { ...w };
    marks = []; texts = []; paint();
    const km = texts.find(q => / km$/.test(q.t))!, half = marks.filter(m => m.fill === "#2c241b" && m.y > 500).map(m => m.x);
    return { km: +km.t.replace(" km", ""), note: texts.find(q => /处$/.test(q.t))?.t ?? "", perPx: +km.t.replace(" km", "") / (2 * (Math.max(...half) - Math.min(...half))) };
  };
  const kpd = 6371 * Math.PI / 180;
  it("看整球：量的是赤道，不是底边的极点；并注明是哪条纬线", () => {
    const b = bar(G1, 0, 0.3);
    assert.ok(Math.abs(b.perPx / (0.3 * kpd) - 1) < 1e-9, `${b.perPx}`);
    assert.equal(b.note, "赤道处");
    assert.equal(bar(G1, 52, 0.08).note, "北纬 52° 处"); assert.equal(bar(G1, -52, 0.08).note, "南纬 52° 处");
  });
  it("画面跨的纬度不大、平面图：不加注，读数同每度公里数", () => {
    const near = bar(G1, 36, 0.05), flat = bar(W, 0.08, 0.0005);
    assert.deepEqual([near.note, flat.note], ["", ""]);
    assert.ok(Math.abs(near.perPx / (0.05 * kpd) - 1) < 1e-9 && Math.abs(flat.perPx / 0.05 - 1) < 1e-9, `${near.perPx} ${flat.perPx}`);
  });
});

describe("图上的高程数字与画着的等高线是同一份场", () => {
  /** 0.6 起的平地上一座高斯小山：x、y＝山顶在第几格，h＝高（抽象单位，1＝1000 m） */
  const hill = (x: number, y: number, h: number): RuleField => coarseField(grid, Float32Array.from({ length: grid.cols * grid.rows }, (_, i) => 0.6 + h * Math.exp(-((i % grid.cols - x) ** 2 + (Math.floor(i / grid.cols) - y) ** 2) / 30)));
  const table = (f: RuleField) => ({ f, t: peakTable(viewFieldOf(ctx.meta, f, grid, ctx.wsurf!)) });
  /** 屏上换成这份场；pen＝落笔叠上去的（沿用同一族），否则是整份换掉 */
  const show = (rule: RuleField, pen = false): void => { ctx.shown = { grid, wsurf: ctx.wsurf!, rule, kin: (pen ? ctx.shown!.kin : new WeakSet<RuleField>()).add(rule) }; };
  /** 画一帧；返回线上的数字（都得落在 on 那份场的那个高度上）有几个、标高点标了哪些 */
  const look = (on: RuleField): { lines: number; peaks: string[] } => {
    texts = []; paint();
    const nums = texts.filter(q => /^\d+$/.test(q.t)), lines = nums.filter(q => String(q.ink).startsWith("rgba(90,70,40"));
    for (const q of lines) { const e = elevSmooth(on.data, on, ...unproject(host.cam(), q.x, q.y)) * 1000; assert.ok(Math.abs(e - +q.t) < 5, `写着 ${q.t} 的地方，线所在的场是 ${e.toFixed(0)}`); }
    return { lines: lines.length, peaks: nums.filter(q => String(q.ink).startsWith("rgba(70,52,28")).map(q => q.t) };
  };
  it("落定 → 演算 → 落定：数字跟着线走；标高点在演算中收起，等新的峰表到了再出", () => {
    S.layersSig.value = { ...S.layersSig.peek(), spots: true };
    Object.assign(ctx.view, { degPerPx: 0.0005 });
    const a = hill(20, 8, 0.8), mid = hill(40, 8, 1.6), b = hill(42, 7, 1.3), c = hill(42, 7, 1.33), later = hill(20, 5, 0.9);
    S.ruleFieldSig.value = ctx.ruleField = a; show(a); S.spotTableSig.value = table(a);
    const was = look(a);
    assert.ok(was.lines > 0, "前置：线上有数字");
    assert.deepEqual(was.peaks, ["1374"], "前置：山顶标了一个");
    S.ruleFieldSig.value = null; ctx.ruleField = mid; show(mid);
    const busy = look(mid);
    assert.ok(busy.lines > 0);
    assert.deepEqual(busy.peaks, [], "屏上的山已经不是峰表里那座");
    S.ruleFieldSig.value = ctx.ruleField = b; show(b);
    assert.ok(look(b).lines > 0);
    assert.deepEqual(look(b).peaks, [], "新峰表还在路上：不闪一下旧的");
    S.spotTableSig.value = table(b);
    assert.equal(look(b).peaks.length, 1);
    S.ruleFieldSig.value = ctx.ruleField = c; show(c, true);
    assert.equal(look(c).peaks.length, 1, "没经过演算的落笔（手动档）：沿用上一份峰表，不闪");
    S.ruleFieldSig.value = null; ctx.ruleField = later;
    assert.equal(look(c).peaks.length, 1, "算完才换的那种（拨年、应用造山）：屏上没变，数字也不动");
    assert.ok(look(c).lines > 0);
    S.ruleFieldSig.value = later; show(later);
    assert.ok(look(later).lines > 0);
    assert.deepEqual(look(later).peaks, [], "算完换上的那一帧：地形与落定的场同时换，旧峰表已经不是这份地形的");
    S.spotTableSig.value = table(later);
    assert.equal(look(later).peaks.length, 1);
  });
  it("出图只标这份地形自己的山顶：落笔之后新峰表还没到，屏上沿用、图里不写旧数字", async () => {
    S.layersSig.value = { ...S.layersSig.peek(), spots: true };
    Object.assign(ctx.view, { degPerPx: 0.0005 });
    const a = hill(20, 8, 0.8), b = hill(20, 8, 0.9), peaks = (): number => texts.filter(q => String(q.ink).startsWith("rgba(70,52,28") && /^\d+$/.test(q.t)).length;
    S.ruleFieldSig.value = ctx.ruleField = a; show(a); S.spotTableSig.value = table(a);
    S.ruleFieldSig.value = ctx.ruleField = b; show(b, true);
    assert.equal(look(b).peaks.length, 1, "前置：屏上沿用上一份");
    texts = []; ctx.repaint!(true);
    assert.equal(peaks(), 0);
    S.spotTableSig.value = table(b);
    texts = []; ctx.repaint!(true);
    assert.equal(peaks(), 1);
  });
});

describe("出图的等高距与屏上是同一档", () => {
  it("侵蚀还在算：屏上仍按上一份落定的场取档，不落到过渡场上", () => {
    S.ruleFieldSig.value = ctx.ruleField = ramp(0.05);   // 每像素 10 m：下限 6 m＝地板 10
    assert.equal(paint(), 10);
    S.ruleFieldSig.value = null; ctx.ruleField = ramp(1);   // 过渡合成，陡得多
    assert.equal(paint(), 10);
  });

  it("「整幅」出图之后，屏上还是原来那一档（换档的迟滞不被临时取景改掉）", async () => {
    S.ruleFieldSig.value = ctx.ruleField = ramp(0.1);
    host.setView({ lon0: 0.32, lat0: 0.08, degPerPx: 0.00016 });
    const near = Math.round(paint());                       // 每像素 16 m：下限 19.2 m
    host.setView({ lon0: 0.32, lat0: 0.08, degPerPx: 0.00018 });
    const held = Math.round(paint());                       // 21.6 m：没超过 20 的 1.15 倍，留在细档
    assert.deepEqual([near, held], [20, 20], "前置：屏上停在迟滞带里");
    await exportPng(true, 1);
    assert.ok(steps.some(s => Math.round(s) !== 20), "前置：整幅取景用的是别的档");
    assert.equal(Math.round(steps[steps.length - 1]), 20, "收尾那一帧");
    assert.equal(Math.round(paint()), 20, "再画一帧也不变");
  });

  it("「整幅」出图之后视角原样放回：检查器滑开让图幅偏在一边时也不归中", async () => {
    host.setView({ lon0: 0.05, lat0: 0.03, degPerPx: 0.0011 }, "hold");
    const v = { ...ctx.view };
    assert.equal(v.lon0, 0.05, "前提：停在图幅取景不会停的位置上");
    await exportPng(true, 1);
    assert.deepEqual({ ...ctx.view }, v);
  });

  it("「整幅」出图取哪一档与屏上停在哪一档无关", async () => {
    S.ruleFieldSig.value = ctx.ruleField = ramp(0.1);
    const whole = async (degPerPx: number): Promise<number> => { host.setView({ lon0: 0.32, lat0: 0.08, degPerPx }); paint(); await exportPng(true, 1); return Math.round(steps[0]); };
    assert.equal(await whole(0.0001), await whole(0.0008));
  });
});

describe("出图面板预告的像素数就是出来的那张图", () => {
  const plan = (whole: boolean, exportScale: 1 | 2 | 3 | 4) => { S.uiPrefsSig.value = { ...S.uiPrefsSig.peek(), exportFrame: whole, exportScale }; return S.libActionsSig.peek()!.exportPlan()!; };
  const size = async (whole: boolean, k: 1 | 2 | 3 | 4): Promise<[number, number]> => { made = []; await exportPng(whole, k); const c = made[made.length - 1]; return [c.width, c.height]; };
  /** 出图合成的那一刻浏览器给没给出图片 */
  const blobs = (b: Blob | null): void => { G.document = { ...(G.document as object), createElement: (tag: string) => { const c = tag === "a" ? { click: noop } : { ...fakeCanvas(), toBlob: (cb: (x: Blob | null) => void) => cb(b) }; if (tag !== "a") made.push(c as HTMLCanvasElement); return c; } }; };

  it("当前视野与整幅、各档清晰度；看一眼不动屏上的视角", async () => {
    S.ruleFieldSig.value = ctx.ruleField = ramp(0.05);
    Object.assign(ctx.view, { lon0: 0.2, lat0: 0.03, degPerPx: 0.0001 });
    for (const whole of [false, true]) for (const k of [1, 2, 3, 4] as const) {
      const v = { ...ctx.view }, p = plan(whole, k);
      assert.deepEqual(ctx.view, v);
      assert.deepEqual([p.want, p.k, p.whole], [k, k, whole]);
      assert.deepEqual([p.w, p.h], await size(whole, k), `${whole ? "整幅" : "当前视野"} ×${k}`);
    }
    assert.deepEqual([plan(false, 2).w, plan(false, 2).h], [1600, 1200]);
  });
  it("超出画布上限：预告实得的倍数与像素数", async () => {
    ctx.R = { ...ctx.R!, maxDim: () => 1200 };
    const p = plan(false, 4);
    assert.deepEqual([p.want, p.k, p.w, p.h], [4, 1.5, 1200, 900]);
    assert.deepEqual([1200, 900], await size(false, 4));
  });
  it("地形渲染还没到手：没有预告", () => { ctx.R = null; assert.equal(plan(false, 1), null); });
  it("回执报用了哪一档；没合成出来就说没成功", async () => {
    S.ruleFieldSig.value = ctx.ruleField = ramp(0.05);
    const url = globalThis.URL as unknown as { createObjectURL: unknown; revokeObjectURL: unknown }, was = [url.createObjectURL, url.revokeObjectURL], doc = G.document;
    url.createObjectURL = () => "blob:"; url.revokeObjectURL = noop;
    const warn = console.warn; console.warn = noop;   // 空图片标不上物理密度，照出
    try {
      blobs(new Blob([]));
      await exportPng(false, 2);
      assert.equal(S.toastSig.peek()!.text, "已导出 PNG：清晰度 ×2 · 当前视野 · 1600 × 1200 像素");
      ctx.R = { ...ctx.R!, maxDim: () => 1200 };
      await exportPng(false, 4);
      assert.equal(S.toastSig.peek()!.text, "已导出 PNG：清晰度 ×1.5（超出本机画布上限，没到 ×4） · 当前视野 · 1200 × 900 像素");
      blobs(null);
      await exportPng(false, 1);
      assert.match(S.toastSig.peek()!.text, /^出图没有成功/);
      assert.equal(S.toastSig.peek()!.err, true);
    } finally { [url.createObjectURL, url.revokeObjectURL] = was; G.document = doc; console.warn = warn; }
  });
});
