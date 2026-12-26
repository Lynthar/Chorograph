/* 两个地形渲染器认不认得出「输入变了」：渲染选项的每一项换了值，留着上一帧的那台画出来要与新开的一台一样；
   场经没经侵蚀只认它自己的标记。画布与 WebGL 上下文是替身：CPU 比瓦片像素，GL 比收到的 uniform 与重画次数。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createTerrainCPU } from "../src/render/terrainCPU.ts";
import { createTerrainGL } from "../src/render/terrainGL.ts";
import { climLook, floeOf, snowSpec } from "../src/render/material.ts";
import { riverSet, riverThr } from "../src/render/rivers.ts";
import { zoneLooks, zoneWeights } from "../src/render/zones.ts";
import type { TerrainRenderer, TerrainRenderOpts, TerrainZones } from "../src/render/renderer.ts";
import { zoneGeom, zoneIndex } from "../src/core/climzone.ts";
import { coarseField, waterSurface, type ElevField } from "../src/core/elev.ts";
import { buildGridCells } from "../src/core/grid.ts";
import type { BBox, Climate, Meta, World } from "../src/core/types.ts";
import { fakeGL } from "./fixtures/gl.ts";

const G = globalThis as Record<string, unknown>;
G.ImageData = class { data: Uint8ClampedArray; width: number; height: number; constructor(w: number, h: number) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
G.localStorage = { getItem: () => null, setItem: () => undefined };
type Img = { data: Uint8ClampedArray; width: number; height: number };
/** 2d 画布的替身：putImageData 真写像素；drawImage 只记贴的是哪张瓦片、贴在哪 */
class Canvas2D {
  px = new Uint8ClampedArray(0); w = 0; h = 0; stuck: { px: Uint8ClampedArray; at: number[] }[] = []; fillStyle = ""; bg = "";
  constructor(w = 0, h = 0) { this.w = w; this.h = h; this.size(); }
  size(): void { this.px = new Uint8ClampedArray(this.w * this.h * 4); }
  get width(): number { return this.w; } set width(v: number) { this.w = v; this.size(); }
  get height(): number { return this.h; } set height(v: number) { this.h = v; this.size(); }
  getContext(kind: string): unknown { return kind === "2d" ? this : fakeGL(); }
  createImageData(w: number, h: number): Img { return new (G.ImageData as new (w: number, h: number) => Img)(w, h); }
  putImageData(im: Img, x: number, y: number, dx = 0, dy = 0, dw = im.width, dh = im.height): void {
    for (let r = dy; r < dy + dh; r++) this.px.set(im.data.subarray((r * im.width + dx) * 4, (r * im.width + dx + dw) * 4), ((y + r) * this.w + x + dx) * 4);
  }
  fillRect(): void { this.stuck = []; this.bg = this.fillStyle; }
  drawImage(cv: Canvas2D, ...at: number[]): void { this.stuck.push({ px: cv.px, at }); }
  /** 屏上此刻是什么：推演底图的像素，或底色加瓦片的像素与位置 */
  shot(flat: boolean): string {
    const h = createHash("sha1").update(flat ? this.px : this.bg);
    if (!flat) for (const s of this.stuck) h.update(s.px).update(s.at.join());
    return h.digest("hex");
  }
}
G.document = { createElement: () => new Canvas2D() };

/* 0.4°×0.3°、每度 100 km、1.1 km 一格：自西向东是海、沼泽、森林、荒漠、山地，高程一路升到雪线以上 */
const META: Meta = { worldModel: "flat", kmPerDeg: 100, elevUnitM: 1000, mapKind: "tactical", terrain: "plain", relief: 0, gridN: 40, bbox: { lonMin: 100, lonMax: 100.4, latMin: 30, latMax: 30.3 } };
const BAND = ["water", "marsh", "plain/forest", "plain/desert", "mountains"];
const plain = buildGridCells(META, [], 0), STEP = plain.step;
const grid = buildGridCells(META, plain.cells.flatMap((row, r) => row.map((_, c) => ({ lon: 100 + (c + 0.5) * STEP, lat: 30 + (r + 0.5) * STEP, t: BAND[Math.min(4, c < 10 ? 0 : Math.floor((c - 5) / 5))], step: STEP }))), 0);
const N = grid.rows * grid.cols, WS = waterSurface(META, grid);
const ELEV = Float32Array.from({ length: N }, (_, i) => { const c = i % grid.cols, r = Math.floor(i / grid.cols); return c < 10 ? -0.3 : 0.02 + ((c - 10) / 12) ** 2 * 1.5 + 0.03 * ((c * 7 + r * 5) % 4); });
const FIELD = coarseField(grid, ELEV);
const VIEW: BBox = { lonMin: 100.07, lonMax: 100.29, latMin: 30.05, latMax: 30.215 };
const PX: [number, number] = [88, 66], DPP = (VIEW.lonMax - VIEW.lonMin) / PX[0];

