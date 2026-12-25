/* 水行的吃水：水深从哪来（core/elev.bedDepth）、哪些格走不了（core/route.shoalCells）、发单与 Worker 那头怎么用 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { batch } from "@preact/signals-core";
import { buildGridCells, gridGeom } from "../src/core/grid.ts";
import { hasBed, packSnap, snapField } from "../src/core/snap.ts";
import { bedDepth } from "../src/core/elev.ts";
import { computeMarch, computeRoute, shoalCells, withShoals, type ComputedRoute } from "../src/core/route.ts";
import { handleRouteMsg, type RouteCtx } from "../src/worker/routeProto.ts";
import { wireRoute } from "../src/shell/orchestrate.ts";
import { armSig, draftSig, modeSig, routeBusySig, routePtsSig, routeResSig } from "../src/app/state.ts";
import type { HeightOverride, Meta, TerrainOverride, TerrainSnap } from "../src/core/types.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";

/* 60×40 格、每格 1 km 的海：一道南北向的浅滩（12 米深，第 28–31 列）横在中间，北头第 34 行有一格宽的 100 米水道；右上角一口没有水深数据的湖 */
const N = 60, R = 40, META: Meta = { worldModel: "flat", kmPerDeg: 100, terrain: "snapshot", gridN: N, bbox: { lonMin: 0, lonMax: 0.6, latMin: 0, latMax: 0.4 } };
const G = gridGeom(META), cls = new Uint16Array(N * R).fill(1), hm = new Float32Array(N * R).fill(-300);
for (let r = 0; r < R; r++) for (let c = 28; c < 32; c++) hm[r * N + c] = r === 34 ? -100 : -12;
for (let r = 36; r < 40; r++) for (let c = 50; c < 60; c++) { const i = r * N + c, lake = r > 36 && c > 50 && r < 39 && c < 59; cls[i] = lake ? 2 : 0; hm[i] = lake ? NaN : 40; }
const SNAP: TerrainSnap = { ...packSnap(META.bbox!, G.step, N, R, ["plain", "water", "water"], 1, cls, G.step, N, R, hm), v: 4, src: "import" };
const mk = (tov: TerrainOverride[] = []) => buildGridCells(META, tov, 0, undefined, snapField(SNAP, G));
const at = (c: number, r: number): { lon: number; lat: number } => ({ lon: (c + 0.5) / 100, lat: (r + 0.5) / 100 });
const A = at(10, 10), B = at(50, 10);
const go = (draft: number, hov?: HeightOverride[], tov?: TerrainOverride[]) => {
  const g = mk(tov), s = shoalCells(g, bedDepth(META, hov, g, 0), draft);
  return computeMarch(META, s ? withShoals(g, s) : g, undefined, { nodes: [] }, 0, A, B, "water");
};
const crossRow = (path: [number, number][]): number => { const i = path.findIndex(p => p[0] >= 0.3); return Math.floor((path[i - 1][1] + (path[i][1] - path[i - 1][1]) * (0.3 - path[i - 1][0]) / (path[i][0] - path[i - 1][0])) * 100); };

