/* 屏上那份地形＝一份侵蚀解 + 现在的粗格面对它出自的那份的增量（shell/host、shell/tiles、交给战术图的母图快照）：不管经过哪些步骤，
   停下来之后与「把同一份世界从头打开」是同一份。侵蚀与块用按单的内容定的假场（粗格 + 山地上的纹理 + 按键取的小偏移），中尺度与抬升真算 */
import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createHost, type Host } from "../src/shell/host.ts";
import { landWorld } from "../src/shell/orchestrate.ts";
import { applyUplift, foldIntoErosion, paintHeightPath, paintTerrainPath, paintUpliftPath, setErodeMode } from "../src/app/editops.ts";
import { erodePhaseSig, erodeProgSig, gridVerSig, mutateWorld, readOnlySig, redoWorld, ruleFieldSig, undoWorld, worldSig, yearSig } from "../src/app/state.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { buildGridCells, gridGeom, type Grid } from "../src/core/grid.ts";
import { buildSurface, elevBilinear, elevUnitM, type ElevField, type FieldGeom } from "../src/core/elev.ts";
import { erodeKey, upscaleOf, type ErodeInput } from "../src/core/erode.ts";
import { createTacticalWorld } from "../src/core/tactical.ts";
import { snapField } from "../src/core/snap.ts";
import { terrainProps } from "../src/core/constants.ts";
import { handleRouteMsg, type MesoReply, type RouteCtx, type RouteRequest, type UpliftReply } from "../src/worker/routeProto.ts";
import type { UpliftCells } from "../src/core/gen2.ts";
import type { TileLayer } from "../src/core/tiles.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";
import type { Meta, World, WorldNode } from "../src/core/types.ts";

const els: Record<string, unknown> = { canvasWrap: { dataset: {}, clientWidth: 200, clientHeight: 150 } };
(globalThis as { document?: unknown }).document = { getElementById: (id: string) => (els[id] ||= { dataset: {}, value: "" }) };

const flush = async (n = 3): Promise<void> => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const rng = (s: number) => (): number => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const hash = (s: string): number => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** 假侵蚀：结果只由单的内容定。山地（粗格高过 0.3）上叠一层格边一成波长的纹理当脊谷，整幅再按键取一个 20 m 以内的偏移——换了单认得出 */
function fakeErode(inp: ErodeInput): ElevField {
  const ne = inp.nest, sx = ne ? ne.sx : upscaleOf(inp.cols, inp.rows, inp.cap, inp.axisMax), off = (hash(erodeKey(inp)) % 1000) / 1e5;
  const w = ne ? ne.wcols : inp.cols, h = ne ? ne.wrows : inp.rows, ox = ne ? ne.wx - ne.x0 : 0, oy = ne ? ne.wy - ne.y0 : 0, st = inp.step / sx;
  const lonMin = inp.bb.lonMin + ox * inp.step, latMin = inp.bb.latMin + oy * inp.step, cols = w * sx, rows = h * sx, data = new Float32Array(cols * rows), k = 2 * Math.PI / (inp.step * 0.4);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = (oy + ((r / sx) | 0)) * inp.cols + ox + ((c / sx) | 0), e = inp.elev0[i] + inp.hovGrid[i];
    data[r * cols + c] = e - 0.02 + off + (e > 0.3 ? 0.1 * Math.sin(k * (lonMin + (c + 0.5) * st)) * Math.sin(k * (latMin + (r + 0.5) * st)) : 0);
  }
  return { bb: { lonMin, latMin, lonMax: lonMin + w * inp.step, latMax: latMin + h * inp.step }, step: st, cols, rows, data, eroded: true };
}
/* 中尺度与抬升按单的内容记着：各条用例共用几张小图 */
const lane: RouteCtx = {}, solved = new Map<string, unknown>();
function solve<R>(msg: RouteRequest & { t: "meso" | "uplift" }): R {
  const c = msg.t === "uplift" ? msg.cells : null, k = JSON.stringify([msg.t, msg.meta.genSeed, msg.geom, c && [[...c.idx], [...c.peakM], [...(c.fidx || [])], [...(c.floorM || [])]]]);
  if (!solved.has(k)) solved.set(k, handleRouteMsg(lane, structuredClone(msg)));
  return structuredClone(solved.get(k)) as R;
}

