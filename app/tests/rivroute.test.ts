/* 母图快照的河道重走（core/rivroute.routeRivers）。夹具是 60×40 格、每格 1 km 的合成地面：整体向东倾斜，
   第 22 行是一条谷（比两侧低 30 m），谷里第 30 列有一道 25 m 的坎；母图画的河是第 20 行上的直线（离谷两格） */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { routeRivers, ROUTE_CORRIDOR_KM, VALLEY_FLOOR_M, type RouteRiver } from "../src/core/rivroute.ts";
import { chanCells, packRiv, packSnap, snapField, SNAP_VALLEY_SLOPE } from "../src/core/snap.ts";

const C = 60, R = 40, KM = 1, at = (c: number, r: number): number => r * C + c;
/** 地面：向东每格降 2 m；valley 行是谷；sill＝谷里的坎；far＝第 8 行另有一条更深的谷（在走廊之外） */
function ground(o: { sill?: boolean; far?: boolean; lake?: boolean } = {}): { z: Float32Array; wat: Uint8Array } {
  const z = new Float32Array(C * R), wat = new Uint8Array(C * R);
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    let v = 400 - 2 * c - 30 * Math.max(0, 1 - Math.abs(r - 22) / 2);
    if (o.far) v -= 80 * Math.max(0, 1 - Math.abs(r - 8) / 2);
    if (o.sill && r >= 21 && r <= 23 && c >= 29 && c <= 31) v += 25;
    z[at(c, r)] = v;
  }
  if (o.lake) for (let r = 16; r <= 28; r++) for (let c = 50; c < C; c++) { wat[at(c, r)] = 1; z[at(c, r)] = 270; }
  return { z, wat };
}
const line = (y: number, x0 = -3, x1 = C + 3): RouteRiver => ({ pts: [[x0, y], [x1, y]], widthM: 200 });
const xyz = (V: Float32Array): { x: number[]; y: number[]; z: number[]; hw: number[] } => {
  const o = { x: [] as number[], y: [] as number[], z: [] as number[], hw: [] as number[] };
  for (let k = 0; k < V.length; k += 4) { o.x.push(V[k]); o.y.push(V[k + 1]); o.z.push(V[k + 2]); o.hw.push(V[k + 3]); }
  return o;
};
const nonIncreasing = (a: number[]): boolean => a.every((v, k) => k === 0 || v <= a[k - 1]);

