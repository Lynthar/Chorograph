/* 铺满一圈的球面图：±180° 经线两边相接——寻路、行军账的直线、道路与河的标格、沿途报告与部队走动都走短边。
   不满一圈的图与平面图一个字不变（黄金基准另由 parity 锁着）。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, roadCellSet, turnLon, type Grid } from "../src/core/grid.ts";
import { astar, computeMarch, computeRoute, effortRoute, lonlatToCell, type LL } from "../src/core/route.ts";
import { bearingDeg, unitPos } from "../src/core/units.ts";
import { distKm, shortLon } from "../src/core/geo.ts";
import { drawEdges } from "../src/render/edges.ts";
import { pickEdge } from "../src/render/pick.ts";
import { riverCells } from "../src/core/world.ts";
import { straightBlockedKm } from "../src/core/march.ts";
import { raiseInput } from "../src/app/editops.ts";
import type { Edge, Meta, Unit, World, WorldNode } from "../src/core/types.ts";

const ALL = { lonMin: -180, lonMax: 180, latMin: -60, latMax: 60 };
const M: Meta = { worldModel: "sphere", planetRadiusKm: 6371, terrain: "plain", bbox: ALL, gridN: 720 };
const globe = (at: (lon: number, lat: number) => string = () => "plain", meta: Meta = M): Grid => {
  const g = buildGridCells(meta, [], 0);
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) g.cells[r][c] = at(g.bb.lonMin + (c + 0.5) * g.step, g.bb.latMin + (r + 0.5) * g.step);
  return g;
};
const P = (lon: number, lat: number): { lon: number; lat: number } => ({ lon, lat });
/** 折线相邻两点的经差（取短边）最大多少度 */
const jump = (path: LL[]): number => Math.max(...path.slice(1).map((q, i) => Math.abs(shortLon(q[0] - path[i][0]))));