type Lane = "e" | "u" | "t" | "m";
interface Rig { ctx: ShellCtx; host: Host; jobs: { lane: Lane; go(ok: boolean): void }[]; shown: { field?: ElevField; rule?: ElevField; ws?: Float32Array; layer: TileLayer | null; ups: number } }
/** 外壳夹具：各车道的单挂在 jobs 里等放行（auto＝当场放行）；shown＝渲染器手里那份 */
function rig(auto: boolean, tileLanes: number): Rig {
  const jobs: Rig["jobs"] = [], shown: Rig["shown"] = { layer: null, ups: 0 };
  const ask = <T>(l: Lane, fn: () => T): Promise<T | null> => new Promise(res => {
    const j = { lane: l, go: (ok: boolean): void => { const i = jobs.indexOf(j); if (i < 0) return; jobs.splice(i, 1); res(ok ? fn() : null); } };
    jobs.push(j);
    if (auto) queueMicrotask(() => j.go(true));
  });
  const kill = (l: Lane): void => { for (const j of jobs.filter(x => x.lane === l)) j.go(false); };
  const ctx = {
    canvas: {}, ov: {}, DPR: 1, meta: {}, view: { lon0: 100, lat0: 30, degPerPx: 0.001 }, grid: null, elevField: null, ruleField: null, tileLayer: null, wsurf: null,
    routeClient: {
      setContext: () => {}, tileLanes,
      erode: (i: ErodeInput) => ask("e", () => fakeErode(i)), cancelErode: () => kill("e"), erodeUltra: (i: ErodeInput) => ask("u", () => fakeErode(i)), cancelUltra: () => kill("u"),
      erodeCarve: (i: ErodeInput) => ask("t", () => ({ data: new Float32Array(i.cols * i.rows), geo: { bb: i.bb, step: i.step, cols: i.cols, rows: i.rows } })), erodeTile: (i: ErodeInput) => ask("t", () => fakeErode(i)),
      meso: (meta: Meta, geom: FieldGeom) => ask("m", () => solve<MesoReply>({ t: "meso", id: 1, meta, geom, sg: null })),
      uplift: (meta: Meta, geom: FieldGeom, cells: UpliftCells) => ask("m", () => solve<UpliftReply>({ t: "uplift", id: 1, meta, geom, cells, sg: null })),
      cancelMeso: () => kill("m"), mesoHolds: () => true
    },
    R: { uploadGrid: (_g: Grid, w: Float32Array, f: ElevField, r: ElevField) => { shown.field = f; shown.rule = r; shown.ws = w; shown.ups++; }, uploadTiles: (L: TileLayer | null) => { shown.layer = L; } },
    builtFor: null, repaint: null, onReframe: null, lib: null, mapId: null, source: "browser", folderDir: null, fcache: {}, bootNote: "", savedAt: null, saveErr: null, libOpen: false
  } as unknown as ShellCtx;
  const h = createHost(ctx), sync = (): void => { ctx.meta = worldSig.peek()!.meta; };   // 生产里编排先把 ctx.meta 换成现在的再重建
  return { ctx, jobs, shown, host: { ...h, rebuild: () => { sync(); h.rebuild(); }, rebuildIfNeeded: () => { sync(); h.rebuildIfNeeded(); } } };
}
/** 把在等的单都放完、防抖与相位都走完 */
async function settle(R: Rig): Promise<void> {
  for (let idle = 0; idle < 3;) {
    await flush(1); mock.timers.tick(70); await flush(1);
    if (R.jobs.length) { idle = 0; R.jobs[0].go(true); } else if (++idle === 2) { mock.timers.tick(6000); await flush(); }
  }
}
const open = (R: Rig, w: World, id: string, year = 3050): void => { landWorld(R.ctx, w, id, year); yearSig.value = year; R.host.rebuildIfNeeded(); };
const maxDiff = (a?: ArrayLike<number>, b?: ArrayLike<number>): number => {
  if (!a || !b || a.length !== b.length) return Infinity;
  let m = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (!(d <= m)) m = d; } return m;
};
const layerDiff = (a: TileLayer | null, b: TileLayer | null): number =>
  !a || !b ? (a === b ? 0 : Infinity) : a.tiles.size !== b.tiles.size ? Infinity : Math.max(0, ...[...b.tiles].map(([i, d]) => maxDiff(a.tiles.get(i), d)));

