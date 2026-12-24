/* 母图快照第三版：原是水的格被地貌笔换成陆地时的读法（core/snap.snapFillBase 与 core/elev 的 snapFill）。
   夹具是 20×20 格、每格 1 km 的平面图：第 0–11 列是陆地（自西 160 m 向东降到岸边 40 m），第 12 列起是海；
   第 3–6 行、第 3–6 列是一片湖，水面 90 m。样点与格同网格，水域上的样点存水面 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildGridCells, gridGeom, type Grid } from "../src/core/grid.ts";
import { baseElev, buildSurface, elevUnitM } from "../src/core/elev.ts";
import { erodeField, erodeInput } from "../src/core/erode.ts";
import { packSnap, snapField, snapFillBase, snapOk } from "../src/core/snap.ts";
import type { Meta, TerrainOverride, TerrainSnap } from "../src/core/types.ts";

const N = 20, BB = { lonMin: 0, lonMax: 0.2, latMin: 0, latMax: 0.2 };
const M: Meta = { worldModel: "flat", kmPerDeg: 100, terrain: "snapshot", gridN: N, bbox: BB, relief: 0.6 };
const U = elevUnitM(M), G = gridGeom(M), at = (c: number, r: number): number => r * N + c, st = +G.step.toFixed(7);
const lake = (c: number, r: number): boolean => c >= 3 && c <= 6 && r >= 3 && r <= 6;
const cls = new Uint16Array(N * N), hm = new Float32Array(N * N);
for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
  const i = at(c, r);
  if (c >= 12) { cls[i] = 1; hm[i] = 0; }
  else if (lake(c, r)) { cls[i] = 2; hm[i] = 90; }
  else hm[i] = 160 - 10 * c;
}
const bare = packSnap(BB, G.step, N, N, ["plain", "water", "water"], 1, cls, G.step, N, N, hm);
const s2: TerrainSnap = { ...bare, v: 2 }, s3: TerrainSnap = { ...bare, v: 3 };
const ll = (c: number, r: number): { lon: number; lat: number } => ({ lon: BB.lonMin + (c + 0.5) * G.step, lat: BB.latMin + (r + 0.5) * G.step });
const block = (c0: number, c1: number, r0: number, r1: number, t: string): TerrainOverride[] => {
  const o: TerrainOverride[] = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) o.push({ ...ll(c, r), t, step: st });
  return o;
};
const gridOf = (s: TerrainSnap, ov: TerrainOverride[] = []): Grid => buildGridCells(M, ov, 0, undefined, snapField(s, G));
const field = (s: TerrainSnap, ov: TerrainOverride[] = []): Float32Array => buildSurface(M, [], gridOf(s, ov), 0).field;
const surf = (s: TerrainSnap, ov: TerrainOverride[] = []): Float32Array => buildSurface(M, [], gridOf(s, ov), 0).wsurf;

describe("母图快照第三版：把水涂成陆", () => {
  it("版本键认 2 与 3；第三版带着水格的水面（海 0、湖 90 m），也按第二版的其余读法", () => {
    assert.ok(snapOk(s3) && snapOk(s2) && !snapOk({ ...bare, v: 5 as 4 }));
    const f = snapField(s3, G)!;
    assert.ok(f.v3 === true && f.v2 === true && f.wl);
    assert.strictEqual(f.wl![at(15, 10)], 0);
    assert.strictEqual(f.wl![at(4, 4)], 90);
    assert.ok(Number.isNaN(f.wl![at(8, 10)]), "陆格不该有水面");
    assert.strictEqual(snapFillBase(snapField(s2, G)!), null, "第二版不给");
  });
  it("海里涂平原：第三版不低于海面、与旁边的岸差不多高；第二版照旧贴着海面", () => {
    const ov = block(12, 13, 8, 12, "plain"), f3 = field(s3, ov), f2 = field(s2, ov), base = snapFillBase(snapField(s3, G)!)!;
    for (let r = 8; r <= 12; r++) for (let c = 12; c <= 13; c++) {
      const z = f3[at(c, r)] * U;
      assert.ok(z >= 2 - 1e-3 && z <= 160, `第三版 (${c},${r}) ${z.toFixed(1)} m`);
      assert.ok(Math.abs(z - base[at(c, r)]) < 1, `平原该落在底上：${z.toFixed(1)} 对 ${base[at(c, r)].toFixed(1)} m`);
      assert.ok(Math.abs(f2[at(c, r)] * U) < 1, `第二版的读法变了：${(f2[at(c, r)] * U).toFixed(1)} m`);
    }
    assert.ok(Math.abs(f3[at(12, 10)] * U - f3[at(11, 10)] * U) < 15, `新地 ${(f3[at(12, 10)] * U).toFixed(1)} m，旁边的岸 ${(f3[at(11, 10)] * U).toFixed(1)} m`);
  });
  it("海里涂山地比涂丘陵高，两者都从岸边按坡升起来", () => {
    const m3 = field(s3, block(14, 19, 7, 13, "mountain")), h3 = field(s3, block(14, 19, 7, 13, "hill")), c = at(17, 10), e = at(14, 10);
    assert.ok((m3[c] - h3[c]) * U > 100, `中间：山地 ${(m3[c] * U).toFixed(0)}，丘陵 ${(h3[c] * U).toFixed(0)} m`);
    assert.ok(m3[e] < m3[c] && h3[e] < h3[c], "边上不比中间低");
    assert.ok(m3[e] * U >= 2 - 1e-3 && h3[e] * U >= 2 - 1e-3);
  });
  it("湖里涂平原：剩下的湖面不变，新地不低于湖面", () => {
    const ov = block(3, 4, 3, 6, "plain"), w0 = surf(s3), w1 = surf(s3, ov), f3 = field(s3, ov);
    for (let r = 3; r <= 6; r++) for (let c = 5; c <= 6; c++) assert.strictEqual(w1[at(c, r)], w0[at(c, r)], `(${c},${r}) 的湖面变了`);
    for (let r = 3; r <= 6; r++) for (let c = 3; c <= 4; c++) assert.ok(f3[at(c, r)] * U >= 92 - 1e-3, `(${c},${r}) ${(f3[at(c, r)] * U).toFixed(1)} m`);
  });
  it("带海带湖的图上几种涂法：基面、粗格场与水面逐位钉着（两版的读法都在线上）", () => {
    const h = (a: Float32Array): string => createHash("sha1").update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)).digest("hex").slice(0, 12);
    const OVS: TerrainOverride[][] = [block(8, 11, 6, 12, "mountain"), block(12, 15, 8, 12, "hill"), [...block(4, 5, 4, 6, "plain"), ...block(7, 9, 2, 8, "mountain")], [...block(3, 6, 3, 6, "hill"), ...block(12, 19, 0, 19, "plain")]];
    const pin = (s: TerrainSnap, ov: TerrainOverride[]): string => { const g = gridOf(s, ov), sf = buildSurface(M, [], g, 0); return [h(baseElev(M, g)), h(sf.field), h(sf.wsurf)].join(" "); };
    assert.deepStrictEqual(OVS.map(ov => pin(s2, ov)), ["84d794f10530 91ca8d32084c 766f1910e73c", "8ae2d1ee1499 55703b91307e 766f1910e73c", "dacb1ff42950 c6b4e9706565 38b181154087", "9d2e1433a371 82c4db1eb3dc 75a417a7fc32"]);
    assert.deepStrictEqual(OVS.map(ov => pin(s3, ov)), ["84d794f10530 91ca8d32084c 766f1910e73c", "ed9268b58b3d 3e64d6230052 766f1910e73c", "dacb1ff42950 0826f722c019 6c2ebe8d02df", "9d2e1433a371 2480e3331293 75a417a7fc32"]);
  });
  it("湖岸一圈在快照里是山地：换地貌格的合成基面用它自己那份水面（岸当平原算出来的），不是主基面的", () => {
    const h = (a: Float32Array): string => createHash("sha1").update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)).digest("hex").slice(0, 12);
    const ring = (c: number, r: number): boolean => c >= 1 && c <= 8 && r >= 1 && r <= 8 && !lake(c, r);
    const cls2 = new Uint16Array(N * N), hm2 = new Float32Array(N * N);
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const i = at(c, r);
      if (c >= 12) { cls2[i] = 1; hm2[i] = 0; } else if (lake(c, r)) { cls2[i] = 2; hm2[i] = 900; } else if (ring(c, r)) { cls2[i] = 3; hm2[i] = 1200 + 40 * ((c + r) % 3); } else hm2[i] = 160 - 10 * c;
    }
    const hi = packSnap(BB, G.step, N, N, ["plain", "water", "water", "mountain"], 1, cls2, G.step, N, N, hm2);
    const OVS: TerrainOverride[][] = [block(7, 8, 2, 7, "hill"), block(5, 6, 3, 6, "hill"), [...block(1, 2, 3, 6, "plain"), ...block(3, 4, 3, 4, "mountain")]];
    const pin = (v: 2 | 3, ov: TerrainOverride[]): string => { const g = gridOf({ ...hi, v }, ov), sf = buildSurface(M, [], g, 0); return [h(baseElev(M, g)), h(sf.field), h(sf.wsurf)].join(" "); };
    assert.deepStrictEqual(OVS.map(ov => pin(2, ov)), ["35fb4083ee19 e0ddcb0a4529 285fc48d1961", "11c6bdd20b84 8f0e4ba3b458 5cca5ab476e6", "4b1cd7ba7ebe 8751ee9b922d 9543c12b09d6"]);
    assert.deepStrictEqual(OVS.map(ov => pin(3, ov)), ["35fb4083ee19 e0ddcb0a4529 285fc48d1961", "11c6bdd20b84 2753e1520913 14f52fd422c9", "4b1cd7ba7ebe 70256c66cda9 9543c12b09d6"]);
  });
  it("陆上换地貌与第二版逐位相同", () => {
    const ov = block(7, 10, 9, 13, "hill"), f3 = field(s3, ov), f2 = field(s2, ov);
    for (let i = 0; i < N * N; i++) assert.strictEqual(f3[i], f2[i], `第 ${i} 格不同`);
  });
});

/* 第四版：同一张图，水域上的样点改存床面（海底自岸 −300 m 起向东每格深 10 m，湖底 60 m）；水面靠展开时推 */
const bedHm = Float32Array.from(hm, (v, i) => { const c = i % N; return c >= 12 ? -300 - 10 * (c - 12) : lake(c, (i / N) | 0) ? 60 : v; });
const s4: TerrainSnap = { ...packSnap(BB, G.step, N, N, ["plain", "water", "water"], 1, cls, G.step, N, N, bedHm), v: 4, src: "import" };

