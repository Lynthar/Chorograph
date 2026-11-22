/* 母图快照里的河道（TerrainSnap.riv）：存档形态、展开时的刻谷，以及它在高程场、侵蚀输入与侵蚀成品里的读法。
   夹具是 24×24 格、每格 1 km 的平面图：海拔两千米上下、向东倾斜的一片台地（每公里降 5 m，地类是平原），第 11–13 列横着一道 60 m 的岭；
   河沿第 12 行自西向东穿过去 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, gridGeom, type Grid } from "../src/core/grid.ts";
import { buildSurface, elevUnitM, snapChan, snapDh, waterMask } from "../src/core/elev.ts";
import { erodeField, erodeGate, erodeInput, erodeKey, upscaleOf } from "../src/core/erode.ts";
import { routeRivers } from "../src/core/rivroute.ts";
import { chanCells, packRiv, packSnap, snapField, snapOk } from "../src/core/snap.ts";
import type { Meta, TerrainOverride, TerrainSnap } from "../src/core/types.ts";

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
    for (const bad of [{ ...r, n: [1] }, { ...r, d: r.d.slice(4) }, { ...r, n: [r.n[0] + 1] }, { ...r, cellM: 0 }, { ...r, slope: NaN }, { n: r.n, d: r.d }])
      assert.strictEqual(snapField({ ...snap, riv: bad as TerrainSnap["riv"] }, G), null);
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