/** 气候分区：西半 a、东半 b；spot＝视野偏东处另有一格是它 */
const zones = (a: Climate, b: Climate, spot = b): TerrainZones => {
  const g = zoneGeom(META), at = (c: number, r: number): Climate => c === 8 && r === 4 ? spot : c < g.cols / 2 ? a : b;
  return { wt: zoneWeights({ ...g, z: Uint8Array.from({ length: g.cols * g.rows }, (_, i) => zoneIndex(at(i % g.cols, Math.floor(i / g.cols)))), key: "", painted: null, derivedLand: null }, 100, 1), looks: zoneLooks(META) };
};
const river = (widthM: number): TerrainRenderOpts["rivers"] => {
  const w = { meta: META, edges: [{ type: "river", from: "", to: "", pts: [[100.32, 30.1], [100.2, 30.16], [100.12, 30.12]], widthM }] } as unknown as World;
  return { set: riverSet(META, w, 0, DPP)!, thr: riverThr(DPP) };
};
const ice = climLook({ ...META, climate: "ice" });
/** 一帧的底子；每一项只在它自己那几条里另换 */
const BASE: TerrainRenderOpts = { contour: true, cStep: 0.2, dpr: 1, gain: 0.02, px: PX };
type Case = { base?: TerrainRenderOpts; alt: TerrainRenderOpts };
/** 每个渲染选项换一次值（base＝这一项要先摆成什么样才看得出它）。新加选项漏了这里＝类型检查红 */
const CASES: Record<keyof TerrainRenderOpts, Case[]> = {
  flat: [{ alt: { flat: true } }],
  contour: [{ alt: { contour: false } }],
  wrap: [{ base: { clim: ice, floe: floeOf(DPP, 1) }, alt: { wrap: true } }],
  cStep: [{ alt: { cStep: 0.5 } }],
  paper: [{ alt: { paper: true } }],
  pools: [{ alt: { pools: true } }],
  beach: [{ alt: { beach: false } }],
  slopeK: [{ alt: { slopeK: 0.02 } }],
  snow: [{ alt: { snow: snowSpec(META) } }, { base: { snow: snowSpec(META) }, alt: { snow: { ...snowSpec(META), base: 1 } } },
    { base: { snow: { base: 1, lat: false, refM: 0, unitM: 1000 } }, alt: { snow: { base: 1, lat: true, refM: 0, unitM: 1000 } } }],
  clim: [{ alt: { clim: climLook({ ...META, climate: "boreal" }) } }, { base: { clim: climLook({ ...META, climate: "boreal" }) }, alt: { clim: climLook({ ...META, climate: "arid" }) } }],
  zones: [{ alt: { zones: zones("arid", "boreal") } }, { base: { zones: zones("arid", "boreal") }, alt: { zones: zones("arid", "tropical") } },
    { base: { zones: zones("arid", "boreal") }, alt: { zones: zones("arid", "boreal", "polar") } },
    { base: { zones: zones("arid", "boreal") }, alt: { zones: { ...zones("arid", "boreal"), looks: zoneLooks({ ...META, climate: "tropical", elevUnitM: 2000 }) } } }],
  rivers: [{ alt: { rivers: river(3000) } }, { base: { rivers: river(3000) }, alt: { rivers: river(1500) } }],
  floe: [{ base: { clim: ice, floe: [16, 1] }, alt: { floe: [32, 1] } }, { base: { clim: ice, floe: [16, 1] }, alt: { floe: [16, 0.3] } }, { base: { zones: zones("ice", "arid"), floe: [16, 1] }, alt: { floe: [32, 1] } }],
  gain: [{ alt: { gain: 0.05 } }],
  dpr: [{ alt: { dpr: 2 } }],
  px: [{ alt: { px: [80, 60] } }]
};

