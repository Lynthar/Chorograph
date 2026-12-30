/* 两个地形渲染器同式的观感规则（render/material 与 render/zones 里 TS 函数 + 同名 GLSL）：两份逐点算出同一个数，与 TS 版的行为。
   GLSL 那份由 fixtures/glsl 的小求值器在 Node 里算；噪声基元两端有意不同，两边都给 TS 的那份，比的是规则本身的式子 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as M from "../src/render/material.ts";
import {
  cell3, floeAt, floeOf, iceK, iceN, iceQ, leadK,
  airK, albAv, albM, cavOf, contourK, dashPos, fbmRough, gnoise, haloK, latShift, lodF, macroK, marshK, meadowK, micro, patchN, poolGate, poolMask, poolN,
  rockK, rockT, sandK, shadeOf, shoreK, slopeRidge, slopeRough, slopeSoft, snowAt, snowLine, snowSlope, texAt, texPatchK, tintK, treeFade,
  warp2Of, warpOf, waterT, waveM, waveWv, abyssT, seaShadeK, SHADE_FLAT, CONTOUR, FOREST_CANOPY, FX, MICRO_F0, WATER
} from "../src/render/material.ts";
import * as Z from "../src/render/zones.ts";
import { CLIMATE_ORDER, WATER_EPS } from "../src/core/constants.ts";
import { quadSpline } from "../src/core/elev.ts";
import { vnoise } from "../src/core/noise.ts";
import type { Meta } from "../src/core/types.ts";
import { compileGLSL } from "./fixtures/glsl.ts";

type Range = [lo: number, hi: number];
type Out = number | number[];
type Fns = ReturnType<typeof compileGLSL>["F"];
/** 一条要比的规则：name＝GLSL 函数名；ts＝TS 那份；gl＝同一组数怎么交给 GLSL（缺省原样逐个传）；at＝各参数的取值范围；
    tol＝容差，缺省 1e-9，只有一侧读 6 位小数或单精度的表时才放宽 */
interface Rule { name: string; at: Range[]; ts: (...a: number[]) => Out; gl?: (F: Fns, ...a: number[]) => any; tol?: number }

/** 两份参数表相同的规则，各参数的取值范围：照着色器里实际收到的量程、两头多给一点，每个折点都要取得到 */
const SAME: Record<string, Range[]> = {
  slopeSoft: [[0, 20]], treeFade: [[-1, 3], [-1, 1], [0.05, 0.2], [-1, 4]], meadowK: [[0, 1], [0, 1]], tintK: [[0, 1]], sandK: [[0, 1]], beachK: [[-3, 9], [-0.2, 0.2]],
  marshK: [[0, 1]], woodK: [[0, 1]], poolGate: [[0, 12], [0, 1], [0, 1]], iceK: [[0, 1], [0, 1]], leadK: [[0, 1], [0, 1]], albM: [[-1, 1], [0, 0.1], [0, 1]], rockK: [[0, 5], [0, 1]], rockT: [[-1, 3]], snowLine: [[0, 3], [-3, 3]],
  snowAt: [[0, 3], [0, 4]], snowSlope: [[0, 6]], airK: [[0, 3]], shoreK: [[-0.4, 0.4], [0, 0.4], [0, 12]], waveM: [[0, 1], [0, 1]], waterT: [[-3, 1], [0, 1]],
  abyssT: [[-5, 1], [0, 1]], seaShadeK: [[-3, 1], [0, 1]], haloK: [[0, 1], [0, 1], [0, 1]], slopeRough: [[0, 60], [0, 0.3]], slopeRidge: [[0, 60], [0, 1]], texPatchK: [[0, 1]],
  macroK: [[0.0001, 0.1], [0.01, 3]], marshGate: [[0, 60], [0, 0.02]], decoGate: [[0, 6], [0, 0.3], [0, 1], [0, 1]], cavOf: [[-1, 1], [0.0001, 0.1], [0.01, 3]],
  snowLatM: [[0, 90]], contourK: [[-0.1, 5], [0.005, 0.5], [0.0001, 0.05], [0.0001, 0.05], [-500, 500], [0, 1]]
};
/** 往数组里写结果的 TS 规则，取前 n 个 */
const wrote = (n: number, f: (o: Float64Array) => void): number[] => { const o = new Float64Array(4); f(o); return [...o.subarray(0, n)]; };