describe("重走河道：路线", () => {
  it("原折线离谷两格：重走出来的河落进谷里，两头伸出图廓", () => {
    const { z, wat } = ground(), out = routeRivers(C, R, KM, z, wat, [line(20.5)]);
    assert.strictEqual(out.length, 1);
    const v = xyz(out[0].V), mid = v.y.filter((_, k) => v.x[k] > 6 && v.x[k] < C - 6);
    assert.ok(mid.length > 30 && mid.every(y => Math.abs(y - 22.5) <= 0.75), `中段的行 ${Math.min(...mid).toFixed(2)}–${Math.max(...mid).toFixed(2)}`);
    assert.ok(v.x[0] < 0 && v.x[v.x.length - 1] > C, "两头在图廓之外");
    assert.ok(v.x.every((x, k) => k === 0 || x > v.x[k - 1] - 1), "自西向东（顺着坡）");
    assert.strictEqual(out[0].w.length, v.x.length);
  });
  it("只在原折线两侧的走廊里找：走廊外有更深的谷也不去", () => {
    const { z, wat } = ground({ far: true }), out = routeRivers(C, R, KM, z, wat, [line(20.5)]);
    const v = xyz(out[0].V), lim = ROUTE_CORRIDOR_KM / KM + 1;
    assert.ok(v.y.every(y => Math.abs(y - 20.5) <= lim), `离原折线最远 ${Math.max(...v.y.map(y => Math.abs(y - 20.5))).toFixed(2)} 格`);
  });
  it("同样的输入出同样的河", () => {
    const a = ground({ sill: true }), b = ground({ sill: true });
    assert.deepStrictEqual(routeRivers(C, R, KM, a.z, a.wat, [line(20.5)])[0].V, routeRivers(C, R, KM, b.z, b.wat, [line(20.5)])[0].V);
  });
  it("支流的原折线出了图幅，重走时先下进干流的谷：在那里汇入干流，不顺着干流的谷走到图边", () => {
    const { z, wat } = ground();
    const out = routeRivers(C, R, KM, z, wat, [line(20.5), { pts: [[30.5, R + 3], [30.5, 25], [C + 3, 25]], widthM: 60 }]);
    assert.deepStrictEqual(out.map(r => r.src), [0, 1], "干流在前");
    const main = chanCells(out[0].V, C, R), on = new Set(main.i), t = xyz(out[1].V), n = t.x.length;
    assert.ok(t.x[n - 1] < C - 5, `支流末端在第 ${t.x[n - 1].toFixed(1)} 列，走到了图边`);
    assert.ok(on.has(at(Math.floor(t.x[n - 1]), Math.floor(t.y[n - 1]))), "支流末端落在干流的河道格上");
    const along = t.x.filter((x, k) => on.has(at(Math.floor(x), Math.floor(t.y[k])))).length;
    assert.ok(along <= 2, `支流有 ${along} 个顶点压在干流的河道格上`);
    assert.ok(nonIncreasing(t.z), "支流谷底线有回升");
  });
  it("出图那头在图边的带里沿边走：从进带的地方直着出图", () => {
    const K = 0.1, z = new Float32Array(C * R), wat = new Uint8Array(C * R);
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++)   // 第 30 列一道向北的谷；图边两行更低、越往西越低
      z[at(c, r)] = r >= R - 2 ? 150 + 2 * c : 300 - 2 * r + 30 * Math.min(1, Math.abs(c - 30) / 3);
    const v = xyz(routeRivers(C, R, K, z, wat, [{ pts: [[30.5, 10], [30.5, R + 3]], widthM: 40 }])[0].V), n = v.x.length;
    assert.ok(v.y[n - 1] > R && Math.abs(v.x[n - 1] - 30.5) < 3, `出图在 (${v.x[n - 1].toFixed(1)}, ${v.y[n - 1].toFixed(1)})`);
    assert.ok(v.x.every((x, k) => v.y[k] < R - 2 || Math.abs(x - 30.5) < 3), "边上的带里有沿边走的顶点");
  });
  it("折线出了图幅又回来：每段各出一条；图幅内不足两格的不出", () => {
    const { z, wat } = ground();
    const out = routeRivers(C, R, KM, z, wat, [{ pts: [[-3, 20.5], [20, 20.5], [20, -5], [40, -5], [40, 20.5], [C + 3, 20.5]], widthM: 200 }, { pts: [[-2, -2], [0.2, 0.2]], widthM: 50 }]);
    assert.deepStrictEqual(out.map(r => r.src), [0, 0]);
  });
});