const upload = (R: TerrainRenderer, field: ElevField): TerrainRenderer => { R.uploadGrid(grid, WS, field, FIELD); return R; };
/** 新开一台 CPU 渲染器；draw 画一帧、返回屏上的样子 */
function cpu(field: ElevField = FIELD): (o: TerrainRenderOpts) => string {
  const cv = new Canvas2D(...PX), R = upload(createTerrainCPU(cv as unknown as HTMLCanvasElement)!, field);
  return o => { R.render(VIEW, o); return cv.shot(!!o.flat); };
}
/** 新开一台 WebGL 渲染器；got＝各 uniform 此刻的值，draws＝重画过几次 */
async function webgl(field: ElevField = FIELD): Promise<{ got: Record<string, string>; draws: () => number; draw: (o: TerrainRenderOpts) => void }> {
  const got: Record<string, string> = {}; let n = 0;
  const set = (name: string, ...v: unknown[]): void => { got[name] = JSON.stringify(v.map(x => ArrayBuffer.isView(x) ? [...x as Float32Array] : x)); };
  const gl = fakeGL(() => true, { getUniformLocation: (_: unknown, u: string) => u, drawArrays: () => { n++; },
    ...Object.fromEntries(["1i", "1f", "2i", "2f", "3f", "4f", "3fv", "4fv"].map(t => ["uniform" + t, set])) });
  const cv = { width: PX[0], height: PX[1], getContext: () => gl, addEventListener: () => undefined } as unknown as HTMLCanvasElement;
  const R = upload((await createTerrainGL(cv, () => undefined))!, field);
  return { got, draws: () => n, draw: o => { R.render(VIEW, o); } };
}

describe("换了哪个渲染选项都要重画：留着上一帧的那台＝新开的一台", () => {
  for (const [k, cases] of Object.entries(CASES)) for (const [i, { base, alt }] of cases.entries()) {
    const a = { ...BASE, ...base }, b = { ...a, ...alt }, name = k + (cases.length > 1 ? ` ${i + 1}` : "");
    /* 可见区的像素数不在内：CPU 瓦片在 [0.66, 1.5] 倍分辨率里照旧留用、贴回屏幕时缩放 */
    if (k !== "px") it(`CPU · ${name}`, () => {
      const fa = cpu()(a), fb = cpu()(b), kept = cpu();
      assert.notEqual(fa, fb, "前提：换了这一项，画面确实不同");
      assert.equal(kept(a), fa);
      assert.equal(kept(b), fb, "换过去之后屏上还是上一帧的瓦片");
      assert.equal(kept(a), fa, "换回来也一样");
    });
    it(`WebGL · ${name}`, async () => {
      const kept = await webgl(), fresh = await webgl();
      kept.draw(a); kept.draw(a);
      assert.equal(kept.draws(), 1, "前提：什么都没变的一帧不重画");
      kept.draw(b); fresh.draw(b);
      assert.equal(kept.draws(), 2, "换了这一项没有重画");
      assert.deepEqual(Object.fromEntries(Object.keys(fresh.got).map(u => [u, kept.got[u]])), fresh.got);
    });
  }
});

describe("场经没经侵蚀只认 eroded 标记，不按格子粗细猜", () => {
  /** 同一份高程，格距与粗格相同、或细一倍 */
  const C2 = grid.cols * 2, half = { bb: FIELD.bb, step: STEP / 2, cols: C2, rows: grid.rows * 2, data: Float32Array.from({ length: N * 4 }, (_, i) => ELEV[(Math.floor(i / C2) >> 1) * grid.cols + ((i % C2) >> 1)]) };
  for (const [名, f] of [["与粗格同样粗细", FIELD], ["比粗格细一倍", half]] as const) {
    it(`CPU · ${名}：标记不同，画面就不同（装饰噪声按它收放）`, () => {
      assert.notEqual(cpu({ ...f, eroded: true })(BASE), cpu({ ...f, eroded: false })(BASE));
    });
    it(`WebGL · ${名}：标记原样进着色器`, async () => {
      for (const eroded of [true, false]) {
        const { got, draw } = await webgl({ ...f, eroded });
        draw(BASE);
        assert.equal(got.uEroded, eroded ? "[1]" : "[0]");
      }
    });
  }
});