describe("母图快照第四版：水样点存床面", () => {
  it("版本键认 4、来源只认 import；水面推得与第三版存的一样（海 0、湖取挨着它的陆样点最低的 90 m），床面另给", () => {
    assert.ok(snapOk(s4) && !snapOk({ ...s4, src: "x" as "import" }));
    const f = snapField(s4, G)!, f3 = snapField(s3, G)!;
    assert.ok(f.v4 === true && f.v3 === true && f.v2 === true && f.bed && f3.bed === undefined);
    assert.deepStrictEqual(f.wl, f3.wl);
    assert.strictEqual(f.bed![at(4, 4)], 60);
    assert.strictEqual(f.bed![at(15, 10)], -330);
    assert.ok(Number.isNaN(f.bed![at(8, 10)]), "陆格不该有床面");
  });
  it("湖样点存 NaN＝没有床面数据：湖面照样由岸定，湖底读作类型深度，陆地不受影响", () => {
    const nb: TerrainSnap = { ...packSnap(BB, G.step, N, N, ["plain", "water", "water"], 1, cls, G.step, N, N, bedHm.map((v, i) => cls[i] === 2 ? NaN : v)), v: 4 };
    const f = snapField(nb, G)!, a = buildSurface(M, [], gridOf(nb), 0), t = buildSurface(M, [], gridOf(s3), 0);
    assert.ok(Number.isNaN(f.bed![at(4, 4)]) && f.bed![at(15, 10)] === -330);
    assert.strictEqual(f.wl![at(4, 4)], 90);
    for (let r = 3; r <= 6; r++) for (let c = 3; c <= 6; c++) {
      assert.ok(Math.abs(a.wsurf[at(c, r)] * U - 90) < 0.05);
      assert.strictEqual(a.wsurf[at(c, r)] - a.field[at(c, r)], t.wsurf[at(c, r)] - t.field[at(c, r)], `湖 (${c},${r}) 的深度该同不读床面的第三版`);
    }
    for (let i = 0; i < N * N; i++) if (!cls[i]) assert.ok(Math.abs(a.field[i] * U - hm[i]) < 0.05);
  });
  it("第四版只钳紧挨着水的一圈、不抬：离湖两三格的低地照样点（第三版把它们抬到湖面之上）", () => {
    const f = snapField(s4, G)!, f3 = snapField(s3, G)!;
    for (let i = 0; i < N * N; i++) if (!cls[i]) assert.ok(Math.abs(f.m[i] - hm[i]) < 1e-3, `陆格 ${i}：${f.m[i]} 对样点 ${hm[i]}`);
    assert.ok(f3.m[at(9, 4)] > hm[at(9, 4)] + 20, "第三版的读法变了");
  });
  it("屏上：陆地落在样点上、湖面是岸上最低的 90 m；海底落在床面上；湖只有 30 m 深，按水陆判据要的 60 m 给", () => {
    const a = buildSurface(M, [], gridOf(s4), 0);
    for (let i = 0; i < N * N; i++) if (!cls[i]) assert.ok(Math.abs(a.field[i] * U - hm[i]) < 0.05, `陆格 ${i}：${(a.field[i] * U).toFixed(2)} 对 ${hm[i]} m`);
    for (let r = 3; r <= 6; r++) for (let c = 3; c <= 6; c++) assert.ok(Math.abs(a.wsurf[at(c, r)] * U - 90) < 0.05, `湖面 (${c},${r}) ${(a.wsurf[at(c, r)] * U).toFixed(2)} m`);
    for (let c = 12; c < N; c++) {
      const z = a.field[at(c, 10)] * U;
      assert.ok(Math.abs(z - (-300 - 10 * (c - 12))) < 0.05, `海 (${c},10) ${z.toFixed(2)} m`);
    }
    for (let r = 3; r <= 6; r++) for (let c = 3; c <= 6; c++) {
      const d = (a.wsurf[at(c, r)] - a.field[at(c, r)]) * U;
      assert.ok(Math.abs(d - 60) < 0.05, `湖 (${c},${r}) 深 ${d.toFixed(1)} m`);
    }
  });
  it("浅海与浅湖不再被类型床面盖掉（粗格场与侵蚀落地都是），陆地一格不动", () => {
    const deepen = (d: number): TerrainSnap => ({ ...packSnap(BB, G.step, N, N, ["plain", "water", "water"], 1, cls, G.step, N, N, bedHm.map((v, i) => cls[i] === 1 ? -d : cls[i] === 2 ? 90 - d : v)), v: 4, src: "import" });
    const land: Float32Array[] = [];
    for (const [d, want] of [[5, 60], [60, 60], [200, 200], [900, 900]]) {
      const g = gridOf(deepen(d)), a = buildSurface(M, [], g, 0), f = erodeField(erodeInput(M, [], g, 0)!), k = f.cols / N;
      for (let i = 0; i < N * N; i++) if (cls[i]) assert.ok(Math.abs((a.wsurf[i] - a.field[i]) * U - want) < 0.1, `床面 ${d} m：第 ${i} 格深 ${((a.wsurf[i] - a.field[i]) * U).toFixed(1)}`);
      for (let j = 0; j < f.data.length; j++) {
        const i = Math.floor(Math.floor(j / f.cols) / k) * N + Math.floor((j % f.cols) / k);
        if (!cls[i]) continue;
        const z = (a.wsurf[i] - f.data[j]) * U;
        assert.ok(z >= 59.9 && z <= want + 0.1, `床面 ${d} m：侵蚀后细格 ${j} 深 ${z.toFixed(1)}`);
      }
      land.push(a.field.filter((_, i) => !cls[i]));
    }
    for (const l of land) assert.deepStrictEqual(l, land[0]);
  });
});
