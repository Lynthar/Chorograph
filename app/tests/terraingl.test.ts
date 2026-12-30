/* 地形着色器的坐标：经纬一律相对图幅西南角交进去，图画在东经几度都一样细；要绝对经纬的那几处另外加回来。
   GL 用替身：记下每个 uniform 的值与片元着色器的源码，着色器里的函数由 fixtures/glsl 的小求值器在 Node 里算。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTerrainGL } from "../src/render/terrainGL.ts";
import { riverSet, riverThr } from "../src/render/rivers.ts";
import { zoneLooks, zoneWeights } from "../src/render/zones.ts";
import { FX } from "../src/render/material.ts";
import { buildGridCells } from "../src/core/grid.ts";
import { buildSurface, coarseField } from "../src/core/elev.ts";
import { blankTacticalWorld } from "../src/core/tactical.ts";
import type { ZoneField } from "../src/core/climzone.ts";
import type { TerrainRenderer } from "../src/render/renderer.ts";
import { compileGLSL } from "./fixtures/glsl.ts";

const uni = new Map<string, number[]>();
let frag = "";
const noop = (): undefined => undefined;
const own: Record<string, unknown> = {
  getExtension: (n: string) => n === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: "DONE" } : null,
  getProgramParameter: () => true, getParameter: () => 8192, isContextLost: () => false,
  createShader: () => ({}), createProgram: () => ({}), createTexture: () => ({}),
  shaderSource: (_: unknown, src: string) => { if (src.includes("fragColor")) frag = src; },
  getUniformLocation: (_: unknown, n: string) => n,
  ...Object.fromEntries(["1i", "2i", "1f", "2f", "3f", "4f"].map(k => [`uniform${k}`, (n: string, ...v: number[]) => { uni.set(n, v); }]))
};
const gl = new Proxy(own, { get: (o, k) => typeof k !== "string" ? undefined : k in o ? o[k] : /^[A-Z][A-Z0-9_]*$/.test(k) ? k : noop });
const canvas = (): HTMLCanvasElement => ({ width: 3600, height: 2400, getContext: () => gl, addEventListener: noop, removeEventListener: noop }) as unknown as HTMLCanvasElement;
const G = globalThis as Record<string, unknown>;
G.document = { createElement: canvas };
G.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
const R = await createTerrainGL(canvas(), noop) as TerrainRenderer;

/** 同一张 20 公里的图放在 (lon, lat)：正中一条宽河，气候分区左右两档；画正中一屏，每像素 ppd 分之一度 */
const [W, H, PPD] = [3600, 2400, 90000];
function drawAt(lon: number, lat: number): { corner: [number, number]; got: Record<string, number[]> } {
  const w = blankTacticalWorld({ lon, lat, diaKm: 20, battleYear: 1 }, "d"), b = w.meta.bbox!;
  w.edges.push({ type: "river", widthM: 400, pts: [[b.lonMin + 0.03, b.latMin + 0.04], [b.lonMin + 0.15, b.latMin + 0.12]] });
  const g = buildGridCells(w.meta, [], 1), s = buildSurface(w.meta, [], g, 1), f = coarseField(g, s.field), set = riverSet(w.meta, w, 1, 1 / PPD)!;
  const z = { bb: b, pd: 0.06, cols: 3, rows: 3, z: Uint8Array.from([1, 1, 2, 1, 1, 2, 1, 1, 2]) } as unknown as ZoneField;
  uni.clear();
  R.uploadGrid(g, s.wsurf, f, f);
  R.render({ lonMin: b.lonMin + 0.05, latMin: b.latMin + 0.06, lonMax: b.lonMin + 0.05 + W / PPD, latMax: b.latMin + 0.06 + H / PPD },
    { zones: { wt: zoneWeights(z, 111), looks: zoneLooks(w.meta) }, rivers: { set, thr: riverThr(1 / PPD) } });
  return { corner: [b.lonMin, b.latMin], got: Object.fromEntries(uni) };
}

describe("地形着色器的坐标原点＝图幅西南角", () => {
  const far = drawAt(112.9, 35.5), near = drawAt(0.1, 0.1);
  it("图画在东经 112.9° 与 0.1°：交给着色器的位置一样，只有图幅西南角的绝对经纬不同", () => {
    assert.deepStrictEqual([far.got.uGridBB.slice(0, 2), near.got.uGridBB.slice(0, 2)], [far.corner, near.corner]);
    for (const k of ["uViewTL", "uZoneBB", "uRivA"])
      far.got[k].forEach((v, i) => assert.ok(Math.abs(v - near.got[k][i]) < 1e-9, `${k}[${i}]：${v} 对 ${near.got[k][i]}——传了绝对经纬？`));
  });
  it("单精度下相邻两个像素仍隔一个像素：隔不匀的话近南北向的等高线长毛刺", () => {
    const f = Math.fround, x0 = f(far.got.uViewTL[0]), ppd = f(far.got.uPXPD[0]), at = (x: number): number => f(x0 + f(x / ppd));
    let bad = 0;
    for (let x = 1; x < W; x++) bad = Math.max(bad, Math.abs((at(x) - at(x - 1)) * PPD - 1));
    assert.ok(bad < 0.01, `像素间隔最多差了 ${(100 * bad).toFixed(1)}%`);
  });
  it("着色器里的函数都先定义后用：GLSL 不许往后引用，写反了整个着色器编不过、悄悄退回 CPU 渲染", () => {
    const code = frag.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, m => " ".repeat(m.length)), defs = [...code.matchAll(/^(?:void|bool|int|float|[iu]?vec[234]|mat[23])\s+(\w+)\s*\([^;{]*\)\s*\{/gm)];
    assert.ok(defs.length > 40, `只认出 ${defs.length} 个函数`);
    const early = defs.filter(d => code.search(new RegExp(`(?<![\\w.])${d[1]}\\s*\\(`)) < d.index);
    assert.deepEqual(early.map(d => d[1]), []);
  });
  it("宏观噪声取绝对经纬（同 CPU）：换了坐标原点，已有的图画面不挪", () => {
    const at: number[][] = [], src = frag.match(/float eAt\([\s\S]*?\n\}/)![0];
    const { F, U } = compileGLSL(src, { micro: () => 0, fbmRough: () => 1, fbm4: (p: number[]) => { at.push(p); return 0.5; } });
    U.uGridBB = [112.81, 35.41, 0.0009]; U.uEroded = 0;
    F.eAt(0.3, [0.05, 0.07], 0, 1);
    assert.equal(at.length, 1);
    [112.86, 35.48].forEach((v, i) => assert.ok(Math.abs(at[0][i] - v * FX.fbmF) < 1e-9, `取在 ${at[0]}`));
  });
});