const TAC: Meta = { worldModel: "sphere", terrain: "plain", mapKind: "tactical", relief: 0.5, bbox: { lonMin: 100, lonMax: 100.06, latMin: 30, latMax: 30.06 } };
const STRAT: Meta = { worldModel: "sphere", terrain: "plain", relief: 0.5, gridN: 260, bbox: { lonMin: 100, lonMax: 115, latMin: 30, latMax: 40 } };
const V2: Meta = { worldModel: "sphere", planetRadiusKm: 10000, terrain: "auto", genVer: 2, genSeed: 7, genStyle: "multi", relief: 0.7, gridN: 60, bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } };
const world = (meta: Meta, over: Partial<World> = {}): World => Object.assign(normalizeWorld({ meta: { 名称: "图", ...meta } }), over);

beforeEach(() => { mock.timers.enable({ apis: ["setTimeout"] }); readOnlySig.value = false; });
afterEach(() => { mock.timers.reset(); });

describe("屏上那份地形与从头打开是同一份（随机走查）", () => {
  /** 随机编辑 / 侵蚀 / 应用抬升 / 撤销重做 / 拨年 / 换档 / 换图，与各车道回执乱序交错；走完放空，核收尾状态与从头打开的那份 */
  async function walk(meta: Meta, tileLanes: number, seed: number, steps = 14): Promise<string> {
    const r = rng(seed * 7919), R = rig(false, tileLanes), log: string[] = [], pick = <T>(a: readonly T[]): T => a[(r() * a.length) | 0];
    const start = (q: () => number): World => {
      const m = q(), bb = meta.bbox!, W = bb.lonMax - bb.lonMin, at = (): { lon: number; lat: number } => ({ lon: +(bb.lonMin + W * (0.2 + 0.6 * q())).toFixed(4), lat: +(bb.latMin + (bb.latMax - bb.latMin) * (0.2 + 0.6 * q())).toFixed(4) });
      const w = world({ ...meta, ...(m < 0.6 ? { erode: "base" as const } : m < 0.68 ? { erode: "none" as const } : {}) });
      if (q() < 0.6) w.terrainOverrides = [{ ...at(), t: "mountain", step: W / 8, since: 3055 }];
      if (q() < 0.3) w.heightOverrides = [{ ...at(), dh: 0.3, step: W / 10, since: 3052, until: 3056 }];
      if (q() < 0.5 && w.meta.erode === "base") w.baseOverrides = {};
      return w;
    };
    const maps = [start(rng(seed)), start(rng(seed + 5000))];
    let cur = 0;
    open(R, maps[0], "a" + seed);
    const g = (): Grid => R.ctx.grid!, spot = (): [number, number] => { const b = g().bb; return [b.lonMin + (b.lonMax - b.lonMin) * (0.15 + 0.7 * r()), b.latMin + (b.latMax - b.latMin) * (0.15 + 0.7 * r())]; };
    if (r() < 0.6) await settle(R);
    for (let s = 0; s < steps; s++) {
      const x = r();
      if (x < 0.16) {
        const t = pick(["mountain", "plain", "hill", "water"]);
        mutateWorld(w => { paintTerrainPath(w, g(), yearSig.peek(), [spot()], t, 1 + ((r() * 5) | 0), r() < 0.15, null, "lf"); }, { grid: false }); log.push(t);
        if (r() < 0.5) R.host.rebuild(); else { gridVerSig.value++; R.host.rebuildIfNeeded(); }
      } else if (x < 0.28) { log.push("高程笔"); mutateWorld(w => { paintHeightPath(w, g(), [spot()], pick([0.1, 0.3, -0.15]), 1 + ((r() * 4) | 0), null); }, { grid: false }); R.host.rebuild(); }
      else if (x < 0.38) { log.push("侵蚀"); mutateWorld(w => { foldIntoErosion(w); }, { grid: true }); }
      else if (x < 0.47 && meta.genVer === 2) {
        log.push("应用");
        mutateWorld(w => { paintUpliftPath(w, g(), yearSig.peek(), [spot()], r() < 0.75 ? { peakM: pick([2000, 4000]) } : { floorM: 100 }, 2, r() < 0.2, null); });
        mutateWorld(w => { applyUplift(w); }, { grid: true });
      } else if (x < 0.6) { log.push("撤销"); undoWorld(); } else if (x < 0.68) { log.push("重做"); redoWorld(); }
      else if (x < 0.76) { yearSig.value = pick([3050, 3053, 3055.5, 3060]); log.push(String(yearSig.peek())); }
      else if (x < 0.79) { const md = pick(["all", "base", "none", "base"] as const); log.push(md); mutateWorld(w => { setErodeMode(w, md); }, { grid: "ifChanged" }); }
      else if (x < 0.815) { log.push("起伏"); mutateWorld(w => { w.meta.relief = pick([0, 0.35, 0.7]); }, { grid: "ifChanged" }); }
      else if (x < 0.84) { log.push("换图"); maps[cur] = worldSig.peek()!; cur = 1 - cur; open(R, maps[cur], "ab"[cur] + seed); }
      else { log.push("平移"); const [lon0, lat0] = spot(); Object.assign(R.ctx.view, { lon0, lat0, degPerPx: g().step / pick([1, 8, 20]) }); R.host.syncTiles(); }
      R.host.rebuildIfNeeded();
      for (let k = (r() * 5) | 0; k > 0; k--) { if (r() < 0.45) mock.timers.tick(pick([10, 70, 300])); else if (R.jobs.length) pick(R.jobs).go(true); await flush(1); }
    }
    await settle(R);
    let done = false; void R.host.settled().then(() => { done = true; }); await flush(1);
    const bad: string[] = [], c = R.ctx;
    if (!done) bad.push("「算完了」没兑现");
    if (erodePhaseSig.peek() !== "idle" || erodeProgSig.peek()) bad.push(`胶囊停在 ${erodePhaseSig.peek()} ${JSON.stringify(erodeProgSig.peek())}`);
    if (ruleFieldSig.peek() !== c.ruleField) bad.push("规则场没落定");
    if (R.shown.field !== c.elevField || R.shown.rule !== c.ruleField || R.shown.layer !== c.tileLayer) bad.push("渲染器手里不是屏上那份");
    if (c.shown?.rule !== R.shown.rule || c.shown?.wsurf !== R.shown.ws) bad.push("图上数字读的不是渲染器手里那份");
    const F = rig(true, tileLanes);
    open(F, normalizeWorld(structuredClone(worldSig.peek()!)), "z" + seed, yearSig.peek());
    await settle(F);
    const dr = maxDiff(c.ruleField!.data, F.ctx.ruleField!.data), de = maxDiff(c.elevField!.data, F.ctx.elevField!.data), dt = layerDiff(c.tileLayer, F.ctx.tileLayer), dw = maxDiff(c.wsurf!, F.ctx.wsurf!);
    if (!(dr < 2e-5)) bad.push(`规则场差 ${dr}`);
    if (!(de < 2e-5)) bad.push(`画面场差 ${de}`);
    if (!(dt < 2e-5)) bad.push(`块层差 ${dt}`);
    if (dw !== 0) bad.push(`水面差 ${dw}`);
    return bad.length ? `种子 ${seed}：${bad.join("；")}（${log.join(" ")}）` : "";
  }
  for (const [name, meta, lanes, n] of [["战术图（工作档 + 精修）", TAC, 0, 30], ["分块的战略图", STRAT, 2, 6], ["自动生成的战略图（中尺度与抬升）", V2, 0, 8]] as const) it(`${name}：${n} 回`, async () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= n; seed++) { const m = await walk(meta, lanes, seed); if (m) bad.push(m); }
    assert.deepStrictEqual(bad, []);
  });
});