describe("吃水", () => {
  it("不限时直穿浅滩；吃水比浅滩深就改走水道；比水道还深就走不通", () => {
    assert.ok(go(0).via === "line" && go(12).via === "line", "正好 12 米的水，12 米的船过得去");
    const r = go(15);
    assert.ok(r.via === "detour" && crossRow(r.path as [number, number][]) === 34, `从第 ${crossRow(r.path as [number, number][])} 行过的`);
    assert.ok(go(101).fail === true);
  });
  it("没有水深数据的水照走；能行船却不是水面的地（沼泽、沿海）有了吃水就不走", () => {
    const g = mk([{ lon: at(5, 5).lon, lat: at(5, 5).lat, t: "plain/marsh" }, { lon: at(6, 5).lon, lat: at(6, 5).lat, t: "coast" }]), d = bedDepth(META, undefined, g, 0)!, s = shoalCells(g, d, 15)!;
    const i = (c: number, r: number): number => r * N + c;
    assert.ok(Number.isNaN(d[i(54, 37)]) && s[i(54, 37)] === 0 && Number.isNaN(d[i(50, 36)]) && s[i(50, 36)] === 0, "湖没有数据照走；陆格本来就走不了，不必标");
    assert.deepStrictEqual([s[i(5, 5)], s[i(6, 5)], s[i(29, 10)], s[i(29, 34)], s[i(10, 10)]], [1, 1, 1, 0, 0]);
    assert.strictEqual(shoalCells(g, null, 15), null); assert.strictEqual(shoalCells(g, d, 0), null);
  });
  it("高程笔挖深的水道走得通，垫高的水道堵得上", () => {
    const strip = (r: number, dh: number): HeightOverride[] => Array.from({ length: 4 }, (_, k) => ({ ...at(28 + k, r), dh: dh / 2000 }));
    const dug = go(15, strip(12, -50));
    assert.strictEqual(crossRow(dug.path as [number, number][]), 12);
    assert.ok(Math.abs(bedDepth(META, strip(12, -50), mk(), 0)![12 * N + 29] - 62) < 0.01);
    assert.ok(go(15, strip(34, 95)).fail === true, "水道垫到只剩 5 米");
  });
  it("别的图没有水底数据：给不出水深、也不出吃水那一行", () => {
    assert.strictEqual(bedDepth({ ...META, terrain: "plain" }, undefined, buildGridCells({ ...META, terrain: "plain" }, [], 0), 0), null);
    assert.ok(hasBed({ meta: META, terrainSnap: SNAP }) && !hasBed({ meta: META, terrainSnap: { ...SNAP, v: 3 } }) && !hasBed({ meta: { terrain: "plain" } }));
  });
  it("Worker 那头：两种口径的单都认 shoal，不带就照旧", () => {
    const g = mk(), shoal = shoalCells(g, bedDepth(META, undefined, g, 0), 15), st: RouteCtx = { meta: META, grid: g, roads: new Set(), world: { nodes: [] }, yearNow: 0 };
    for (const t of ["route", "marchRoute"] as const) {
      const a = handleRouteMsg(st, { t, id: 1, A, B, arm: "water", shoal }) as { res: ComputedRoute }, b = handleRouteMsg(st, { t, id: 2, A, B, arm: "water" }) as { res: ComputedRoute };
      assert.ok(crossRow(a.res.path as [number, number][]) === 34 && b.res.dist! < a.res.dist! - 5, t);
    }
    assert.strictEqual(computeRoute(META, g, undefined, { nodes: [] }, 0, A, B, "water").dist!.toFixed(6), (handleRouteMsg(st, { t: "route", id: 3, A, B, arm: "water", shoal: null }) as { res: ComputedRoute }).res.dist!.toFixed(6));
  });
  it("改吃水当场重算；只有水行带着它发单", async () => {
    const sent: (Uint8Array | null | undefined)[] = [], mode0 = modeSig.peek(), arm0 = armSig.peek();
    const ctx = { meta: META, grid: mk(), routeClient: { route: (_a: unknown, _b: unknown, _c: unknown, shoal?: Uint8Array | null) => { sent.push(shoal); return Promise.resolve(null); } } } as unknown as ShellCtx, off = wireRoute(ctx);
    const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0));
    try {
      batch(() => { armSig.value = "water"; modeSig.value = "route"; routePtsSig.value = [A, B]; }); await tick();
      draftSig.value = 15; await tick();
      armSig.value = "land"; await tick();
      assert.deepStrictEqual(sent.map(s => (s ? s.reduce((a, b) => a + b, 0) : 0)), [0, 4 * (R - 1), 0]);
    } finally { off(); batch(() => { draftSig.value = 0; armSig.value = arm0; modeSig.value = mode0; routePtsSig.value = []; routeResSig.value = null; routeBusySig.value = false; }); }
  });
});