/** 近景平滑的样条权重：场里只有第 k 列是 1 时的值 */
const quadWeights = (t: number): number[] => [0, 1, 2].map(k => quadSpline((_r, c) => +(c === k), 3, 3, 1 + t, 1));
/** 要比的全部规则。读 uniform 的那些在交出去之前把 U 摆好，所以要取一条比一条 */
function* rules(U: Record<string, any>): Generator<Rule> {
  U.MF0 = MICRO_F0; U.uFloe = 3;
  for (const [name, at] of Object.entries(SAME)) yield { name, at, ts: (M as unknown as Record<string, Rule["ts"]>)[name] };
  for (const eroded of [0, 1]) yield { name: "fbmRough", at: [[-1, 2]], ts: e => fbmRough(e, eroded), gl: (F, e) => F.fbmRough(e, eroded) };
  yield { name: "contourK", at: [[-0.1, 1], [0.05, 0.1], [0.002, 0.01], [0.0001, 0.001], [-40, 40], [0, 1]], ts: contourK };   // 坡缓、间曲线与助曲线都浮现的一段：上面那组量程里这两种线的虚线太少见
  yield { name: "quadW", at: [[-0.5, 0.4999]], ts: quadWeights };
  yield { name: "quadD", at: [[-0.49, 0.49]], ts: t => { const a = quadWeights(t + 0.005), b = quadWeights(t - 0.005); return a.map((v, i) => (v - b[i]) / 0.01); } };   // 二次式的中心差分是准的
  yield { name: "dashPos", at: [[-0.01, 0.01], [-0.01, 0.01], [-5000, 5000], [-5000, 5000]], ts: dashPos, gl: (F, gx, gy, x, y) => F.dashPos([gx, gy], [x, y]) };
  yield { name: "latShift", at: [[-90, 90], [0, 5000], [500, 4000]], ts: latShift, gl: (F, lat, ref, unit) => F.latShift(lat, 1, ref, 1 / unit) };
  yield { name: "shadeOf", at: [[-1, 1]], ts: d => wrote(4, o => shadeOf(d, o)) };
  yield { name: "poolMask", at: [[0, 1]], ts: d => wrote(2, o => poolMask(d, o)) };
  yield { name: "shoreFix", at: [[-2, 4], [0, 1], [-0.5, 0.5]], ts: M.shoreElev };
  for (const sph of [0, 1]) yield { name: "iceQ", at: [[-180, 180], [-90, 90], [0, 3], [0, 3]], ts: (lon, lat, x, y) => wrote(2, o => iceQ(lon, lat, x, y, !!sph, o)), gl: (F, lon, lat, x, y) => F.iceQ([lon, lat], [x, y], sph), tol: 1e-5 };
  yield { name: "floeAt", at: [[-40, 40], [-40, 40]], ts: (x, y) => wrote(2, o => floeAt(x, y, o)), gl: (F, x, y) => F.floeAt([x, y]) };
  yield { name: "elevLand", at: [[-0.2, 2.5]], ts: e => M.rampColor(e).map(v => v / 255), tol: 2e-6 };
  for (const climate of CLIMATE_ORDER) {
    const L = M.climLook({ climate })!; if (!L.n) continue;
    U.uClimN = L.n; U.uClimRamp = Array.from({ length: M.CLIM_STOPS }, (_, i) => [...L.ramp.slice(i * 4, i * 4 + 4)]);
    yield { name: "climRamp", at: [[-0.2, 4], [-1.5, 1.5]], ts: (e, dl) => M.climRampColor(L, e, dl).map(v => v / 255) };
  }
  /* 带坐标的一族，按 [像素/度, 类型格边（度）] 取几档缩放：整幅视角、中景与放大到底 */
  for (const [px, step] of [[35, 0.06], [900, 0.01], [12000, 0.0009], [200000, 0.0009]]) {
    U.uPXPD = px; U.uGridBB = [0, 0, step, 0];
    const xy: Range[] = [[0, 3], [0, 3]], lod: Range = [2, 200];
    yield { name: "gate", at: [[1, 1e5]], ts: f => M.octaveGate(px, f) };
    yield { name: "lodF", at: [lod], ts: t => lodF(px, t) };
    yield { name: "poolN", at: xy, ts: (x, y) => poolN(x, y, step), gl: (F, x, y) => F.poolN([x, y]) };
    yield { name: "patchN", at: xy, ts: (x, y) => patchN(x, y, step), gl: (F, x, y) => F.patchN([x, y]) };
    yield { name: "micro", at: xy, ts: (x, y) => micro(x, y, px), gl: (F, x, y) => F.micro([x, y]) };
    yield { name: "warpOf", at: xy, ts: (x, y) => wrote(2, o => warpOf(x, y, step, o)), gl: (F, x, y) => F.warpOf([x, y]) };
    yield { name: "warp2Of", at: xy, ts: (x, y) => { const [a, b, c, d] = wrote(4, o => warp2Of(x, y, step, o)); return [a + c, b + d]; }, gl: (F, x, y) => F.warp2Of([x, y]) };
    yield { name: "texAt", at: [...xy, [0, 1], [0, 1], [0, 1], [0, 1]], ts: (x, y, c, d, r, m) => texAt(x, y, c, d, r, m, px), gl: (F, x, y, ...tw) => F.texAt([x, y], tw) };
    yield { name: "albAv", at: [...xy, lod], ts: (x, y, t) => albAv(x, y, ...lodF(px, t)), gl: (F, x, y, t) => F.albAv([x, y], F.lodF(t)) };
    yield { name: "iceN", at: xy, ts: (x, y) => iceN(x, y, step), gl: (F, x, y) => F.iceN([x, y]) };
    yield { name: "waveWv", at: [...xy, lod], ts: (x, y, t) => waveWv(x, y, ...lodF(px, t)), gl: (F, x, y, t) => F.waveWv([x, y], F.lodF(t)) };
  }
  /* 气候分区：GLSL 读观感表的贴图，各档权重随机（约三分之一的档为零）、归一后两边同读单精度 */
  const bbox = { lonMin: 0, lonMax: 40, latMin: 20, latMax: 60 }, metas: Meta[] = [{ bbox }, { bbox, climate: "boreal" }, { mapKind: "tactical", climate: "polar", elevUnitM: 700 }, { bbox, climate: "ice" }];
  for (const meta of metas) {
    const L = Z.zoneLooks(meta), T = Z.zoneLookTexels(L), n = Z.ZONE_N, W = Z.ZLOOK_W, out = new Float32Array(4);
    U.uZLook = Array.from({ length: n }, (_, r) => Array.from({ length: W }, (_, c) => [...T.slice((r * W + c) * 4, (r * W + c) * 4 + 4)]));
    U.uZoneN = n; U.uZoneBB = [0, 0, 1, 1];
    const norm = (ws: number[]): Float32Array => { const w = ws.map(v => Math.max(0, v)), s = w.reduce((a, b) => a + b, 0); return Float32Array.from(s ? w.map(v => v / s) : w.fill(1 / n)); };
    const setW = (F: Fns, ws: number[]): void => { const w = [...norm(ws)]; U.uZW0 = w.slice(0, 4); U.uZW1 = w.slice(4); F.zoneW([0, 0]); };
    const at: Range[] = [[-0.2, 4], [-1, 1], ...Array.from({ length: n }, (): Range => [-0.5, 1])];
    yield { name: "zoneCol", at, tol: 3e-6, ts: (e, dl, ...ws) => { Z.zoneColMix(L, norm(ws), e, dl, out); return [out[0] / 255, out[1] / 255, out[2] / 255, out[3]]; }, gl: (F, e, dl, ...ws) => { setW(F, ws); return F.zoneCol(e, dl); } };
    yield { name: "zoneTree", at, tol: 3e-6, ts: (e, dl, ...ws) => { Z.zoneTreeMix(L, norm(ws), e, dl, out); return [out[0], out[1] / 255, out[2] / 255, out[3] / 255]; }, gl: (F, e, dl, ...ws) => { setW(F, ws); return F.zoneTree(e, dl); } };
    yield { name: "zoneIce", at: at.slice(2), tol: 3e-6, ts: (...ws) => Z.zoneIce(L, norm(ws)), gl: (F, ...ws) => { setW(F, ws); return F.zoneIce(L.L[0].ice ? 1 : 0); } };
  }
}
/** 只给别的规则当零件的 GLSL 函数：经用着它们的那条比到 */
const PARTS = ["rg", "ridged", "cwMinor", "cwIndex", "oddK", "zoneW", "zRamp"];
/** material 与 zones 里全部 xxxGLSL() 生成的函数（waterGLSL 出的是颜色字面量，不是函数） */
const GLSL = [...Object.entries(M), ...Object.entries(Z)].flatMap(([k, f]) => k.endsWith("GLSL") ? [(f as () => unknown)()] : []).filter(g => typeof g === "string").join("\n");
const HOST = { vnoise2: (p: number[]) => vnoise(p[0], p[1]), gnoise2: (p: number[]) => gnoise(p[0], p[1]), cell3: (p: number[]) => [...cell3(p[0], p[1])], texelFetch: (t: number[][][], q: number[]) => t[q[1]][q[0]], textureLod: (t: number[]) => t };