describe("分块的战略图：换上一份解的那一拍，块与它同一份输入", () => {
  it("手动档：山涂成平原、点侵蚀、再撤销侵蚀——涂平的地方块上没有旧山的脊谷", async () => {
    const R = rig(false, 2), P: [number, number] = [107.5, 35];
    open(R, world({ ...STRAT, erode: "base" }, { terrainOverrides: [{ lon: P[0], lat: P[1], t: "mountain", step: 2 }], baseOverrides: {} }), "u1");
    await settle(R);
    const mountain = R.ctx.tileLayer;
    mutateWorld(w => { paintTerrainPath(w, R.ctx.grid!, 3050, [P], "plain", 12, false, null, "lf"); }, { grid: true });
    R.host.rebuildIfNeeded(); await settle(R);
    const flat = R.ctx.tileLayer;
    assert.ok(layerDiff(mountain, flat) > 0.3, "前置：涂平的山从块上消失");
    mutateWorld(w => { foldIntoErosion(w); }, { grid: true });
    R.host.rebuildIfNeeded(); await settle(R);
    assert.ok(layerDiff(R.ctx.tileLayer, flat) > 1e-3, "前置：换上了涂平之后那份解的块");
    undoWorld(); R.host.rebuildIfNeeded(); await settle(R);
    const d = layerDiff(R.ctx.tileLayer, flat);
    assert.ok(d < 2e-5, `撤销侵蚀之后与撤销之前那份差 ${(d * elevUnitM(R.ctx.meta)).toFixed(0)} m`);
  });
  it("块的车道停摆之后重开同一张图：再试，块照常上屏", async (t) => {
    t.mock.method(console, "warn", () => {});
    const R = rig(false, 2), w = world(STRAT);
    open(R, w, "d1");
    for (let i = 0; i < 40 && erodePhaseSig.peek() !== "done"; i++) { await flush(1); mock.timers.tick(1000); await flush(1); for (const j of [...R.jobs]) j.go(j.lane !== "t"); }
    assert.ok(!R.ctx.tileLayer && R.ctx.ruleField!.src === "work", "前置：块一份都没有，工作档照样换上");
    open(R, w, "d1"); await settle(R);
    assert.ok(R.ctx.tileLayer && R.shown.layer === R.ctx.tileLayer, "重开之后块在屏上");
  });
});

