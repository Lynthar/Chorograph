/* 帧绘制（shell/frame）交出去的东西：给渲染器的等高距（出图走真的合成 shell/library）、画到叠加层上的编辑示意落在哪。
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
import { coarseField, waterSurface, type RuleField } from "../src/core/elev.ts";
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
/** 只为让绘制与合成真跑完的画布：量字给固定宽，记下落笔的位置，其余方法都是空的 */
function fakeCanvas(): HTMLCanvasElement {
  let path: [number, number][] = [];
  const put = (ps: [number, number][]): void => { for (const [x, y] of ps) marks.push({ x, y, fill: store.fillStyle, stroke: store.strokeStyle }); };
  const at = (x: number, y: number): void => { path.push([x, y]); };
  const store: Record<string, unknown> = { measureText: (s: string) => ({ width: String(s).length * 7 }), getLineDash: () => [],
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
  S.layersSig.value = { ...S.layersSig.peek(), terrain: true, contour: true };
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
    const w: World = { ...G0 };
    for (const lon of [174, -174]) paintClimatePath(w, [[lon, 0]], 1, 0);
    bothSides(seen(w, hexA(CLIMATE_SWATCH[CLIMATE_ORDER[0]], 1).slice(0, 12)));
  });
  it("造山目标", () => {
    edit("terrain"); S.terrainAxisSig.value = "height"; S.upliftModeSig.value = "peak";
    bothSides(seen({ ...G0, meta: { ...G0.meta, terrain: "auto", genVer: 2, genSeed: 6 }, upliftDraft: [{ lon: 172.5, lat: 2.5, step: 5, peakM: 3000 }, { lon: -172.5, lat: 2.5, step: 5, peakM: 3000 }] } as World, "rgba(194,87,27"));
  });
  for (const [name, col, set] of [
    ["画作战线", "#b0202a", () => { S.opDrawSig.value = { evId: null, kind: "attack" }; ptr.opStroke = { pts: [[174, 0], [-174, 2]], lastX: 0, lastY: 0 }; }],
    ["画河", EDGE_STYLE.river.color, () => { ptr.opStroke = { pts: [[174, 0], [-174, 2]], lastX: 0, lastY: 0, free: "river" }; }],
  ] as const) it(`${name}的预览`, () => { edit("select"); set(); bothSides(seen(G0, col)); });
  it("量距", () => { S.modeSig.value = "measure"; S.routePtsSig.value = [{ lon: 174, lat: 0 }, { lon: -174, lat: 2 }]; bothSides(seen(G0, "#b0202a")); });
});

describe("出图的等高距与屏上是同一档", () => {
  it("侵蚀还在算时出图：线与高程数字都按上一份落定的场取档，不落到过渡场上", async () => {
    S.ruleFieldSig.value = ctx.ruleField = ramp(0.05);   // 每像素 10 m：下限 6 m＝地板 10
    assert.equal(paint(), 10);
    S.ruleFieldSig.value = null; ctx.ruleField = ramp(1);   // 演算中：屏上是过渡合成，陡得多
    assert.equal(paint(), 10, "屏上沿用上一份");
    for (const k of [1, 2] as const) {
      await exportPng(false, k);
      assert.ok(steps.length > 0, "出图画过地形");
      assert.deepEqual([...new Set(steps.map(Math.round))], [10], `×${k} 出图里每一次画地形都是屏上那一档`);
    }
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