/** 每条规则随机取 n 组参数，两份逐项比。bad＝对不上的规则与头一组对不上的数；seen＝比过的 GLSL 函数；defs＝src 里全部函数 */
function compare(src: string, n = 1500): { bad: Map<string, string>; seen: Set<string>; defs: string[] } {
  const { F, U, defs } = compileGLSL(src, HOST), bad = new Map<string, string>(), seen = new Set<string>();
  let s = 9;
  const rnd = (): number => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296, show = (v: number[]): string => v.map(x => +x.toPrecision(7)).join(", ");
  for (const { name, at, ts, gl, tol = 1e-9 } of rules(U)) {
    seen.add(name);
    if (!F[name]) { bad.set(name, `${name}：没有同名的 GLSL`); continue; }
    for (let k = 0; k < n && !bad.has(name); k++) {
      const a = at.map(([lo, hi]) => lo + (hi - lo) * rnd()), t = [ts(...a)].flat(), g: number[] = [gl ? gl(F, ...a) : F[name](...a)].flat(2);
      if (t.length !== g.length || !t.every((v, q) => Math.abs(v - g[q]) <= tol)) bad.set(name, `${name}(${show(a)})：TS ${show(t)}、GLSL ${show(g)}`);
    }
  }
  return { bad, seen, defs };
}