describe("生成战术图：母图快照就是母图屏上那一份", () => {
  /** 从屏上的 (lon, lat) 生成一张 60 km 的战术图；读数＝战场范围内母图规则场与子图开图那一刻的场（米），都离战场边两成 */
  async function battle(R: Rig, lon: number, lat: number): Promise<{ mother: number[]; kid: number[]; lf: Record<string, number> }> {
    const ev = { id: "e", type: "event", 名称: "役", lon, lat, year: 3050 } as WorldNode, ask = R.host.snapSource(ev, 60);
    await settle(R);
    const snap = await ask;
    assert.ok(snap && snap !== "busy", `没有给出快照来源（${snap}）`);
    const w = createTacticalWorld(worldSig.peek()!, ev, 60, { parentMapId: "m", yearNow: 3050, today: "2026-12-24", meso: R.ctx.grid!.meso, snap });
    assert.strictEqual(w.meta.terrain, "snapshot");
    const g = gridGeom(w.meta), G = buildGridCells(w.meta, w.terrainOverrides, 0, undefined, snapField(w.terrainSnap, g)), f = buildSurface(w.meta, w.heightOverrides, G, 0).field, U = elevUnitM(w.meta), cosc = Math.cos(lat * Math.PI / 180);
    const mother: number[] = [], kid: number[] = [], lf: Record<string, number> = {}, rf = R.ctx.ruleField!;
    for (let r = g.rows / 5 | 0; r < g.rows * 0.8; r += 9) for (let c = g.cols / 5 | 0; c < g.cols * 0.8; c += 9) {
      kid.push(f[r * g.cols + c] * U);
      mother.push(elevBilinear(rf.data, rf, lon + (g.bb.lonMin + (c + 0.5) * g.step - lon) / cosc, g.bb.latMin + (r + 0.5) * g.step) * U);
      const t = terrainProps(G.cells[r][c]).lf; lf[t] = (lf[t] || 0) + 1;
    }
    return { mother, kid, lf };
  }
  const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length, spread = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length * 0.95)] - s[Math.floor(s.length * 0.05)]; };
  /** 四周 n 格都是这种地貌的一处格心 */
  const middleOf = (g: Grid, lf: string, n: number): [number, number] => {
    for (let r = n; r < g.rows - n; r++) for (let c = n; c < g.cols - n; c++) {
      let ok = true;
      for (let y = -n; y <= n && ok; y++) for (let x = -n; x <= n; x++) if (terrainProps(g.cells[r + y][c + x]).lf !== lf) { ok = false; break; }
      if (ok) return [g.bb.lonMin + (c + 0.5) * g.step, g.bb.latMin + (r + 0.5) * g.step];
    }
    throw new Error(`夹具里没有够大的一片 ${lf}`);
  };
  it("手动档点过侵蚀之后又用高程笔雕了一座、没再点：子图里它就是屏上那么高，不翻倍", async () => {
    const R = rig(false, 0);
    open(R, world({ ...V2, gridN: 120, erode: "base" }), "h1"); await settle(R);
    const [lon, lat] = middleOf(R.ctx.grid!, "plain", 2), step = R.ctx.grid!.step;
    const carve = (x: number, y: number, dh: number, size: number): void => { mutateWorld(w => { paintHeightPath(w, R.ctx.grid!, [[x, y]], dh, size, null); }, { grid: true }); R.host.rebuildIfNeeded(); };
    carve(lon + 12 * step, lat, 0.2, 2); await settle(R);
    mutateWorld(w => { foldIntoErosion(w); }, { grid: true }); R.host.rebuildIfNeeded(); await settle(R);
    const before = (await battle(R, lon, lat)).kid;
    carve(lon, lat, 0.5, 3); await settle(R);
    const { mother, kid } = await battle(R, lon, lat);
    assert.ok(Math.abs(mean(kid) - mean(mother)) < 40, `子图平均 ${mean(kid).toFixed(0)} m，母图屏上 ${mean(mother).toFixed(0)} m`);
    assert.ok(Math.abs(mean(kid) - mean(before) - 1000) < 60, `雕了 1000 m，子图高了 ${(mean(kid) - mean(before)).toFixed(0)} m`);
  });
  it("手动档把山涂成平原、没点侵蚀：屏上已经是平地，子图里也没有旧山的脊谷", async () => {
    const R = rig(false, 0);
    open(R, world({ ...V2, gridN: 120, erode: "base" }), "h2"); await settle(R);
    const [lon, lat] = middleOf(R.ctx.grid!, "mountain", 1), was = await battle(R, lon, lat);
    assert.ok(spread(was.kid) > 150, `前置：没涂之前子图上有脊谷（高差 ${spread(was.kid).toFixed(0)} m）`);
    mutateWorld(w => { paintTerrainPath(w, R.ctx.grid!, 3050, [[lon, lat]], "plain", 7, false, null, "lf"); }, { grid: true }); R.host.rebuildIfNeeded(); await settle(R);
    const { mother, kid } = await battle(R, lon, lat);
    assert.ok(spread(mother) < 40, `前置：屏上是平地（高差 ${spread(mother).toFixed(0)} m）`);
    assert.ok(spread(kid) < 40 && Math.abs(mean(kid) - mean(mother)) < 40, `子图高差 ${spread(kid).toFixed(0)} m、平均 ${mean(kid).toFixed(0)} m，母图屏上平均 ${mean(mother).toFixed(0)} m`);
  });
});

