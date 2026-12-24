/* 寻路客户端的六条车道（worker/routeClient）：假 Worker 手动回单、手动报错，逐条看失败之后各自怎么收场、还建不建新的 */
import { registerHooks } from "node:module";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildGridCells, roadCellSet } from "../src/core/grid.ts";
import { erodeField, erodeInput, type ErodeInput } from "../src/core/erode.ts";
import type { UpliftCells } from "../src/core/gen2.ts";
import { handleRouteMsg, type RouteReply, type RouteRequest } from "../src/worker/routeProto.ts";
import type { RouteClient } from "../src/worker/routeClient.ts";
import type { Meta, Unit, World } from "../src/core/types.ts";

class FakeWorker {
  static all: FakeWorker[] = [];
  static broken = false;
  onmessage: ((e: { data: RouteReply }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  sent: (RouteRequest & { id: number })[] = [];
  dead = false;
  constructor() { if (FakeWorker.broken) throw new Error("建不出 Worker"); FakeWorker.all.push(this); }
  postMessage(m: RouteRequest & { id: number }): void { this.sent.push(m); }
  terminate(): void { this.dead = true; }
  /** 回最后一单 */
  reply(r: object): void { this.onmessage!({ data: { id: this.sent[this.sent.length - 1].id, ...r } as RouteReply }); }
}
(globalThis as unknown as { FakeWorker: unknown }).FakeWorker = FakeWorker;
/* Vite 的内联 Worker 标记在 Node 里没有对应的模块：换成上面这个类 */
registerHooks({ resolve: (spec, ctx, next) => spec.endsWith("?worker&inline")
  ? { url: "data:text/javascript,export default globalThis.FakeWorker", shortCircuit: true } : next(spec, ctx) });
const { createRouteClient } = await import("../src/worker/routeClient.ts");

const META: Meta = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 100, terrain: "plain", relief: 0.7, gridN: 60, bbox: { lonMin: 100, lonMax: 100.06, latMin: 30, latMax: 30.06 } };
const GRID = buildGridCells(META, [], 0), INP: ErodeInput = { ...erodeInput(META, undefined, GRID, 0)!, cap: 1 };
const GEOM = { bb: GRID.bb, step: GRID.step, cols: GRID.cols, rows: GRID.rows };
const V2: Meta = { terrain: "auto", genVer: 2, genSeed: 1, genStyle: "mono", gridN: 60, bbox: { lonMin: 100, lonMax: 112, latMin: 28, latMax: 37 } };
const FIELD = { t: "erode", f: { data: new Float32Array(1), cols: 1, rows: 1, step: 1, bb: GRID.bb, eroded: true } };
const live = (): FakeWorker[] => FakeWorker.all.filter(w => !w.dead);
const last = (): FakeWorker => FakeWorker.all[FakeWorker.all.length - 1];

/** 一单没收场就一直等：不设上限，改坏了收场那几句整套测试会挂着不报 */
const LIMIT = { timeout: 20_000 };
beforeEach(() => { FakeWorker.all = []; FakeWorker.broken = false; });

/** 能换新的四条车道：发一单、撤一单（分块车道没有撤单，由它自己崩一次换新）、这条车道的回执 */
const SWAP: Record<string, { ask: (c: RouteClient) => Promise<unknown>; drop: (c: RouteClient, w: FakeWorker) => void; done: object }> = {
  工作档侵蚀: { ask: c => c.erode(INP), drop: c => c.cancelErode(), done: FIELD },
  精修: { ask: c => c.erodeUltra(INP), drop: c => c.cancelUltra(), done: FIELD },
  中尺度: { ask: c => c.meso(V2, GEOM, null), drop: c => c.cancelMeso(), done: { t: "meso" } },
  分块: { ask: c => c.erodeTile(INP), drop: (_c, w) => w.onerror!(), done: FIELD }
};

describe("车道换新之后，旧 Worker 迟到的错误只算它自己的", LIMIT, () => {
  for (const [name, { ask, drop, done }] of Object.entries(SWAP)) for (const ev of ["onerror", "onmessageerror"] as const)
    it(`${name}车道（${ev}）：新车道在飞的单照常回来，再下一单还发给它`, async () => {
      const c = createRouteClient();
      const p0 = ask(c), old = FakeWorker.all.find(w => w.sent.length)!;
      drop(c, old);
      assert.strictEqual(await p0, null, "撤掉的单以 null 收场");
      assert.ok(old.dead);
      const p1 = ask(c), now = FakeWorker.all.find(w => !w.dead && w.sent.length)!;
      assert.notStrictEqual(now, old);
      old[ev]!();
      assert.ok(!now.dead, "旧 Worker 的错误杀掉了新车道");
      now.reply(done);
      assert.ok(await p1, "新车道那一单丢了");
      void ask(c);
      assert.strictEqual(now.sent.length, 2, "下一单没有发给新车道");
      c.dispose();
    });
});

describe("车道崩了或建不出来，各自怎么收场", LIMIT, () => {
  it("工作档侵蚀：开局就建；撤单后懒建新的；崩了就不再建，之后的单走主车道", async () => {
    const c = createRouteClient();
    assert.strictEqual(FakeWorker.all.length, 2, "主车道与侵蚀车道开局就建");
    const [main, ew] = FakeWorker.all;
    c.cancelErode();
    assert.ok(!ew.dead, "没有在飞的单，撤单不动车道");
    const p = c.erode(INP);
    ew.onerror!();
    assert.strictEqual(await p, null);
    const q = c.erode(INP);
    assert.strictEqual(FakeWorker.all.length, 2, "崩过的侵蚀车道不再建");
    assert.strictEqual(main.sent[0].t, "erode");
    main.reply(FIELD);
    assert.ok(await q);
  });
  it("精修：用到才建；崩了下一单建新的；建不出来就再也不试，也不走主车道", async () => {
    const c = createRouteClient();
    const p = c.erodeUltra(INP), uw = last();
    assert.strictEqual(FakeWorker.all.length, 3);
    uw.onerror!();
    assert.strictEqual(await p, null);
    FakeWorker.broken = true;
    assert.strictEqual(await c.erodeUltra(INP), null);
    FakeWorker.broken = false;
    c.cancelUltra();
    assert.strictEqual(await c.erodeUltra(INP), null, "建不出来过就不再试");
    assert.strictEqual(FakeWorker.all.length, 3);
    assert.ok(live().every(w => !w.sent.length), "精修单不许挤进别的车道");
  });
  it("分块：挑在飞单最少的车道；一条崩了只收它自己的单，下一单建新的；建不出来就再也不试", async () => {
    const c = createRouteClient(), n = c.tileLanes, ps = Array.from({ length: 2 * n }, () => c.erodeTile(INP)), lanes = FakeWorker.all.slice(2);
    assert.deepStrictEqual(lanes.map(w => w.sent.length), new Array(n).fill(2), "单没有摊匀");
    lanes[0].onerror!();
    assert.strictEqual(await ps[0], null);
    if (n > 1) { assert.ok(!lanes[1].dead); lanes[1].reply(FIELD); assert.ok(await ps[2 * n - 1]); }
    void c.erodeCarve(INP);
    assert.strictEqual(last().sent[0].t, "carve", "崩掉的那条最闲：建新的接下一单");
    c.dispose();
    FakeWorker.broken = true;
    const d = createRouteClient();
    assert.strictEqual(await d.erodeTile(INP), null);
    FakeWorker.broken = false;
    FakeWorker.all = [];
    assert.strictEqual(await d.erodeTile(INP), null, "建不出来过的那条不再试");
    assert.strictEqual(FakeWorker.all.length, 0);
  });
  it("中尺度：建不出来等复位（cancelMeso）才再试；留着哪张图的解按车道算，崩了、撤了就不算留着", async () => {
    const c = createRouteClient(), key = (await import("../src/core/gen2.ts")).mesoKey(V2, GEOM);
    FakeWorker.broken = true;
    assert.strictEqual(await c.meso(V2, GEOM, null), null);
    FakeWorker.broken = false;
    assert.strictEqual(await c.meso(V2, GEOM, null), null, "复位之前不再试");
    c.cancelMeso();
    const p = c.meso(V2, GEOM, null), mw = last();
    assert.ok(!c.mesoHolds(key), "单还没回来");
    mw.reply({ t: "meso" });
    assert.ok(await p);
    assert.ok(c.mesoHolds(key) && !c.mesoHolds("") && !c.mesoHolds("m0:别的图"));
    c.cancelMeso();
    assert.ok(!mw.dead && c.mesoHolds(key), "没有在飞的单：复位不丢车道里留着的解");
    const u = c.uplift(V2, GEOM, {} as UpliftCells, null);
    mw.onerror!();
    assert.strictEqual(await u, null);
    assert.ok(!c.mesoHolds(key), "车道崩了，解也没了");
    const v = c.uplift(V2, GEOM, {} as UpliftCells, null), mw2 = last();
    assert.ok(mw2 !== mw && !c.mesoHolds(key), "新车道手里还没有解");
    mw2.reply({ t: "uplift" });
    assert.ok(await v);
    assert.ok(c.mesoHolds(key));
  });
  it("主车道：崩了在飞的单以 null 收场，之后同步算；侵蚀车道也没了就连侵蚀单一起同步算", async () => {
    const c = createRouteClient(), [main, ew] = FakeWorker.all;
    const world = { meta: META, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [] } as unknown as World;
    c.setContext({ meta: META, grid: GRID, roads: roadCellSet([], [], 0, GRID), world, yearNow: 0 });
    const A = { lon: 100.01, lat: 30.01 }, B = { lon: 100.05, lat: 30.05 }, p = c.route(A, B, "land");
    assert.deepStrictEqual(main.sent.map(m => m.t), ["ctx", "route"]);
    assert.ok(c.usingWorker);
    main.onmessageerror!();
    assert.strictEqual(await p, null);
    assert.ok(!c.usingWorker);
    const r = await c.route(A, B, "land");
    assert.ok(r && r.path && r.path.length > 2, "同步回退没算出路");
    ew.onerror!();
    assert.deepStrictEqual((await c.erode(INP))!.data, erodeField(INP).data);
  });
  it("按折合里程算的行军与行程账：发单之前先送上下文，车道没了同步算出同一份", async () => {
    const world = { meta: META, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [] } as unknown as World;
    const A = { lon: 100.01, lat: 30.01 }, B = { lon: 100.05, lat: 30.05 }, u = { id: "u", kind: "linf", track: [{ t: 0, ...A }, { t: 1, ...B }] } as unknown as Unit;
    for (const [send, field] of [[(c: RouteClient) => c.marchRoute(A, B, "land"), "res"], [(c: RouteClient) => c.march(u), "legs"]] as const) {
      FakeWorker.all = [];
      const c = createRouteClient(), [main] = FakeWorker.all;
      c.setContext({ meta: META, grid: GRID, roads: roadCellSet([], [], 0, GRID), world, yearNow: 0 });
      const p = send(c), msg = main.sent[1];
      assert.strictEqual(main.sent[0].t, "ctx", "没先送上下文，Worker 手里没有网格");
      const st = {}; handleRouteMsg(st, main.sent[0]);
      const r = handleRouteMsg(st, msg)! as unknown as Record<string, unknown>;
      main.reply(r);
      assert.deepStrictEqual(await p, r[field]);
      assert.ok(r[field]);
      main.onerror!();
      assert.deepStrictEqual(await send(c), r[field], "同步回退");
    }
  });
  it("战场模板：另起一条用完即收的车道；崩了返 null；建不出来就同步算", async () => {
    const c = createRouteClient(), m: Meta = { ...META, terrain: "snapshot", tpl: "hills", tplSeed: 1 }, snap = { v: 3 };
    const p = c.template(m, GEOM), tw = last();
    assert.strictEqual(FakeWorker.all.length, 3);
    tw.reply({ t: "tpl", snap, edges: [] });
    assert.deepStrictEqual(await p, { snap, edges: [] });
    assert.ok(tw.dead, "用完没收");
    const q = c.template(m, GEOM);
    last().onerror!();
    assert.strictEqual(await q, null);
    assert.ok(last().dead);
    FakeWorker.broken = true;
    const want = handleRouteMsg({}, { t: "tpl", id: 1, meta: m, geom: GEOM }) as RouteReply & { t: "tpl" };
    assert.ok(want.snap);
    assert.deepStrictEqual(await c.template(m, GEOM), { snap: want.snap, edges: want.edges });
    assert.strictEqual(await c.template({ ...META, tpl: undefined }, GEOM), null, "不是模板图");
  });
});