describe("两端同式的观感规则（render/material）", () => {
  it("每条规则的 GLSL 与 TS 逐点算出同一个数：只改了一份就是两端观感分家", () => {
    const { bad, seen, defs } = compare(GLSL);
    assert.deepStrictEqual([...bad.values()], [], "两份对不上——改规则要 TS 与 GLSL 同改：\n" + [...bad.values()].join("\n"));
    assert.deepStrictEqual(defs.filter(n => !seen.has(n) && !PARTS.includes(n)), [], "这几条 GLSL 规则没有比数：参数表两份相同的在 SAME 里写一行取值范围，不同的加进 rules()");
    assert.strictEqual(new Set(defs).size, defs.length, "GLSL 里有重名函数");
  });
  it("对照：五条规则的 GLSL 各改一个常数或换一处式子，恰好这五条对不上", () => {
    const edits: [rule: string, from: string, to: string][] = [
      ["rockT", `clamp(e*${M.glslF(FX.rockK)}`, `clamp(e*${M.glslF(FX.rockK * 1.001)}`], ["snowLine", "max(0.0, base+dl)", "max(0.0, base-dl)"],
      ["contourK", "abs(fract(sd*2.0)-0.5)", "abs(fract(sd*2.0)-0.4)"], ["micro", "p=ROT*p;", ""], ["zoneTree", "f>1e-5 ? m/f", "f>1e-5 ? m"]];
    let src = GLSL;
    for (const [rule, from, to] of edits) {
      assert.strictEqual(src.split(from).length, 2, `${rule} 要改的那一处「${from}」在 GLSL 里不是恰有一处`);
      src = src.replace(from, to);
    }
    assert.deepStrictEqual([...compare(src).bad.keys()].sort(), edits.map(e => e[0]).sort());
  });

  it("陡坡软压：膝内恒等、膝外单调递增且有上界（knee + soft）", () => {
    assert.strictEqual(slopeSoft(0), 0);
    assert.strictEqual(slopeSoft(FX.slopeKnee * 0.5), FX.slopeKnee * 0.5, "膝内恒等：写成 knee + … 会把微坡拉到膝点");
    let prev = slopeSoft(FX.slopeKnee);
    for (const s of [1.01, 2, 5, 50, 1e6].map(k => FX.slopeKnee * k)) { const v = slopeSoft(s); assert.ok(v > prev && v < FX.slopeKnee + FX.slopeSoft); prev = v; }
  });

  it("暖冷晕渲：背光到受光，明暗倍率自 shadeLo 到 shadeHi，色偏自冷到暖", () => {
    const o = new Float64Array(4);
    shadeOf(-1, o); assert.deepStrictEqual([...o], [FX.shadeLo, ...FX.cool]);
    shadeOf(1, o); assert.deepStrictEqual([...o].map(v => +v.toFixed(12)), [FX.shadeHi, ...FX.warm]);
  });

  it("谷影钳在 [cavLo, cavHi]，零差为零、随增益同号放大", () => {
    assert.strictEqual(cavOf(0, 0.01, 1), 0);
    assert.strictEqual(cavOf(1e3, 0.01, 1), FX.cavHi); assert.strictEqual(cavOf(-1e3, 0.01, 1), FX.cavLo);
    const a = cavOf(1e-6, 0.01, 1), b = cavOf(1e-6, 0.01, 2);
    assert.ok(a > 0 && Math.abs(b - 2 * a) < 1e-15);
  });

  it("林线、雪线、草甸：边界两侧 0 与 1，纬度改正同号平移", () => {
    assert.strictEqual(treeFade(0.5, 0, 0.1, 0.5), 0); assert.strictEqual(treeFade(0.5, 0, 0.1, 0.6), 1);
    assert.strictEqual(treeFade(0.5, 0.2, 0.1, 0.6), 0, "纬度改正把林线抬高");
    assert.strictEqual(meadowK(1, FOREST_CANOPY * 2), 1); assert.strictEqual(meadowK(1, 0), 0); assert.strictEqual(meadowK(0.5, FOREST_CANOPY), 0.5);
    assert.strictEqual(snowLine(0.3, -1), 0, "雪线不低于海面"); assert.strictEqual(snowLine(0.3, 0.1), 0.4);
    assert.strictEqual(snowAt(1, 1), 0); assert.strictEqual(snowAt(1, 1 + FX.snowBand), 1);
    assert.strictEqual(snowSlope(0), 1); assert.strictEqual(snowSlope(1e3), 1 - FX.snowSlopeCut);
    assert.strictEqual(latShift(10, 1000, 2000) < latShift(60, 1000, 2000), false, "高纬雪线（米）低于低纬，改正随纬度减小");
  });

  it("混色份额：色调、荒漠、沼泽、空气透视、岩化都随权重线性或单调", () => {
    assert.strictEqual(tintK(1), FX.tintMix); assert.strictEqual(sandK(1), FX.sandMix); assert.strictEqual(marshK(1), FX.marshMix);
    assert.strictEqual(airK(-1), 0); assert.strictEqual(airK(10), FX.airMix);
    assert.strictEqual(rockK(0, 1), 0); assert.strictEqual(rockK(1e3, 0.5), 0.5);
    assert.strictEqual(rockT(-1), 0); assert.strictEqual(rockT(1e3), 1);
    assert.strictEqual(albM(0, 1, 1), 1); assert.strictEqual(albM(0.3, 1, 0), 1, "门关＝不抖");
    assert.strictEqual(waveM(0.5, 1), 1);
  });

  it("冰：权重 0 恒无冰、1 恒满冰，噪声只啃过渡带；浮冰的缝在两块之间、越近冰缘越宽，整幅视角下淡出", () => {
    for (let n = 0; n <= 1; n += 0.05) { assert.strictEqual(iceK(0, n), 0); assert.strictEqual(iceK(1, n), 1); }
    assert.ok(iceK(0.5, 0.2) === 0 && iceK(0.5, 0.8) === 1, "过渡带里有的地方有冰、有的地方没有");
    assert.strictEqual(leadK(0, 1), 1, "缝上"); assert.strictEqual(leadK(0.5, 1), 0, "冰块中间");
    assert.ok(leadK(0.1, 0.5) > leadK(0.1, 1), "冰缘缝宽");
    assert.strictEqual(floeOf(0.001, 111)[1], 1, "一像素百米：看得见浮冰"); assert.strictEqual(floeOf(0.2, 111)[1], 0, "整球");
    for (const d of [0.3, 0.02, 0.004, 0.0002]) { const s = 1 / d / floeOf(d, 111)[0]; assert.ok(s >= FX.floePx && s < 2 * FX.floePx, `一块冰 ${s} 像素`); }
    const o = new Float64Array(2), a = new Float64Array(2), b = new Float64Array(2);
    for (let i = 0; i < 200; i++) { floeAt(i * 0.37, i * 0.11, o); assert.ok(o[0] >= 0 && o[1] >= 0 && o[1] <= 1); }
    iceQ(-180, 72, 0, 0, true, a); iceQ(180, 72, 0, 0, true, b); assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9, "±180° 两边接得上");
    iceQ(10, 72, 0, 0, true, a); iceQ(13, 72, 0, 0, true, b); assert.ok(Math.abs(Math.hypot(a[0] - b[0], a[1] - b[1]) / (3 * Math.cos(72 * Math.PI / 180)) - 1) < 0.03, "高纬处东西向按真实比例");
  });

  it("近景平滑：一格不到 2.5 个 CSS 像素恒 0（照旧双线性），6 个起满；带块时按块的格边算", () => {
    assert.strictEqual(M.nearOf(0.001, 0, 0, 2500), 0); assert.strictEqual(M.nearOf(0.001, 0, 0, 6000), 1);
    const mid = M.nearOf(0.001, 0, 0, 4000); assert.ok(mid > 0 && mid < 1);
    assert.strictEqual(M.nearOf(0.001, 0.0001, 1, 20000), 0, "块比画面场细十倍，按它算还远着");
    assert.ok(M.nearOf(0.001, 0.0001, 0.5, 6000) < 1 && M.nearOf(0.001, 0.0001, 0.5, 6000) > 0);
  });

  it("水洼：只在战术图（tacOf）、一格够几像素才显；积水与湿泥两份额互补地分在噪声两段", () => {
    assert.strictEqual(poolGate(100, 1, 0), 0, "战略图不画水洼");
    assert.strictEqual(poolGate(0, 1, 1), 0); assert.strictEqual(poolGate(100, 0.8, 1), 0.8);
    const o = new Float64Array(2);
    poolMask(0, o); assert.deepStrictEqual([...o], [0, 0]);
    poolMask(1, o); assert.deepStrictEqual([...o], [0, 1], "积水满处没有湿泥");
    for (let i = 0; i < 64; i++) { const v = poolN(i * 0.37, i * 0.11, 0.01); assert.ok(v > 0 && v < 1); }
  });

  it("近岸带：深水与陆上为零，判据线下、放大够了才有", () => {
    assert.strictEqual(shoreK(-1, 0, 100), 0);
    assert.strictEqual(shoreK(-WATER_EPS, 0, 100), FX.shoreMix);
    assert.strictEqual(shoreK(-WATER_EPS, 0, 0), 0, "整幅视角下近岸带归零");
    assert.strictEqual(waterT(-1, 0), 0); assert.strictEqual(waterT(0, 0), 1);
    assert.strictEqual(waterT(-WATER.rampE, 0), 0); assert.ok(Math.abs(waterT(-WATER.rampE + WATER.rampSpan / 2, 0) - 0.5) < 1e-12);
    // 深海加深只在水深过 rampE 之后：rampE 以内（群岛浅滩那一段）恒 0
    assert.strictEqual(abyssT(-WATER.rampE, 0), 0); assert.strictEqual(abyssT(-0.05, 0), 0); assert.strictEqual(abyssT(-WATER.rampE - WATER.abyssSpan, 0), 1);
    assert.strictEqual(seaShadeK(-WATER.bedLo, 0), 0); assert.strictEqual(seaShadeK(-WATER.bedHi - 1, 0), WATER.bedK);
    assert.ok(SHADE_FLAT > 0, "平地明暗是正数（海底晕渲除以它）");
  });

  it("等高线：线落在等距整倍数上、两倍之间不着墨；计曲线墨更深；亮晕只给暗底", () => {
    const itv = 0.1, ad = 0.001;
    assert.strictEqual(contourK(0.3, itv, ad, 1, 0, 0), CONTOUR.ink[0], "首曲线");
    assert.strictEqual(contourK(0.5, itv, ad, 1, 0, 0), CONTOUR.ink[1], "第 5 条＝计曲线");
    assert.strictEqual(contourK(0.35, itv, ad, 1, 0, 0), 0, "两条线之间");
    assert.strictEqual(contourK(0.3, itv, itv / 2, 1, 0, 0), 0, "线距不到挤线门的下沿：陡坎上的线隐去");
    assert.ok(contourK(0.3, itv, ad, 1, 0, FX.haloPx) >= contourK(0.3, itv, ad, 1, 0, 0), "外扩带只更宽");
    assert.strictEqual(haloK(1, 0, 1), 0, "亮底不画晕"); assert.strictEqual(haloK(0, 0.5, 1), 0.5);
  });

  it("虚线：离图幅角点多远都匀速走，坡抖一度也不乱跳；走向反过来不变", () => {
    /** 半径 r 的一圈等值线（圆心离角点几千像素），每隔 0.5 像素取一点：相邻两点相位差的绝对值 */
    const steps = (jitter: number): number[] => {
      const out: number[] = [], r = 200, n = Math.round(2 * Math.PI * r / 0.5);
      for (let i = 0, last = NaN; i <= n; i++) {
        const t = 2 * Math.PI * i / n, q = t + (i % 2 ? jitter : -jitter);   // 坡朝外，左右轮着偏 jitter
        const s = dashPos(Math.cos(q), Math.sin(q), 7000 + r * Math.cos(t), 4000 + r * Math.sin(t));
        if (i) out.push(Math.abs(s - last));
        last = s;
      }
      return out;
    };
    const even = (d: number): boolean => d >= 0.5 * Math.cos(Math.PI / 8) - 0.01 && d <= 0.51;   // 走向至多偏 22.5°：虚线至多拉长 8%
    assert.strictEqual(steps(0).filter(d => !even(d)).length, 8, "转一圈换八次档，只在换档那一下不接");
    const loose = steps(Math.PI / 180).filter(d => d > 1).length;
    assert.ok(loose < 0.06 * steps(0).length, `坡抖一度时乱跳的只在档界两旁：${loose}`);
    for (const [gx, gy] of [[1, 0.1], [0.1, 1], [1, 1], [1, -0.9]]) assert.strictEqual(dashPos(gx, gy, 5000, 300), dashPos(-gx, -gy, 5000, 300));
  });

  it("取样与纹理：lodF 两档成二倍、份额在 [0,1)；整幅视角下微八度与材质纹理为零；扭曲小于半格", () => {
    const [f1, f2, fr] = lodF(5000, 30);
    assert.ok(f2 === 2 * f1 && fr >= 0 && fr < 1 && f1 >= MICRO_F0);
    assert.deepStrictEqual(lodF(1, 30), [MICRO_F0, 2 * MICRO_F0, 0], "缩小到底停在基频");
    assert.strictEqual(micro(0.3, 0.7, 1), 0); assert.strictEqual(texAt(0.3, 0.7, 1, 1, 1, 1, 1), 0);
    assert.strictEqual(texAt(0.3, 0.7, 0, 0, 0, 0, 1e6), 0, "权重全零");
    const o = new Float64Array(2), o4 = new Float64Array(4), step = 0.05;
    for (let i = 0; i < 64; i++) { warpOf(i * 0.013, i * 0.029, step, o); assert.ok(Math.hypot(o[0], o[1]) < step * 0.5 * Math.SQRT2); }
    warp2Of(0.4, 0.2, step, o4); assert.ok(o4.every(v => Math.abs(v) < step * 2));
    for (let i = 0; i < 64; i++) { const g = gnoise(i * 0.31, i * 0.17); assert.ok(Math.abs(g) <= 1); }
    assert.ok(Math.abs(albAv(0.2, 0.3, 50, 100, 0.5)) <= 1);
    const wv = waveWv(0.2, 0.3, 50, 100, 0.5); assert.ok(wv >= 0 && wv <= 1);
  });

  it("坡度补材质、宏观 fbm 幅度、纹理疏密与宏观法线系数", () => {
    assert.strictEqual(slopeRough(0, 0.1), 0.1); assert.strictEqual(slopeRough(1e6, 0), FX.slopeRoughMax);
    assert.strictEqual(slopeRidge(0, 0.3), 0.3); assert.strictEqual(slopeRidge(1e6, 0), 1);
    assert.strictEqual(fbmRough(1, 0), FX.fbmRough[0]); assert.strictEqual(fbmRough(1, 1), FX.fbmRough[0] * FX.fbmEroded, "侵蚀过的场降档");
    assert.ok(Math.abs(fbmRough(0.3, 0) - FX.fbmRough[1]) < 1e-12); assert.strictEqual(fbmRough(0, 0), FX.fbmRough[2]);
    /* 幅度随高程连续、不减：硬切时 400 / 800 m 两处的跳变被晕渲描成两条假等高线 */
    const kMax = 1.5 * Math.max(FX.fbmRough[0] - FX.fbmRough[1], FX.fbmRough[1] - FX.fbmRough[2]) / (2 * FX.fbmEW);
    for (let e = -0.2, r0 = fbmRough(e, 0); e < 1.2; e += 1e-4) {
      const r1 = fbmRough(e + 1e-4, 0);
      assert.ok(r1 >= r0 && (r1 - r0) / 1e-4 <= kMax * 1.001, `fbmRough 在 e=${e.toFixed(4)} 处跳变`);
      r0 = r1;
    }
    assert.strictEqual(texPatchK(-1), FX.texPatchLo); assert.strictEqual(texPatchK(2), FX.texPatchHi);
    const pn = patchN(0.5, 0.5, 0.05); assert.ok(pn > 0 && pn < 1);
    assert.strictEqual(macroK(0.1, 2), FX.macroNrm / 0.1 * FX.macroW * 2);
  });
});