describe("重走河道：谷底线与刻通", () => {
  it("谷里有一道坎：谷底线沿程只降不升，坎被刻开，别处只降不升", () => {
    const { z, wat } = ground({ sill: true }), z0 = Float32Array.from(z), out = routeRivers(C, R, KM, z, wat, [line(20.5)]), v = xyz(out[0].V);
    assert.ok(nonIncreasing(v.z), "谷底线有回升");
    const cs = chanCells(out[0].V, C, R);
    assert.ok(cs.i.every(i => z[i] <= z0[i] + 1e-3), "河道格被垫高了");
    assert.ok(cs.i.every((i, q) => z[i] === Math.fround(v.z[cs.k[q]])), "河道格的高程就是谷底线");
    const sill = cs.i.filter(i => z0[i] - z[i] > 10);
    assert.ok(sill.length >= 1 && sill.every(i => i % C >= 28 && i % C <= 32), `刻深过 10 m 的河道格 ${sill.length} 个`);
    assert.ok(z.every((e, i) => e <= z0[i]), "有格被垫高");
  });
  it("谷坡：谷底半宽之内是平底，之外按谷坡回到原地面", () => {
    const z = new Float32Array(C * R).fill(500), wat = new Uint8Array(C * R);
    for (let c = 0; c < C; c++) z[at(c, 20)] = 300 - c;   // 高原上一道一格宽的缝：谷壁全靠刻
    const out = routeRivers(C, R, 0.1, z, wat, [line(20.5)]), v = xyz(out[0].V);
    assert.ok(v.hw.every(h => h === VALLEY_FLOOR_M), "窄河用谷底半宽的下限");
    const c = 30, zc = z[at(c, 20)];
    assert.ok(Math.abs(z[at(c, 21)] - zc) < 1.5, "离河一格（100 m）还在平底里");
    const d = 6, want = zc + SNAP_VALLEY_SLOPE * (d * 100 - VALLEY_FLOOR_M);
    assert.ok(Math.abs(z[at(c, 20 + d)] - want) < 3, `离河 ${d} 格 ${z[at(c, 20 + d)].toFixed(1)}，按谷坡该是 ${want.toFixed(1)}`);
    assert.strictEqual(z[at(c, 39)], 500, "谷坡升回原地面之外不动");
  });
  it("流进湖里的河：末端不低于湖面之上半米，湖的最低岸格不被刻低", () => {
    const { z, wat } = ground({ lake: true }), z0 = Float32Array.from(z), out = routeRivers(C, R, KM, z, wat, [{ pts: [[-3, 20.5], [55, 20.5]], widthM: 200 }]), v = xyz(out[0].V);
    assert.ok(nonIncreasing(v.z) && v.z[v.z.length - 1] >= 270.5, `末端 ${v.z[v.z.length - 1]}`);
    const rim: number[] = [];
    for (let r = 15; r <= 29; r++) for (let c = 49; c < C; c++) if (!wat[at(c, r)]) rim.push(at(c, r));
    assert.strictEqual(Math.min(...rim.map(i => z[i])), Math.min(...rim.map(i => z0[i])));
    assert.ok(wat.every((w, i) => !w || z[i] === 270), "水格不动");
  });
  it("支流汇进干流：末端落在干流的新河道上，谷底不低于干流在那里的谷底", () => {
    const { z, wat } = ground();
    const out = routeRivers(C, R, KM, z, wat, [{ pts: [[25, R + 3], [25, 20.5]], widthM: 60 }, line(20.5)]);
    assert.deepStrictEqual(out.map(r => r.src), [1, 0], "干流在前");
    const main = new Set(chanCells(out[0].V, C, R).i), t = xyz(out[1].V), n = t.x.length;
    assert.ok(main.has(at(Math.floor(t.x[n - 1]), Math.floor(t.y[n - 1]))), "支流末端不在干流的河道格上");
    assert.ok(nonIncreasing(t.z) && t.z[n - 1] >= z[at(Math.floor(t.x[n - 1]), Math.floor(t.y[n - 1]))] - 1e-3);
  });
});

describe("重走河道：走在斜坡上的宽河", () => {
  it("谷底线取谷底宽度之内的最低处：展开之后没有一个谷底格比它归属的那一点更低", () => {
    const z = new Float32Array(C * R), wat = new Uint8Array(C * R);
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) z[at(c, r)] = 400 - 2 * c + 1.5 * r;   // 向东降，同时向南降：河的南岸比河道线低
    const z0 = Float32Array.from(z), V = routeRivers(C, R, KM, z, wat, [{ pts: [[-3, 20.5], [C + 3, 20.5]], widthM: 5000 }])[0].V;
    const bb = { lonMin: 0, lonMax: C * 0.01, latMin: 0, latMax: R * 0.01 };
    const f = snapField({ ...packSnap(bb, 0.01, C, R, ["plain"], -1, new Uint16Array(C * R), 0.01, C, R, z0), riv: packRiv([V], 1000), v: 2 }, { bb, step: 0.01, cols: C, rows: R })!;
    let n = 0;
    for (let j = 0; j < C * R; j++) if (f.ord![j] >= 0) { n++; assert.ok(Math.abs(f.chan![j] - f.vz![f.ord![j]]) < 1e-3, `格 ${j}：${f.chan![j].toFixed(2)} 对 ${f.vz![f.ord![j]].toFixed(2)}`); }
    assert.ok(n > 3 * C, `谷底格 ${n} 个`);
    assert.ok(nonIncreasing(xyz(V).z));
  });
});
