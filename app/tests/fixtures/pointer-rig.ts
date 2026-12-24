/* 在 Node 里真跑 shell/pointer：假 DOM 收下它挂的监听，事件由用例派发；host、app/state、拾取与投影都用真的，
   只有画布上下文、寻路 Worker 与地形渲染器是空的。一次只有一张图：每次 bootPointer 换掉上一张的全部监听。 */
import * as S from "../../src/app/state.ts";
import { createHost, type Host } from "../../src/shell/host.ts";
import { landWorld } from "../../src/shell/orchestrate.ts";
import { wireInteractions, type PointerView } from "../../src/shell/pointer.ts";
import { normalizeWorld } from "../../src/core/world.ts";
import { project, unproject, type ViewState } from "../../src/core/projection.ts";
import { LAYERS } from "../../src/core/constants.ts";
import type { ShellCtx } from "../../src/shell/ctx.ts";
import type { LibraryIO } from "../../src/shell/library.ts";
import type { World } from "../../src/core/types.ts";
import { fieldDraft } from "../../src/ui/liveform.ts";

type Fn = (e: unknown) => void;
type Mods = Partial<{ altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; button: number; buttons: number }>;
const noop = (): undefined => undefined;

/** 可见区（canvasWrap）在页面上的位置与 CSS 尺寸：面板开合改它（见 PointerRig.reflow） */
export const wrap = { l: 0, t: 0, w: 1000, h: 700 };
const winL: Record<string, Fn[]> = {};
interface FakeEl { style: Record<string, string>; innerHTML: string; textContent: string; on: Record<string, Fn[]> }
function el(): FakeEl & Record<string, unknown> {
  const on: Record<string, Fn[]> = {};
  return {
    on, style: {}, dataset: {}, innerHTML: "", textContent: "", title: "", value: "", width: 1000, height: 700,
    get clientWidth() { return wrap.w; }, get clientHeight() { return wrap.h; }, getBoundingClientRect: () => ({ left: wrap.l, top: wrap.t }),
    classList: { toggle: noop, add: noop, remove: noop }, focus: noop, select: noop, setPointerCapture: noop,
    addEventListener: (t: string, f: Fn) => { (on[t] ||= []).push(f); }
  };
}
const els: Record<string, FakeEl> = {};
const g = globalThis as unknown as Record<string, unknown>;
g.document = {
  getElementById: (id: string) => (els[id] ||= el()),
  createElement: () => Object.assign(el(), { getContext: () => ({ measureText: (s: string) => ({ width: String(s).length * 7 }) }) })
};
g.addEventListener = (t: string, f: Fn) => { (winL[t] ||= []).push(f); };
Object.assign(g, { devicePixelRatio: 1, innerWidth: 1000, innerHeight: 700 });
/** 批量删除的确认框：缺省答「是」，记下问过的话 */
export const asked: string[] = [];
g.confirm = (m: string) => { asked.push(m); return true; };
g.requestAnimationFrame = () => 1;
g.cancelAnimationFrame = noop;

export interface PointerRig {
  ctx: ShellCtx; host: Host; ptr: PointerView;
  down(x: number, y: number, o?: Mods): void;
  move(x: number, y: number, o?: Mods): void;
  up(x: number, y: number, o?: Mods): void;
  /** 挪到那里、按下、原地松手 */
  click(x: number, y: number, o?: Mods): void;
  /** 从一点按住拖到另一点再松手（中途分 n 步） */
  drag(x0: number, y0: number, x1: number, y1: number, o?: Mods, n?: number): void;
  fire(type: string, x: number, y: number, o?: object): void;
  /** 按键；返回它是不是拦了浏览器的默认行为 */
  key(key: string, o?: Mods & { code?: string; target?: object }): boolean;
  /** 可见区变成这样（检查器、抽屉开合；win＝连窗口也变了宽），画布随之重排 */
  reflow(to: Partial<typeof wrap>, win?: number): void;
  xy(lon: number, lat: number): [number, number];
  ll(x: number, y: number): [number, number];
  world(): World;
  cursor(): string;
  tip(): string;
}

