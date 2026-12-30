/* 帧循环的空闲降频（shell/frame）：指纹 stamp() 没变就跳帧，所以 paint() 与 hud 读到的每个来源都必须也进指纹——漏一项＝改了它要等保底帧才上屏。
   node 下真跑帧循环：signal 按原型上的 value / peek 记读取，ctx、相机、指针、自动保存按 Proxy 记顶层键；
   逐个界面态画一帧，再比「画了的那一帧读到的」与「跳过的那一帧（只跑了指纹）读到的」。 */
import { describe, it, before, mock } from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/app/state.ts";
import { createHost, type Host } from "../src/shell/host.ts";
import { landWorld } from "../src/shell/orchestrate.ts";
import { startFrameLoop } from "../src/shell/frame.ts";
import { normalizeWorld } from "../src/core/world.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";
import type { LibraryIO } from "../src/shell/library.ts";
import type { PointerView } from "../src/shell/pointer.ts";
import type { RuleField } from "../src/core/elev.ts";

/** 画了不进指纹、按设计由别的指纹项兜住的来源；新加一项必须写明由谁兜 */
const DERIVED: Record<string, string> = {
  "sig:isTacSig": "computed，只读 worldSig",
  "sig:selWaterSig": "computed，只读 selSig、worldSig 与 watersSig",
  "ctx:meta": "就是 worldSig 那张图的 meta（开图与撤销由 boot 同步引用），换引用随 worldSig、原地改随 editVerSig",
};

/* —— 记读取 —— */
let rec: Set<string> | null = null;
/* 原型上的 value 不可重定义：逐个导出的 signal 实例挂自有访问器，读写仍转给原型那一份 */
for (const [k, v] of Object.entries(S)) {
  if (!v || typeof v !== "object" || !("peek" in v)) continue;
  let p: object | null = Object.getPrototypeOf(v), d: PropertyDescriptor | undefined;
  while (p && !(d = Object.getOwnPropertyDescriptor(p, "value"))) p = Object.getPrototypeOf(p);
  const peek = (v as { peek: () => unknown }).peek;
  Object.defineProperty(v, "value", { configurable: true, get() { rec?.add("sig:" + k); return d!.get!.call(this); }, set(x: unknown) { d!.set!.call(this, x); } });
  Object.defineProperty(v, "peek", { configurable: true, value() { rec?.add("sig:" + k); return peek.call(v); } });
}
/** 顶层键读取记成「tag:键」；sub 里列的键返回同样记读取的子对象（身份稳定） */
function tracked<T extends object>(o: T, tag: string, sub: Record<string, string> = {}): T {
  const kids = new Map<string, unknown>();
  return new Proxy(o, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r);
      if (typeof k !== "string") return v;
      rec?.add(tag + ":" + k);
      if (k in sub && v && typeof v === "object") {
        if (!kids.has(k)) kids.set(k, tracked(v as object, sub[k]));
        return kids.get(k);
      }
      return v;
    }
  });
}