describe("应用造山：一次命令的结果一次换上", () => {
  /** 从现在起，屏上的内容（画面场、水面、块层）变过几次；每次送给渲染器的那一刻比一遍 */
  function watch(R: Rig): () => number {
    const up = R.ctx.R!, g0 = up.uploadGrid.bind(up), t0 = up.uploadTiles.bind(up);
    let n = 0, f = R.shown.field!.data, w = R.ctx.wsurf!, l = R.shown.layer, dirty = false;
    const mark = (): void => { if (!dirty) { dirty = true; n++; queueMicrotask(() => { dirty = false; }); } };   // 同一次调用里先后送地形与块层算一次
    up.uploadGrid = (g, ws, a, b) => { if (maxDiff(f, a.data) > 1e-6 || maxDiff(w, ws) > 0) mark(); f = a.data; w = ws; g0(g, ws, a, b); };
    up.uploadTiles = L => { if (layerDiff(l, L) > 1e-6) mark(); l = L; t0(L); };
    return () => n;
  }
  const readAt = (R: Rig, [lon, lat]: readonly [number, number]): number => { const f = R.shown.field!; return elevBilinear(f.data, f, lon, lat) * elevUnitM(R.ctx.meta); };
  /** 开好的 v2 图与一处四周全是陆的平地 */
  async function opened(id: string, meta: Meta, lanes = 0): Promise<{ R: Rig; at: [number, number]; far: [number, number] }> {
    const R = rig(false, lanes);
    open(R, world(meta), id); await settle(R);
    const g = R.ctx.grid!, spots: [number, number][] = [];
    for (let r = 4; r < g.rows - 4; r++) for (let c = 4; c < g.cols - 4; c++) {
      let ok = true;
      for (let y = -3; y <= 3 && ok; y++) for (let x = -3; x <= 3; x++) if (terrainProps(g.cells[r + y][c + x]).lf !== (Math.hypot(x, y) < 2 ? "plain" : terrainProps(g.cells[r + y][c + x]).lf) || terrainProps(g.cells[r + y][c + x]).lf === "water") { ok = false; break; }
      if (ok) spots.push([g.bb.lonMin + (c + 0.5) * g.step, g.bb.latMin + (r + 0.5) * g.step]);
    }
    assert.ok(spots.length > 1, "夹具里要有两处平地");
    return { R, at: spots[0], far: spots[spots.length - 1] };
  }
  const apply = (R: Rig, at: readonly [number, number], peakM: number): void => {
    mutateWorld(w => { paintUpliftPath(w, R.ctx.grid!, yearSig.peek(), [at], { peakM }, 1, false, null); });
    mutateWorld(w => { applyUplift(w); }, { grid: true });
    R.host.rebuildIfNeeded();
  };
  const land = async (R: Rig, l: Lane): Promise<void> => { for (let i = 0; i < 6 && !R.jobs.some(j => j.lane === l); i++) { mock.timers.tick(70); await flush(1); } R.jobs.find(j => j.lane === l)!.go(true); await flush(); };
  for (const [name, meta, lanes] of [["手动档", { ...V2, erode: "base" }, 0], ["自动档", V2, 0], ["手动档、分块", { ...V2, gridN: 280, erode: "base" }, 2]] as const) it(`${name}：解与侵蚀都到齐之前画面不动、胶囊亮着，到齐换一次；撤销当场换回`, async () => {
    const { R, at } = await opened("o" + name, meta, lanes), n = watch(R), h0 = readAt(R, at), g0 = R.ctx.grid;
    apply(R, at, 4000);
    mock.timers.tick(70); await flush(1);
    assert.strictEqual(erodePhaseSig.peek(), "work", "点下去胶囊就亮");
    await land(R, "m");
    assert.ok(n() === 0 && R.ctx.grid === g0, "解回来了、侵蚀还没到：画面与屏上的地类都不动");
    assert.notStrictEqual(erodePhaseSig.peek(), "idle", "胶囊还亮着");
    await settle(R);
    assert.strictEqual(n(), 1, "一次命令，画面只变一次");
    assert.ok(readAt(R, at) - h0 > 2000, `山长出来了：${h0.toFixed(0)} → ${readAt(R, at).toFixed(0)} m`);
    assert.ok(R.ctx.grid !== g0 && ruleFieldSig.peek() === R.ctx.ruleField, "地类与规则场同拍换上");
    undoWorld(); R.host.rebuildIfNeeded();
    assert.ok(n() === 2 && Math.abs(readAt(R, at) - h0) < 0.1 && ruleFieldSig.peek() === R.ctx.ruleField, "撤销：同一次重建里换回并落定");
  });
  it("等侵蚀的那一会儿落笔：笔下当场变，山不提前露出来", async () => {
    const { R, at, far } = await opened("p1", { ...V2, erode: "base" }), h0 = readAt(R, at), f0 = readAt(R, far);
    apply(R, at, 4000);
    const ev = { lon: at[0], lat: at[1] };
    assert.strictEqual(await R.host.snapSource(ev, 40), "busy", "解还没回来：不给快照来源");
    await land(R, "m");
    assert.strictEqual(await R.host.snapSource(ev, 40), "busy", "侵蚀还没到：也不给");
    mutateWorld(w => { paintHeightPath(w, R.ctx.grid!, [far], 0.1, 1, null); }, { grid: true }); R.host.rebuild();
    assert.ok(readAt(R, far) - f0 > 100, "笔下当场抬高");
    assert.ok(Math.abs(readAt(R, at) - h0) < 1, "山还没到齐，不露");
    await settle(R);
    assert.ok(readAt(R, at) - h0 > 2000 && readAt(R, far) - f0 > 100, "到齐之后两样都在");
  });
  it("解到了、侵蚀那一单算不出：换上解出来的地形叠在旧解上，照样落定", async (t) => {
    t.mock.method(console, "warn", () => {});
    const { R, at } = await opened("p2", { ...V2, erode: "base" }), n = watch(R), h0 = readAt(R, at);
    apply(R, at, 4000);
    await land(R, "m");
    for (let i = 0; i < 6 && !R.jobs.some(j => j.lane === "e"); i++) { mock.timers.tick(70); await flush(1); }
    R.jobs.find(j => j.lane === "e")!.go(false); await flush();
    assert.ok(n() === 1 && readAt(R, at) - h0 > 1000, "山露出来，只变这一次");
    assert.strictEqual(ruleFieldSig.peek(), R.ctx.ruleField, "读数落定在屏上这份");
  });
  it("打开应用过造山的图：河对着存档核过一遍，一个字节都不改写", async () => {
    const { R, at } = await opened("r1", V2);
    apply(R, at, 4000); await settle(R);
    const w = structuredClone(worldSig.peek()!), F = rig(false, 0);
    assert.ok(w.edges.length > 5, "前置：图上有生成的河");
    open(F, normalizeWorld(w), "r2");
    const edges = JSON.stringify(worldSig.peek()!.edges);
    let writes = 0; const stop = worldSig.subscribe(() => { writes++; });
    await settle(F); stop();
    assert.strictEqual(writes, 1, "订阅那一下之外没有写过");
    assert.strictEqual(JSON.stringify(worldSig.peek()!.edges), edges);
  });
});