/** 开一张图、接上真的指针交互。view 缺省＝图幅正中 0.0002°/px */
export function bootPointer(world: object, view: Partial<ViewState> = {}): PointerRig {
  for (const k of Object.keys(winL)) delete winL[k];
  Object.assign(wrap, { l: 0, t: 0, w: 1000, h: 700 }); g.innerWidth = 1000;
  asked.length = 0;
  const canvas = el(), none = (): Promise<unknown> => new Promise(noop);
  const ctx = {
    canvas, ov: el(), DPR: 1, meta: {}, view: { lon0: 0, lat0: 0, degPerPx: 0.0002 },
    routeClient: { usingWorker: true, setContext: noop, erode: none, cancelErode: noop, erodeUltra: none, cancelUltra: noop, meso: none, cancelMeso: noop, erodeTile: none, cancelTiles: noop },
    R: { kind: "gl", render: noop, rendererName: () => "假", uploadGrid: noop, uploadTiles: noop },
    grid: null, elevField: null, ruleField: null, tileLayer: null, wsurf: null, builtFor: null, repaint: noop, onReframe: null,
    lib: null, mapId: "t", baseVer: null, source: "browser", folderDir: null, fcache: {}, bootNote: "", savedAt: null, saveErr: null, libOpen: false
  } as unknown as ShellCtx;
  const host = createHost(ctx), w = normalizeWorld(world), bb = w.meta.bbox!;
  S.readOnlySig.value = false;
  S.modeSig.value = "browse"; S.editSubSig.value = "select";
  S.brushEraseSig.value = false; S.brushSizeSig.value = 4; S.terrainAxisSig.value = "lf"; S.linkTypeSig.value = "road"; S.linkFreeSig.value = false;
  S.paintFactionSig.value = null; S.paintLayerSig.value = 0; S.decorKindSig.value = "tree"; S.decorSizeSig.value = 1;
  S.eraNewSig.value = { on: false, since: null, until: null };
  S.layersSig.value = Object.fromEntries(LAYERS.filter(l => S.IMPL_LAYERS.includes(l.id)).map(l => [l.id, l.on]));
  landWorld(ctx, w, "t", 0);
  S.toastSig.value = null;
  host.rebuildIfNeeded();
  Object.assign(ctx.view, { lon0: (bb.lonMin + bb.lonMax) / 2, lat0: (bb.latMin + bb.latMax) / 2, degPerPx: 0.0002 }, view);
  host.resize();
  const ptr = wireInteractions(ctx, host, { hideHome: noop } as unknown as LibraryIO, { resetView: host.resetView, fieldDraft });
  let held = 0;
  const ev = (x: number, y: number, o: object): object => ({ offsetX: x, offsetY: y, clientX: x, clientY: y, button: 0, buttons: held, pointerId: 1,
    altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault: noop, ...o });
  const fire = (t: string, x: number, y: number, o: object = {}): void => { for (const f of (canvas.on[t] || [])) f(ev(x, y, o)); };
  const rig: PointerRig = {
    ctx, host, ptr, fire,
    down(x, y, o = {}) { held = o.button === 1 ? 4 : o.button === 2 ? 2 : 1; fire("pointerdown", x, y, { buttons: held, ...o }); },
    move(x, y, o = {}) { fire("pointermove", x, y, o); },
    up(x, y, o = {}) { held = 0; fire("pointerup", x, y, { buttons: 0, ...o }); },
    click(x, y, o = {}) { rig.move(x, y); rig.down(x, y, o); rig.up(x, y, o); },
    drag(x0, y0, x1, y1, o = {}, n = 4) {
      rig.move(x0, y0); rig.down(x0, y0, o);
      for (let i = 1; i <= n; i++) rig.move(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, o);
      rig.up(x1, y1, o);
    },
    key(key, o = {}) {
      let prevented = false;
      const e = { key, code: "", target: { tagName: "BODY", getAttribute: () => null }, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0, preventDefault() { prevented = true; }, ...o };
      for (const f of winL.keydown || []) f(e);
      return prevented;
    },
    reflow(to, win) { Object.assign(wrap, to); if (win) g.innerWidth = win; host.resize(); },
    xy: (lon, lat) => project(host.cam(), lon, lat),
    ll: (x, y) => unproject(host.cam(), x, y),
    world: () => S.worldSig.value!,
    cursor: () => canvas.style.cursor || "",
    tip: () => els.tip.style.display === "none" ? "" : els.tip.innerHTML
  };
  return rig;
}

/** 0.3° 见方的平面战术图（每像素 0.0002° 时整幅 1500 px，视口里装不下、可以平移） */
export const tacWorld = (over: object = {}, meta: object = {}): object => ({
  meta: { 名称: "战", worldModel: "flat", kmPerDeg: 111.19, terrain: "plain", mapKind: "tactical", relief: 0, erode: "none", bbox: { lonMin: 100, lonMax: 100.3, latMin: 30, latMax: 30.3 }, ...meta },
  nodes: [], factions: [], edges: [], units: [], ...structuredClone(over)   // 世界是原地改的：几个用例共用一份夹具会串
});
export const city = (id: string, lon: number, lat: number, over: object = {}): object => ({ id, 名称: id, type: "city", lon, lat, ...over });
export const unit = (id: string, lon: number, lat: number, over: object = {}): object => ({ id, 名称: id, kind: "linf", arm: "land", strength: 1000, track: [{ t: 0, lon, lat }], ...over });