/* —— 最小 DOM 与 2D 上下文：只为让 paint 与 hud 真跑完 —— */
const noop = (): undefined => undefined;
function fake2d(canvas: object): CanvasRenderingContext2D {
  const special: Record<string, unknown> = {
    measureText: (s: string) => ({ width: String(s).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({ setTransform: noop }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getLineDash: () => [], isPointInPath: () => false
  };
  const store: Record<string, unknown> = { canvas };
  return new Proxy(store, {
    get: (o, k) => typeof k !== "string" ? undefined : k in o ? o[k] : k in special ? special[k] : noop,
    set: (o, k, v) => { if (typeof k === "string") o[k] = v; return true; }
  }) as unknown as CanvasRenderingContext2D;
}
const fakeCanvas = (): HTMLCanvasElement => {
  const c: Record<string, unknown> = { width: 800, height: 600, style: {} };
  const g = fake2d(c);
  c.getContext = () => g;
  return c as unknown as HTMLCanvasElement;
};
const els: Record<string, unknown> = {};
(globalThis as { document?: unknown }).document = {
  getElementById: (id: string) => (els[id] ||= { dataset: {}, textContent: "", title: "", value: "", style: {}, clientWidth: 800, clientHeight: 600, classList: { toggle: noop } }),
  createElement: () => fakeCanvas()
};

/* —— 帧循环：rAF 由测试逐帧拨，performance.now 由测试给 —— */
let clock = 0, next: (() => void) | null = null, paints = 0, renders = 0;
const ptrRaw: { mxy: [number, number] | null; opStroke: { pts: [number, number][]; lastX: number; lastY: number; free?: "river" | "wall" } | null; boxSel: { x0: number; y0: number; x1: number; y1: number; moved: boolean } | null } = { mxy: null, opStroke: null, boxSel: null };
const W0 = normalizeWorld({
  meta: { 名称: "战", worldModel: "sphere", terrain: "plain", mapKind: "tactical", relief: 0,
    bbox: { lonMin: 100, lonMax: 100.1, latMin: 30, latMax: 30.1 } },
  nodes: [{ id: "a", 名称: "甲", type: "city", lon: 100.03, lat: 30.03 }, { id: "b", 名称: "乙", type: "city", lon: 100.07, lat: 30.06 }],
  factions: [{ id: "f", 名称: "红", color: "#c33", paint: [{ cells: [[3, 3], [3, 4]] }] }],
  ops: [{ kind: "fire", side: "f", pts: [[100.03, 30.03], [100.07, 30.06]], since: 5, until: 6 }]
});
let ctxRaw: Record<string, unknown>;

/** 拨 dt 毫秒走一帧；返回这一帧读到的来源与是否画了 */
function step(dt: number): { reads: Set<string>; painted: boolean } {
  clock += dt;
  const f = next!; next = null;
  const p0 = paints;
  rec = new Set();
  try { f(); } finally { /* rec 在下面取走 */ }
  const reads = rec; rec = null;
  const err = (els.err as { textContent?: string } | undefined)?.textContent;
  assert.ok(!err, "帧内异常：" + err);
  return { reads, painted: paints > p0 };
}
/** 进入「空闲且未到保底节拍」：画一帧（保底）再画一帧（保底），下一帧必须跳过；返回跳过那帧的读取＝指纹的读取 */
function settle(): Set<string> {
  step(1100); step(1100);
  const s = step(50);
  assert.equal(s.painted, false, "空闲且离上一帧不到 250 ms：应跳帧");
  return s.reads;
}

before(() => {
  mock.method(performance, "now", () => clock);
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (cb: () => void) => { next = cb; return 1; };
  ctxRaw = {
    canvas: fakeCanvas(), ov: fakeCanvas(),
    routeClient: { usingWorker: true, setContext: noop, erode: () => new Promise(() => {}), cancelErode: noop, erodeUltra: () => new Promise(() => {}), cancelUltra: noop },
    DPR: 1, meta: {}, view: { lon0: 100.05, lat0: 30.05, degPerPx: 0.0002 },
    grid: null, elevField: null, ruleField: null, tileLayer: null, wsurf: null,
    R: { kind: "gl", render: () => { renders++; }, rendererName: () => "假渲染器", uploadGrid: noop, uploadTiles: noop },
    builtFor: null, repaint: null, onReframe: null,
    lib: null, mapId: null, baseVer: null, source: "browser", folderDir: null, fcache: {},
    bootNote: "", savedAt: null, saveErr: null, libOpen: false
  };
  const ctx = tracked(ctxRaw, "ctx", { view: "view" }) as unknown as ShellCtx;
  const host0 = createHost(ctx);
  S.worldSig.value = W0;
  landWorld(ctx, W0, "t1", 0);
  host0.rebuildIfNeeded();
  assert.ok(ctx.grid, "开图后有类型网格");
  const host: Host = { ...host0, syncTiles: () => { paints++; host0.syncTiles(); } };
  const autosave = tracked({ pending: false } as Record<string, unknown>, "autosave");
  startFrameLoop(ctx, host, { autosave } as unknown as LibraryIO, tracked(ptrRaw, "ptr") as unknown as PointerView);
});

/** 一个界面态：先回到浏览态再按 f 布置 */
function reset(): void {
  S.modeSig.value = "browse"; S.editSubSig.value = "select"; S.terrainAxisSig.value = "lf"; S.upliftModeSig.value = "sculpt";
  S.selSig.value = null; S.hoverSig.value = null; S.opDrawSig.value = null; S.linkFromSig.value = null; S.paintFactionSig.value = null; S.brushEraseSig.value = false; S.heightWipeSig.value = false;
  S.saveConflictSig.value = null; S.readOnlySig.value = false; S.playingSig.value = false; S.playClockSig.value = null; S.yearSig.value = 0;
  Object.assign(ptrRaw, { mxy: null, opStroke: null, boxSel: null });
  Object.assign(ctxRaw, { lib: null, source: "browser", folderDir: null, saveErr: null, savedAt: null });
}
const STATES: [string, () => void][] = [
  ["浏览", () => {}],
  ["选中地点、悬停另一个", () => { S.selSig.value = { kind: "node", id: "a" }; S.hoverSig.value = W0.nodes[1]; }],
  ["选中一片水", () => { S.selSig.value = { kind: "water", lon: 100.05, lat: 30.05 }; }],
  ["选中连线位与部队位（hud 的三个分支）", () => { S.selSig.value = { kind: "unit", id: "none" }; }],
  ["播放中、有开火线在打", () => { S.yearSig.value = 5.5; S.playingSig.value = true; S.playClockSig.value = clock; }],
  ["量距", () => { S.modeSig.value = "measure"; }],
  ["寻路", () => { S.modeSig.value = "route"; }],
  ["涂域（有涂层、光标在图上）", () => { S.modeSig.value = "edit"; S.editSubSig.value = "paint"; S.paintFactionSig.value = "f"; ptrRaw.mxy = [400, 300]; }],
  ["地形 · 高程 · 造山", () => { S.modeSig.value = "edit"; S.editSubSig.value = "terrain"; S.terrainAxisSig.value = "height"; S.upliftModeSig.value = "peak"; ptrRaw.mxy = [400, 300]; }],
  ["地形 · 高程 · 擦回原样", () => { S.modeSig.value = "edit"; S.editSubSig.value = "terrain"; S.terrainAxisSig.value = "height"; S.heightWipeSig.value = true; ptrRaw.mxy = [400, 300]; }],
  ["地形 · 气候页（战术图退回地貌）", () => { S.modeSig.value = "edit"; S.editSubSig.value = "terrain"; S.terrainAxisSig.value = "clim"; ptrRaw.mxy = [400, 300]; }],
  ["画作战线", () => { S.modeSig.value = "edit"; S.opDrawSig.value = { evId: "e", kind: "attack" }; ptrRaw.opStroke = { pts: [[100.02, 30.02], [100.04, 30.03]], lastX: 0, lastY: 0 }; ptrRaw.mxy = [420, 310]; }],
  ["自由画河", () => { S.modeSig.value = "edit"; ptrRaw.opStroke = { pts: [[100.02, 30.02], [100.04, 30.03]], lastX: 0, lastY: 0, free: "river" }; ptrRaw.mxy = [420, 310]; }],
  ["布景橡皮", () => { S.modeSig.value = "edit"; S.editSubSig.value = "decor"; S.brushEraseSig.value = true; ptrRaw.mxy = [400, 300]; }],
  ["连线起点到光标", () => { S.modeSig.value = "edit"; S.editSubSig.value = "link"; S.linkFromSig.value = "a"; ptrRaw.mxy = [400, 300]; }],
  ["框选", () => { S.modeSig.value = "edit"; ptrRaw.boxSel = { x0: 100, y0: 100, x1: 300, y1: 250, moved: true }; }],
  ["文件夹图库、保存失败", () => { Object.assign(ctxRaw, { lib: {}, source: "folder", folderDir: { name: "地图" }, saveErr: { message: "坏" } }); }],
  ["只读分享", () => { S.readOnlySig.value = true; Object.assign(ctxRaw, { lib: {} }); }],
  ["已保存", () => { Object.assign(ctxRaw, { lib: {}, savedAt: new Date(2026, 0, 1, 9, 5) }); }]
];

describe("帧循环指纹：paint() 与 hud 读到的来源都在 stamp() 里", () => {
  for (const [name, f] of STATES) {
    it(name, () => {
      reset(); f();
      const drawn = step(1100);
      assert.ok(drawn.painted, "离上一帧 1100 ms：应画");
      const stamped = settle();
      const missing = [...drawn.reads].filter(k => !stamped.has(k) && !(k in DERIVED)).sort();
      assert.deepEqual(missing, [], "这些来源进了画面或 hud、却不在指纹里（改了它画面要等保底帧）");
    });
  }

  it("跳帧窗口里改指纹里的一项，下一帧就画；什么都没改则继续跳", () => {
    reset(); S.modeSig.value = "edit"; S.editSubSig.value = "decor"; S.brushEraseSig.value = true; ptrRaw.mxy = [400, 300];
    settle();
    assert.equal(step(50).painted, false, "没改：照旧跳帧");
    S.decorEraseSig.value = S.decorEraseSig.peek() + 1;
    assert.equal(step(50).painted, true, "改了布景橡皮半径：下一帧就画");
    ptrRaw.mxy = [401, 300];
    assert.equal(step(50).painted, true, "光标动了：下一帧就画");
  });

  it("停在相位上的那一拍（图上时刻不动）：有开火线在打就跟着播放钟画，打完了与没有的不白画", () => {
    reset(); S.playingSig.value = true; S.yearSig.value = 5.5; S.playClockSig.value = clock;
    settle();
    S.playClockSig.value = clock + 16;
    assert.equal(step(16).painted, true, "在打：播放钟走一格就画");
    S.yearSig.value = 7; S.playClockSig.value = clock + 5000;
    step(16); settle();
    S.playClockSig.value = clock + 16;
    assert.equal(step(16).painted, false, "没有在打的：播放钟走了也不画");
  });

  it("屏上标没标出山顶，画完报给图例；峰表收走就报没有", () => {
    reset(); step(1100);
    const shown = ctxRaw.shown as { rule: RuleField }, rule0 = S.ruleFieldSig.peek(), f = shown.rule, data = f.data.slice(), top = Math.floor(f.rows / 2) * f.cols + Math.floor(f.cols / 2);
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) data[top + r * f.cols + c] = 1;
    const tall: RuleField = { ...f, data };
    assert.equal(S.peaksShownSig.peek(), false);
    try {
      ctxRaw.shown = { ...shown, rule: tall, kin: new WeakSet([tall]) }; S.ruleFieldSig.value = tall; S.spotTableSig.value = { f: tall, t: { idx: Int32Array.of(top), prom: Float32Array.of(Infinity) } };
      step(50);
      assert.equal(S.peaksShownSig.peek(), true);
      S.spotTableSig.value = null; step(50);
      assert.equal(S.peaksShownSig.peek(), false);
    } finally { ctxRaw.shown = shown; S.ruleFieldSig.value = rule0; S.spotTableSig.value = null; }
  });

  it("兜底表里的每一项确实在画面或 hud 里读到了（读不到就该删掉那条）", () => {
    const seen = new Set<string>();
    for (const [, f] of STATES) { reset(); f(); for (const k of step(1100).reads) seen.add(k); settle(); }
    assert.deepEqual(Object.keys(DERIVED).filter(k => !seen.has(k)), []);
    assert.ok(renders > 0, "地形渲染器被调到了（paint 真跑完了地形那一步）");
  });
});
