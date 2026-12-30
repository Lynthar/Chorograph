/* 母图快照里的河道（TerrainSnap.riv）：存档形态、展开时的刻谷，以及它在高程场、侵蚀输入与侵蚀成品里的读法。
   夹具是 24×24 格、每格 1 km 的平面图：海拔两千米上下、向东倾斜的一片台地（每公里降 5 m，地类是平原），第 11–13 列横着一道 60 m 的岭；
   河沿第 12 行自西向东穿过去 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, gridGeom, type Grid } from "../src/core/grid.ts";
import { buildSurface, elevUnitM, snapChan, snapDh } from "../src/core/elev.ts";
import { waterMask } from "../src/core/waters.ts";
import { erodeField, erodeGate, erodeInput, erodeKey, upscaleOf } from "../src/core/erode.ts";
import { routeRivers } from "../src/core/rivroute.ts";
import { carveChannel, chanCells, packRiv, packSnap, snapBase, snapField, snapOk, snapRivOk } from "../src/core/snap.ts";
import { validateWorld } from "../src/core/validate.ts";
import type { HeightOverride, Meta, TerrainOverride, TerrainSnap } from "../src/core/types.ts";

const N = 24, BB = { lonMin: 0, lonMax: 0.24, latMin: 0, latMax: 0.24 };
const M: Meta = { worldModel: "flat", kmPerDeg: 100, terrain: "snapshot", gridN: N, bbox: BB, relief: 0.6 };
const U = elevUnitM(M), G = gridGeom(M), at = (c: number, r: number): number => r * N + c;
const hm = new Float32Array(N * N);
for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) hm[at(c, r)] = 2000 - 5 * c + 2 * Math.abs(r - 12) + (c >= 11 && c <= 13 ? 60 : 0);
const bare = packSnap(BB, G.step, N, N, ["plain"], -1, new Uint16Array(N * N), G.step, N, N, hm), f0 = snapField(bare, G)!;
const V = routeRivers(N, N, 1, Float32Array.from(f0.m), new Uint8Array(N * N), [{ pts: [[-2, 12.5], [N + 2, 12.5]], widthM: 300 }])[0].V;
const snap: TerrainSnap = { ...bare, riv: packRiv([V], 1000) }, f = snapField(snap, G)!;
const gridOf = (s: TerrainSnap, ov: TerrainOverride[] = []): Grid => buildGridCells(M, ov, 0, undefined, snapField(s, G));
const chan = chanCells(V, N, N).i, isChan = new Uint8Array(N * N);
for (const i of chan) isChan[i] = 1;

describe("快照里的河道：存档形态与展开", () => {
  it("带河道的快照过得了检查；顶点数、字节数、格边对不上的整份当没有", () => {
    assert.ok(snapOk(snap) && snapOk(bare));
    const r = snap.riv!;
    for (const bad of [{ ...r, n: [1] }, { ...r, d: r.d.slice(4) }, { ...r, n: [r.n[0] + 1] }, { ...r, cellM: 0 }, { ...r, slope: NaN }, { ...r, slope: 9e-4 }, { n: r.n, d: r.d }])
      assert.strictEqual(snapField({ ...snap, riv: bad as TerrainSnap["riv"] }, G), null);
  });
  it("顶点隔得老远、格边写得极小的河道：整份不刻，立刻展开完，校验说一声；平常的一声不出", () => {
    const far = new Float32Array(400), near = new Float32Array(6400);
    for (let i = 0; i < 100; i++) far.set([i % 2 ? 9e5 : -9e5, 12, 1900, 200], i * 4);
    for (let i = 0; i < 1600; i++) near.set([i % 2 ? N : 0, 12 + (i % 7), 1900, 200], i * 4);
    for (const riv of [packRiv([far], 1000), packRiv([near], 1)]) {
      const s: TerrainSnap = { ...bare, riv }, t = performance.now(), x = snapField(s, G)!;
      assert.ok(snapOk(s) && performance.now() - t < 2000, `${Math.round(performance.now() - t)} ms`);
      assert.strictEqual(x.chan, null);
      assert.deepStrictEqual(x.m, f0.m);
      const v = validateWorld({ meta: M, nodes: [], terrainSnap: s });
      assert.deepStrictEqual([v.ok, v.warnings.map(w => w.path)], [true, ["terrainSnap.riv"]]);
    }
    assert.deepStrictEqual(validateWorld({ meta: M, nodes: [], terrainSnap: snap }).warnings, []);
  });
  it("谷底写在样点最高处、谷坡近乎平：样点的过冲与岸边的抬高让陆格高过样点，照样估得出刻不动，整份不刻", () => {
    const K = 600, bb = { lonMin: 0, lonMax: 0.6, latMin: 0, latMax: 0.6 }, g = { bb, step: 0.001, cols: K, rows: K }, riv = new Float32Array(120);
    for (let i = 0; i < 30; i++) riv.set([i % 2 ? K - 1 : 0, i * 7, 100, 1], i * 4);
    const spiky = Float32Array.from({ length: 150 * 150 }, (_, i) => ((i % 150 >> 1) + (i / 150 >> 1)) % 2 ? 100 : -4000), level = new Float32Array(150 * 150).fill(100);
    const lakes = Uint16Array.from({ length: K * K }, (_, i) => (i / K | 0) % 12 < 2 ? 1 : 0);
    for (const v of [undefined, 3, 4] as const) for (const [hm, cls] of [[spiky, new Uint16Array(K * K)], [level, lakes]] as const) {
      const s: TerrainSnap = { ...packSnap(bb, 0.001, K, K, ["plain", "water"], -1, cls, 0.004, 150, 150, hm), v, riv: packRiv([riv], 12, 1e-3) }, t = performance.now(), x = snapField(s, g)!;
      assert.ok(snapOk(s) && performance.now() - t < 3000, `${Math.round(performance.now() - t)} ms`);
      assert.deepStrictEqual([x.chan, snapRivOk(s, g)], [null, false]);
    }
  });
  it("刻谷按实际碰的格数记账：几条河道共用一份余额，用完就停、答不成", () => {
    const run = (left: number): [boolean, number] => {
      const quota = { left }, n = N * N;
      return [carveChannel(Float32Array.from(f0.m), N, N, 1000, 0.15, V, new Uint8Array(n), null, new Float32Array(n).fill(Infinity), new Float32Array(n).fill(Infinity), 2100, quota), left - quota.left];
    };
    const [ok, used] = run(1e9);
    assert.ok(ok && used > 3 * chan.length && used < 100 * chan.length, String(used));
    assert.deepStrictEqual([run(used)[0], run(used - 1)[0], run(5)[0]], [true, false, false]);
    assert.ok(run(5)[1] < 60, "余额用完当场停");
  });
  it("格边不成形（0、负数、非数、无穷，或小到不足一米）：认形状时就不收，单问刻不刻得动也答不能", () => {
    for (const cellM of [0, -5, NaN, Infinity, 1e-320, 0.5]) {
      const s: TerrainSnap = { ...bare, riv: { ...packRiv([V], 1000), cellM } };
      assert.deepStrictEqual([snapOk(s), snapField(s, G)], [false, null], String(cellM));
      if (!(cellM > 0 && cellM < 1)) assert.strictEqual(snapRivOk(s, G), false, String(cellM));
    }
    const zero = new Float32Array(V); for (let i = 3; i < zero.length; i += 4) zero[i] = 0;   // 半宽 0 配上 0 的格边，工作量算出来是非数
    assert.strictEqual(snapRivOk({ ...bare, riv: { ...packRiv([zero], 1000), cellM: 0 } }, G), false);
  });
  it("展开：河道格取谷底高程，沿程只降不升；岭被刻开，别处只降不升；没有河道的快照不带这一层", () => {
    assert.strictEqual(f0.chan, null);
    assert.ok(f.chan && chan.length >= N);
    for (const i of chan) assert.strictEqual(f.m[i], f.chan![i]);
    assert.ok(chan.every((i, k) => k === 0 || f.m[i] <= f.m[chan[k - 1]]), "谷底线有回升");
    assert.ok(f0.m[at(12, 12)] - f.m[at(12, 12)] > 45, `岭上那一格刻了 ${(f0.m[at(12, 12)] - f.m[at(12, 12)]).toFixed(1)} m`);
    assert.ok(f.m.every((v, i) => v <= f0.m[i] + 1e-3), "有格被垫高");
    assert.strictEqual(f.m[at(12, 2)], f0.m[at(12, 2)], "离河十公里的岭顶不动");
    assert.ok(f.chan!.every((v, i) => (v < Infinity) === (isChan[i] === 1)));
  });
  it("换一张更细的网格展开：河道还在原处，自西向东只降不升", () => {
    const g2 = gridGeom({ ...M, gridN: 48 }), f2 = snapField(snap, g2)!, lo: number[] = [];
    for (let c = 0; c < 48; c++) { let v = Infinity; for (let r = 0; r < 48; r++) if (f2.chan![r * 48 + c] < v) v = f2.chan![r * 48 + c]; lo.push(v); }
    assert.ok(lo.every(v => v < Infinity), "有一列没有河道格");
    assert.ok(lo.every((v, c) => c === 0 || v <= lo[c - 1]), "细网格上谷底线有回升");
    assert.ok(Math.abs(lo[24] - f.m[at(12, 12)]) < 3, "同一处的谷底差不多高");
  });
});

describe("快照里的河道：高程场与侵蚀输入", () => {
  const g = gridOf(snap), sc = snapChan(M, g)!;
  it("粗格场上河道格就是谷底；地貌笔换掉地貌的格不再是河道", () => {
    const S = buildSurface(M, [], g, 0);
    for (const i of chan) assert.ok(Math.abs(S.field[i] * U - f.chan![i]) < 0.01 && Math.abs(sc[i] * U - f.chan![i]) < 0.01);
    assert.strictEqual(snapChan(M, g), sc, "按 Grid 记忆");
    const g2 = gridOf(snap, [{ lon: G.bb.lonMin + 5.5 * G.step, lat: G.bb.latMin + 12.5 * G.step, t: "hill", step: +G.step.toFixed(7) }]), c2 = snapChan(M, g2)!;
    assert.strictEqual(c2[at(5, 12)], Infinity);
    assert.ok(c2[at(6, 12)] < Infinity && snapDh(M, g2)![at(5, 12)] === 0);
    assert.strictEqual(snapChan(M, gridOf(bare)), null);
  });
  it("侵蚀输入带山地度与河道；用户涂高的那一格河道跟着高；键随河道变", () => {
    const a = erodeInput(M, [], g, 0)!, b = erodeInput(M, [], gridOf(bare), 0)!;
    assert.ok(erodeGate(M, [], g, 0));
    assert.ok(a.snapEnv && a.snapEnv.length === N * N && a.chan === sc && !a.hovUser);
    assert.ok(b.snapEnv && !b.chan);
    assert.notStrictEqual(erodeKey(a), erodeKey(b));
    const hov = [{ lon: G.bb.lonMin + 5.5 * G.step, lat: G.bb.latMin + 12.5 * G.step, dh: 0.02, step: +G.step.toFixed(7) }], c = erodeInput(M, hov, g, 0)!;
    assert.ok(c.hovUser && Math.abs(c.hovUser[at(5, 12)] - 0.02) < 1e-7 && c.hovUser[at(6, 12)] === 0);
    assert.ok(Math.abs(c.chan![at(5, 12)] - sc[at(5, 12)] - 0.02) < 1e-6 && c.chan![at(6, 12)] === sc[at(6, 12)] && c.chan![at(0, 0)] === Infinity);
    assert.notStrictEqual(erodeKey(c), erodeKey(a));
    const plain: Meta = { ...M, terrain: "plain" }, p = erodeInput(plain, [], buildGridCells(plain, [], 0), 0)!;
    assert.ok(!p.snapEnv && !p.chan && !p.hovUser, "没有快照的图不带这三样");
  });
});

describe("快照图的侵蚀成品", () => {
  const g = gridOf(snap), inp = erodeInput(M, [], g, 0)!, sx = upscaleOf(inp.cols, inp.rows, inp.cap, inp.axisMax), out = erodeField(inp), FC = N * sx;
  const block = (data: Float32Array, i: number, fn: (v: number) => void): void => { const r = (i / N) | 0, c = i - r * N; for (let y = 0; y < sx; y++) for (let x = 0; x < sx; x++) fn(data[(r * sx + y) * FC + c * sx + x] * U); };
  it("河道格里的细格钉在谷底高程上：沿河只降不升，河不翻岭", () => {
    assert.ok(sx >= 4, `细分 ${sx} 倍`);
    let prev = Infinity;
    for (const i of chan) {
      let lo = Infinity, hi = -Infinity;
      block(out.data, i, v => { if (v < lo) lo = v; if (v > hi) hi = v; });
      assert.ok(hi - lo < 0.05 && Math.abs(lo - f.chan![i]) < 0.05, `格 ${i}：${lo.toFixed(2)}–${hi.toFixed(2)}，谷底 ${f.chan![i].toFixed(2)}`);
      assert.ok(hi <= prev + 0.05, `格 ${i} 比上游高`);
      prev = lo;
    }
  });
  it("宽河：谷底半宽之内的格都钉住，河面在宽度上是平的", () => {
    const Vw = routeRivers(N, N, 1, Float32Array.from(f0.m), new Uint8Array(N * N), [{ pts: [[-2, 12.5], [N + 2, 12.5]], widthM: 3000 }])[0].V;
    const sw: TerrainSnap = { ...bare, riv: packRiv([Vw], 1000) }, fw = snapField(sw, G)!, o = erodeField(erodeInput(M, [], gridOf(sw), 0)!);
    for (let c = 2; c < N - 2; c++) {
      const row = [11, 12, 13].map(r => fw.chan![at(c, r)]);
      assert.ok(row.every(v => v < Infinity) && Math.max(...row) - Math.min(...row) < 0.01, `第 ${c} 列的谷底 ${row.map(v => v.toFixed(1)).join(" / ")}`);
      assert.strictEqual(fw.chan![at(c, 9)], Infinity, "离河三格不是谷底");
      for (const r of [11, 12, 13]) block(o.data, at(c, r), v => assert.ok(Math.abs(v - fw.chan![at(c, r)]) < 0.05, `(${c},${r}) 的细格 ${v.toFixed(2)}，谷底 ${fw.chan![at(c, r)].toFixed(2)}`));
    }
  });
  it("成品贴着快照：地类是平原、快照里是两千米的台地，不在河谷里的格细格均值离快照的基底九成不过三十米", () => {
    const wm = waterMask(g), d: number[] = [];
    for (let i = 0; i < N * N; i++) {
      if (wm[i] || f0.m[i] - f.m[i] > 0.5) continue;
      let s = 0; block(out.data, i, v => { s += v; });
      d.push(Math.abs(s / (sx * sx) - f0.m[i]));
    }
    d.sort((x, y) => x - y);
    assert.ok(d.length > 300 && d[Math.floor(d.length * 0.9)] < 30, `九成位 ${d[Math.floor(d.length * 0.9)].toFixed(1)} m（${d.length} 格）`);
  });
});

describe("第二版的读法：换掉地貌的格以当地基准面为底，谷底格上的高程涂改不让河上坡", () => {
  const snap2: TerrainSnap = { ...snap, v: 2 }, f2 = snapField(snap2, G)!, base = snapBase(f2)!, st = +G.step.toFixed(7);
  const ll = (c: number, r: number): { lon: number; lat: number } => ({ lon: G.bb.lonMin + (c + 0.5) * G.step, lat: G.bb.latMin + (r + 0.5) * G.step });
  const paint = (c0: number, c1: number, r0: number, r1: number, m: number): HeightOverride[] => {
    const o: HeightOverride[] = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) o.push({ ...ll(c, r), dh: m / U, step: st });
    return o;
  };
  const adverse = (a: number[]): number => { let lo = Infinity, adv = 0; for (const z of a) { if (z - lo > adv) adv = z - lo; if (z < lo) lo = z; } return adv; };
  const row12 = (S: Float32Array): number[] => Array.from({ length: N }, (_, c) => S[at(c, 12)] * U);

  it("版本键认 2 到 4、别的数当坏档；第二版带着谷底格的顶点次序，第一版不给基准面", () => {
    assert.ok(snapOk(snap2) && f2.v2 === true && f2.ord && f2.vz && f2.vn && f2.vj);
    assert.strictEqual(snapField({ ...snap, v: 5 as 2 }, G), null);
    assert.ok(snapBase(f) === null && f.ord === undefined);
    assert.ok(base.every(v => v > 1850 && v < 2050), `基准面 ${Math.min(...base).toFixed(0)}–${Math.max(...base).toFixed(0)} m`);
    assert.strictEqual(snapBase(f2), base, "只算一遍");
    assert.ok(f2.ord!.every((v, i) => (v >= 0) === (isChan[i] === 1)) && f2.vj![0] === -1);
  });
  it("换成沿海的一片落在基准面上，换成丘陵的从边上按坡升起来、中间高出一截，没涂的格不动；第一版照旧回到类型高度", () => {
    const i = at(5, 5), ov = (t: string): TerrainOverride[] => { const o: TerrainOverride[] = []; for (let r = 2; r <= 8; r++) for (let c = 2; c <= 8; c++) o.push({ ...ll(c, r), t, step: st }); return o; };
    const lo = buildSurface(M, [], gridOf(snap2, ov("coast")), 0).field, hi = buildSurface(M, [], gridOf(snap2, ov("hill")), 0).field, old = buildSurface(M, [], gridOf(snap, ov("coast")), 0).field;
    assert.ok(Math.abs(lo[i] * U - base[i]) < 40, `沿海 ${(lo[i] * U).toFixed(0)} m，基准面 ${base[i].toFixed(0)} m`);
    assert.ok((hi[i] - lo[i]) * U > 400 && (hi[i] - lo[i]) * U < 1100, `丘陵比沿海高 ${((hi[i] - lo[i]) * U).toFixed(0)} m`);
    assert.ok(hi[at(2, 5)] < hi[i] - 0.1, `边上 ${(hi[at(2, 5)] * U).toFixed(0)} m，中间 ${(hi[i] * U).toFixed(0)} m`);
    assert.ok(Math.abs(lo[at(9, 5)] * U - f2.m[at(9, 5)]) < 0.01 && Math.abs(hi[at(9, 5)] * U - f2.m[at(9, 5)]) < 0.01, "没涂的格跟着变了");
    assert.ok(old[i] * U < 400, `第一版：${(old[i] * U).toFixed(0)} m`);
  });
  it("谷底格换了地貌仍是谷底", () => {
    const g2 = gridOf(snap2, [{ ...ll(5, 12), t: "hill", step: st }]);
    assert.ok(snapChan(M, g2)![at(5, 12)] < Infinity);
    assert.ok(Math.abs(buildSurface(M, [], g2, 0).field[at(5, 12)] * U - f2.chan![at(5, 12)]) < 0.01);
  });
  it("在河上涂高：河不上坡，没涂到的谷底格不动，谷底之外照涂；侵蚀输入与屏上同一份；第一版照单全收", () => {
    const g2 = gridOf(snap2), S0 = buildSurface(M, [], g2, 0).field, hov = paint(8, 10, 9, 15, 100), S = buildSurface(M, hov, g2, 0).field;
    assert.ok(adverse(row12(S)) < 0.01, `逆坡 ${adverse(row12(S)).toFixed(2)} m`);
    for (let c = 0; c < N; c++) if (c < 8 || c > 10) assert.ok(Math.abs(S[at(c, 12)] - S0[at(c, 12)]) < 1e-6, `第 ${c} 列的谷底动了`);
    assert.ok(Math.abs((S[at(9, 9)] - S0[at(9, 9)]) * U - 100) < 0.01, "谷底之外的格没照涂");
    assert.ok((S[at(9, 12)] - S0[at(9, 12)]) * U < 20, `谷底抬了 ${((S[at(9, 12)] - S0[at(9, 12)]) * U).toFixed(1)} m`);
    const inp = erodeInput(M, hov, g2, 0)!;
    for (const i of chan) assert.ok(Math.abs(inp.chan![i] - S[i]) < 1e-5, "侵蚀输入的谷底与屏上的不一样");
    assert.ok(adverse(row12(buildSurface(M, hov, gridOf(snap), 0).field)) > 80, "第一版的读法变了");
  });
  it("在河上往下挖：挖不过下游原来的谷底，河仍不上坡", () => {
    const g2 = gridOf(snap2), S0 = buildSurface(M, [], g2, 0).field, S = buildSurface(M, paint(8, 10, 12, 12, -100), g2, 0).field;
    assert.ok(adverse(row12(S)) < 0.01, `逆坡 ${adverse(row12(S)).toFixed(2)} m`);
    assert.ok([8, 9, 10].every(c => S[at(c, 12)] >= S0[at(11, 12)] - 1e-6 && S[at(c, 12)] <= S0[at(c, 12)] + 1e-6));
    assert.ok([8, 9, 10].some(c => S[at(c, 12)] < S0[at(c, 12)] - 1e-6), "一格都没挖下去");
  });
  it("支流汇入：在汇合处涂高，从支流走到汇合再顺干流走，一路只降不升", () => {
    const z6 = f.chan![at(6, 12)], T = new Float32Array(32);
    for (let k = 0; k < 8; k++) { T[k * 4] = 6.5; T[k * 4 + 1] = 19.5 - k; T[k * 4 + 2] = z6 + 3 * (7 - k); T[k * 4 + 3] = 150; }
    const sj: TerrainSnap = { ...bare, riv: packRiv([V, T], 1000), v: 2 }, fj = snapField(sj, G)!, gj = buildGridCells(M, [], 0, undefined, fj);
    assert.ok(fj.vj![1] >= 0 && fj.vj![0] === -1, "没认出汇入");
    const walk = (S: Float32Array): number[] => [...Array.from({ length: 7 }, (_, k) => S[at(6, 19 - k)] * U), ...Array.from({ length: N - 6 }, (_, c) => S[at(c + 6, 12)] * U)];
    assert.ok(adverse(walk(buildSurface(M, [], gj, 0).field)) < 0.01, "没涂之前就有逆坡");
    for (const hov of [paint(5, 7, 11, 15, 100), paint(5, 7, 11, 12, 100), paint(6, 6, 13, 17, 100)])
      assert.ok(adverse(walk(buildSurface(M, hov, gj, 0).field)) < 0.01, `逆坡 ${adverse(walk(buildSurface(M, hov, gj, 0).field)).toFixed(2)} m`);
  });
});