describe("±180° 经线两边相接", () => {
  it("只有铺满一圈的球面图才接：区域图、平面图不接", () => {
    assert.strictEqual(buildGridCells(M, [], 0).wrap, true);
    for (const m of [{ ...M, worldModel: "flat", kmPerDeg: 111 }, { ...M, bbox: { ...ALL, lonMin: -179 } }, { ...M, bbox: { lonMin: 0, lonMax: 48, latMin: 0, latMax: 30 }, gridN: 96 }] as Meta[])
      assert.strictEqual(buildGridCells(m, [], 0).wrap, undefined, JSON.stringify(m.bbox));
  });
  it("水行跨过去：里程接近大圆距离，路线真的越过 180°，来回一样长", () => {
    const g = globe(() => "water"), w = { nodes: [] };
    const go = computeMarch(M, g, undefined, w, 0, P(150, 0), P(-150, 0), "water"), back = computeMarch(M, g, undefined, w, 0, P(-150, 0), P(150, 0), "water");
    assert.ok(go.dist! < 1.02 * go.straight, `直线 ${go.straight.toFixed(0)}，里程 ${go.dist!.toFixed(0)}`);
    assert.ok(Math.abs(go.dist! - back.dist!) < 1e-6 * go.dist! && jump(go.path!) < 60.001);
    const old = computeRoute(M, g, undefined, w, 0, P(150, 0), P(-150, 0), "water");   // 没盖行程账章的图走旧口径，同样接上
    assert.ok(old.dist! < 1.02 * old.straight && jump(old.path!) < 1 && old.path!.some(p => p[0] > 179) && old.path!.some(p => p[0] < -179));
    assert.ok(Math.abs(Object.values(old.report!.terr).reduce((a, b) => a + b, 0) - old.dist!) < 1e-6 && Object.keys(old.report!.terr).join() === "water", "沿途地形不混进 0° 附近的格");
  });
  it("中间隔着陆地就绕：接上之后照样认障碍", () => {
    const g = globe((lon, lat) => Math.abs(shortLon(lon - 180)) < 3 && lat < 40 ? "plain" : "water");
    const r = astar(M, g, undefined, [150, 0], [-150, 0], "water")!;
    assert.ok(Math.max(...r.path.map(p => p[1])) > 40 && r.path.every(p => { const [y, x] = lonlatToCell(g, p[0], p[1]); return g.cells[y][x] === "water"; }));
  });
  it("点在相邻那份世界拷贝上（经度越过 180°）与折回来的是同一条路", () => {
    const g = globe(), w = { nodes: [] };
    for (const arm of ["land", "water"] as const) {
      const sea = arm === "water" ? globe(() => "water") : g;
      const a = computeMarch(M, sea, undefined, w, 0, P(150, 5), P(210, -5), arm), b = computeMarch(M, sea, undefined, w, 0, P(510, 5), P(-150, -5), arm);
      assert.ok(Math.abs(a.dist! - b.dist!) < 1e-6 && Math.abs(a.eff - b.eff) < 1e-6, arm);
    }
    assert.strictEqual(turnLon(g, 210), -150); assert.strictEqual(turnLon(g, 180), 180);
  });
  it("陆行的直线也走短边：平原上折合里程就是大圆距离那么多，途经的地点认得出", () => {
    const g = globe(), node = { id: "n", 名称: "接缝城", type: "city", lon: -179.9, lat: 0.1 } as WorldNode;
    const r = effortRoute(M, g, undefined, [170, 0.1], [-170, 0.1], "land");
    assert.strictEqual(r.via, "line");
    assert.ok(Math.abs(r.eff - distKm(M, 170, 0.1, -170, 0.1)) < 1 && r.path.length > 30 && jump(r.path) <= g.step + 1e-9, `${r.eff}`);
    const rep = computeMarch(M, g, undefined, { nodes: [node] }, 0, P(170, 0.1), P(-170, 0.1), "land").report!;
    assert.deepStrictEqual(rep.via.map(n => n.id), ["n"]);
  });
  it("不跨线的路逐位不变", () => {
    const g = globe((lon, lat) => (Math.sin(lon / 7) + Math.cos(lat / 5) > 0.3 ? "hill" : "plain")), plain = { ...g };
    delete plain.wrap;
    for (const [a, b] of [[[10, 10], [60, -20]], [[-120, 30], [-90, 31]], [[0, 0], [100, 0]]] as [LL, LL][])
      assert.deepStrictEqual(effortRoute(M, g, undefined, a, b, "land"), effortRoute(M, plain, undefined, a, b, "land"));
  });
  it("跨线的道路只标接缝两边那几格，手画折线与连两地的一样；走在上面折合里程减半", () => {
    const g = globe(), nodes = [{ id: "a", type: "city", lon: 178, lat: 0.2 }, { id: "b", type: "city", lon: -178, lat: 0.2 }] as WorldNode[];
    const link = roadCellSet(nodes, [{ from: "a", to: "b", type: "road" }] as Edge[], 0, g), free = roadCellSet([], [{ type: "road", pts: [[178, 0.2], [-178, 0.2]] }] as Edge[], 0, g);
    assert.deepStrictEqual([...link].sort(), [...free].sort());
    const cols = [...link].map(k => +k.split(",")[1]);
    assert.ok(link.size === 9 && cols.every(c => c <= 4 || c >= 715), [...link].join(" "));
    const r = effortRoute(M, g, link, [178, 0.2], [-178, 0.2], "land");
    assert.ok(Math.abs(r.eff / r.dist - 0.5) < 0.01, `${r.eff} / ${r.dist}`);
    const coarse = globe(() => "plain", { ...M, gridN: 360 });   // 1° 及更粗的网格走定数采样那一支
    assert.ok([...roadCellSet(nodes, [{ from: "a", to: "b", type: "road" }] as Edge[], 0, coarse)].every(k => { const c = +k.split(",")[1]; return c <= 2 || c >= 357; }));
  });
  it("跨线的河只记接缝两边那几格，点写在相邻那份拷贝上也一样；伸到天边的点照样很快算完", () => {
    const at = (pts: LL[], meta: Meta = M): number[] => [...new Set(riverCells(meta, pts).map(i => i % 720))].sort((a, b) => a - b), near180 = [0, 1, 2, 3, 716, 717, 718, 719];
    for (const pts of [[[178.25, 0.2], [-178.25, 0.2]], [[-178.25, 0.2], [178.25, 0.2]], [[178.25, 0.2], [181.75, 0.2]]] as LL[][]) assert.deepStrictEqual(at(pts), near180, JSON.stringify(pts));
    const t0 = performance.now(), far = riverCells({ ...M, worldModel: "flat", kmPerDeg: 111 }, [[0.1, 0.1], [1e6, 0.1], [1e6, 1e6], [0.1, 1e6]]);
    assert.ok(far.length === 360 && performance.now() - t0 < 200, `${far.length} 格`);
  });
  it("直线压过的水面也走短边：接缝上的海数得到，背面的海不数", () => {
    const seam = globe(lon => (Math.abs(lon) > 178 ? "water" : "plain")), back = globe(lon => (Math.abs(lon) < 90 ? "water" : "plain")), of = (g: Grid): number => straightBlockedKm(M, g, P(170, 0.1), P(-170, 0.1), "land");
    assert.ok(Math.abs(of(seam) - 4 * 111.19) < 60, `${of(seam)}`);
    assert.strictEqual(of(back), 0);
  });
  it("造山：跨线的河与贴着接缝的水，都护着接缝两边的格，背面的不动", () => {
    const g = globe((lon, lat) => (lon > 179.5 && lat > 20 && lat < 20.5 ? "water" : "plain")), w = { meta: { ...M, terrain: "snapshot" }, nodes: [], edges: [{ type: "river", pts: [[178.25, 0.2], [-178.25, 0.2]] }], heightOverrides: [], upliftDraft: [{ lon: 0.25, lat: 40.25, peakM: 3000 }] } as unknown as World;
    const inp = raiseInput(w, g, 0)!, cols = (a: Uint8Array): number[] => [...new Set([...a.keys()].filter(i => a[i]).map(i => i % g.cols))].sort((x, y) => x - y);
    assert.deepStrictEqual(cols(inp.river), [0, 1, 2, 3, 716, 717, 718, 719]);
    assert.deepStrictEqual(cols(inp.fixed), [0, 718, 719]);
  });
  it("连两地的线画在短的那一边，点得中的就是画出来的", () => {
    const nodes = [{ id: "a", type: "city", lon: 178, lat: 0 }, { id: "b", type: "city", lon: -178, lat: 0 }] as WorldNode[];
    for (const type of ["road", "rail", "trade", "wall"]) for (const lon0 of [180, -180, 0]) {
      const w = { meta: M, factions: [], nodes, decor: [], units: [], edges: [{ type, from: "a", to: "b" }] } as unknown as World, cam = { lon0, lat0: 0, degPerPx: 0.05, w: 800, h: 600, flat: false }, xs: number[] = [];
      const c = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, { set: (t, k, v) => { t[k as string] = v; return true; }, get: (t, k) => k in t ? t[k as string] : k === "moveTo" || k === "lineTo" ? (x: number) => { xs.push(x); } : () => {} });
      for (const lonShift of [-360, 0, 360]) drawEdges(c as unknown as CanvasRenderingContext2D, { ...cam, lonShift }, M, w, 0, new Map(nodes.map(n => [n.id, n])), {}, null, undefined);
      const mid = pickEdge(cam, M, w, 0, 400, 300);
      if (lon0 === 0) assert.ok(!xs.length && !mid, `${type}：0° 那边什么都没有`);
      else assert.ok(mid && Math.min(...xs) > 340 && Math.min(...xs) < 370 && Math.max(...xs) > 430 && Math.max(...xs) < 460, `${type} @${lon0}：画在 ${Math.min(...xs)}…${Math.max(...xs)}`);
    }
  });
  it("绕弯的路跨过 180°：经度接着往外数，不折回来绕地球一圈", () => {
    const g = globe((lon, lat) => (Math.abs(lat) < 12 && Math.abs(Math.abs(lon) - 180) < 3 ? "alpine" : "plain")), r = effortRoute({ ...M, marchVer: 3 }, g, undefined, [170, 1], [-170, -1], "land");
    assert.strictEqual(r.via, "detour");
    for (let i = 1; i < r.path.length; i++) assert.ok(Math.abs(r.path[i][0] - r.path[i - 1][0]) < 1, `${r.path[i - 1]} → ${r.path[i]}`);
    const [p, q] = [r.path[0], r.path[r.path.length - 1]];
    assert.ok(Math.abs(p[0] - 170) < 1e-9 && Math.abs(q[0] - 190) < 1e-9, `${p} … ${q}`);
    const old = effortRoute({ ...M, marchVer: 2 }, g, undefined, [170, 1], [-170, -1], "land");
    assert.ok(r.eff < old.eff && r.dist < old.dist, `${old.dist} → ${r.dist}`);
  });
  it("部队在两个航点之间走短边，方位也按短边；平面图照直线插", () => {
    const u = { id: "u", 名称: "队", track: [{ t: 0, lon: 170, lat: 0 }, { t: 10, lon: -170, lat: 10 }] } as Unit;
    assert.deepStrictEqual([2, 5, 8].map(t => +unitPos(M, u, t)!.lon.toFixed(9)), [174, -180, -174]);
    assert.strictEqual(unitPos({ worldModel: "flat" }, u, 5)!.lon, 0);
    assert.ok(Math.abs(bearingDeg(M, 170, 0, -170, 0)! - 90) < 1e-9 && Math.abs(bearingDeg({ worldModel: "flat" }, 170, 0, -170, 0)! - 270) < 1e-9);
  });
});
