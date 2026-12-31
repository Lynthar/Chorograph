/* 全图行程账编排（shell/marchcheck）：核对行军与换口径之前的比对——点了才算、逐支发单、进度、某一支失败不卡死、
   图改过后核对的版本对不上、比对作废，换图清空并作废在飞的那一趟。fake routeClient 直调核心纯函数，发单的先后与落地的时机由用例掌握。 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { effect } from "@preact/signals-core";
import { wireMarchCheck } from "../src/shell/marchcheck.ts";
import { landWorld } from "../src/shell/orchestrate.ts";
import { buildGridCells } from "../src/core/grid.ts";
import { MARCH_STAMP, marchLegs, unitLegs, type Leg } from "../src/core/units.ts";
import { switchMarch } from "../src/app/settingsform.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { editVerSig, marchCheckSig, marchMoveReqSig, marchMoveSig, marchReqSig, mutateWorld, undoWorld, worldSig, yearSig } from "../src/app/state.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";
import type { Unit, World } from "../src/core/types.ts";

const until = async (ok: () => boolean): Promise<void> => { for (let t = 0; t < 300 && !ok(); t++) await new Promise(r => setTimeout(r, 5)); assert.ok(ok(), "等超时"); };
const finished = (): boolean => marchCheckSig.peek()?.run === false;

interface Seen { sent: string[]; flying: number; most: number; fail: Set<string>; hang: Set<string>; wait: Promise<void> | null }
function mkCtx(): { ctx: ShellCtx; seen: Seen } {
  const seen: Seen = { sent: [], flying: 0, most: 0, fail: new Set(), hang: new Set(), wait: null };
  /** 发单记部队 id，按新口径算的那种后面带「新」 */
  const ask = (tag: string, count: typeof unitLegs) => async (u: Unit): Promise<Leg[] | null> => {
    seen.sent.push(u.id + tag); seen.most = Math.max(seen.most, ++seen.flying);
    if (seen.hang.has(u.id)) await new Promise(() => {});
    if (seen.wait) await seen.wait;
    await new Promise(r => setTimeout(r, 1));
    seen.flying--;
    if (seen.fail.has(u.id)) throw new Error("dead");
    return count(ctx.meta, ctx.grid!, undefined, u);
  };
  const ctx = { meta: {}, grid: null, mapId: null, builtFor: null, routeClient: { legs: ask("", unitLegs), march: ask("·新", marchLegs) } } as unknown as ShellCtx;
  return { ctx, seen };
}
/** 平原小战术图：hop＝航点（时刻, 经度），同一纬度上东西走 */
const U = (id: string, ...hop: [number, number][]) => ({ id, 名称: id, kind: "army", track: hop.map(([t, lon]) => ({ t, lon, lat: 30.1 })) });
const W = (units: object[], meta: object = {}): World => normalizeWorld({
  meta: { 名称: "战", worldModel: "flat", kmPerDeg: 111.19, terrain: "plain", mapKind: "tactical", bbox: { lonMin: 100, lonMax: 100.2, latMin: 30, latMax: 30.2 }, ...meta }, units
});
const OK: [number, number][] = [[0, 100.05], [1, 100.06]], FAST: [number, number][] = [[0, 100.05], [0.01, 100.15]];

describe("核对行军编排", () => {
  let ctx: ShellCtx, seen: Seen, unwire: () => void;
  const open = (w: World): void => { landWorld(ctx, w, "m", 0); ctx.grid = buildGridCells(ctx.meta, [], 0); };
  beforeEach(() => { ({ ctx, seen } = mkCtx()); unwire = wireMarchCheck(ctx); });
  afterEach(() => unwire());

  it("不点不算；点了把有两个以上航点的逐支算一遍，一次只有一单在飞，报进度与问题", async () => {
    open(W([U("甲", ...OK), U("只有一点", [0, 100.05]), U("乙", ...FAST), U("未入场"), U("丙", ...OK, [1, 100.07])]));
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual([seen.sent, marchCheckSig.peek()], [[], null]);
    const steps: string[] = [], off = effect(() => { const c = marchCheckSig.value; if (c) steps.push(`${c.run ? "算" : "完"} ${c.done}/${c.total}`); });
    marchReqSig.value = true;
    await until(finished);
    off();
    assert.deepEqual(seen.sent, ["甲", "乙", "丙"]);
    assert.equal(seen.most, 1);
    assert.deepEqual(steps, ["算 0/3", "算 1/3", "算 2/3", "完 3/3"]);
    const c = marchCheckSig.peek()!;
    assert.deepEqual(c.issues.map(q => `${q.uid}:${q.i}:${q.faults.map(f => f.kind)}`), ["乙:1:slow", "丙:2:same"]);
    assert.deepEqual([c.legs, c.failed, c.ver], [4, [], editVerSig.peek()]);
    yearSig.value = 1;
    await new Promise(r => setTimeout(r, 30));
    assert.equal(marchCheckSig.peek(), c, "拨时间不重算");
  });

  it("某一支的单拒绝：记成没算出来，其余照算，算完还能再点", async () => {
    open(W([U("甲", ...FAST), U("坏", ...FAST), U("乙", ...FAST)]));
    seen.fail.add("坏");
    const warn0 = console.warn; console.warn = () => {};
    try { marchReqSig.value = true; await until(finished); } finally { console.warn = warn0; }
    const c = marchCheckSig.peek()!;
    assert.deepEqual([c.failed, c.issues.map(q => q.uid), c.legs], [["坏"], ["甲", "乙"], 2]);
    seen.fail.clear();
    marchReqSig.value = true;
    await until(() => finished() && marchCheckSig.peek() !== c);
    assert.deepEqual([marchCheckSig.peek()!.failed, marchCheckSig.peek()!.issues.length], [[], 3]);
  });

  it("算的时候再点不重来一遍", async () => {
    open(W([U("甲", ...OK), U("乙", ...OK)]));
    let go!: () => void;
    seen.wait = new Promise<void>(r => { go = r; });   // 头一单压着不落地，这时再点（靠时机去卡「恰好发了一单」在机器忙时会漏过去）
    marchReqSig.value = true;
    await until(() => seen.sent.length >= 1);
    marchReqSig.value = true;
    await new Promise(r => setTimeout(r, 20));
    go();
    await until(finished);
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual(seen.sent, ["甲", "乙"]);
  });

  it("取消之后马上再点：上一趟收场就开新的，不必再点一下；点过再取消的不会自己又开", async () => {
    open(W([U("甲", ...OK), U("乙", ...OK)]));
    seen.hang.add("甲");
    marchReqSig.value = true;
    await until(() => seen.sent.length === 1);
    marchReqSig.value = true;                                // 算着的时候多点了一下
    marchCheckSig.value = null;                              // 随后取消
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual([seen.sent, marchCheckSig.peek()], [["甲"], null]);
    marchReqSig.value = true;
    await until(() => seen.sent.length === 2);
    seen.hang.clear();
    marchCheckSig.value = null; marchReqSig.value = true;    // 同一拍里取消又点：上一趟还没收场
    await until(finished);
    assert.deepEqual([seen.sent, marchCheckSig.peek()!.total], [["甲", "甲", "甲", "乙"], 2]);
  });

  it("核对之后或核对途中改过图、撤销过：版本与当前不等", async () => {
    open(W([U("甲", ...OK), U("乙", ...OK)]));
    marchReqSig.value = true;
    await until(finished);
    mutateWorld(w => { w.units[0].track[1].lon = 100.07; });
    assert.notEqual(marchCheckSig.peek()!.ver, editVerSig.peek(), "改过");
    seen.sent.length = 0;
    marchReqSig.value = true;
    await until(() => seen.sent.length >= 1);   // 两支算得快时两次查之间就从 0 到 2，等不到恰好 1
    undoWorld();
    await until(finished);
    assert.equal(marchCheckSig.peek()!.total, 2, "途中改图照样算完");
    assert.notEqual(marchCheckSig.peek()!.ver, editVerSig.peek(), "从开始那一刻起算过期");
  });

  it("换图清空；上一张图还有单在飞时，新图上点一下照样开始，旧单落地不混进来", async () => {
    open(W([U("甲", ...FAST), U("乙", ...FAST)]));
    seen.hang.add("甲");                                     // 这一单永远不落地
    marchReqSig.value = true;
    await until(() => seen.sent.length === 1);
    open(W([U("新", ...OK)]));
    assert.equal(marchCheckSig.peek(), null);
    await new Promise(r => setTimeout(r, 5));
    marchReqSig.value = true;
    await until(finished);
    assert.deepEqual([seen.sent, marchCheckSig.peek()!.issues, marchCheckSig.peek()!.total], [["甲", "新"], [], 1]);
  });

  it("战略图不算；没有一支有两个以上航点时给空结果", async () => {
    open(W([U("甲", ...FAST)], { mapKind: undefined }));
    marchReqSig.value = true;
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual([seen.sent, marchCheckSig.peek(), marchReqSig.peek()], [[], null, false]);
    open(W([U("甲", [0, 100.05])]));
    marchReqSig.value = true;
    await until(finished);
    assert.deepEqual([marchCheckSig.peek()!.total, marchCheckSig.peek()!.issues], [0, []]);
    assert.ok(worldSig.peek());
  });
});

describe("盖了章的图：核对按新口径，条目带强行军", () => {
  it("只发新口径的单", async () => {
    const { ctx, seen } = mkCtx(), off = wireMarchCheck(ctx);
    try {
      landWorld(ctx, W([{ ...U("甲", [0, 100.02], [0.45, 100.18]), speed: 16 }], { marchVer: MARCH_STAMP, kmPerDeg: 120 }), "m", 0); ctx.grid = buildGridCells(ctx.meta, [], 0);
      marchReqSig.value = true;
      await until(finished);
      assert.deepEqual([seen.sent, marchCheckSig.peek()!.issues.map(q => q.faults.map(f => f.kind))], [["甲·新"], [["forced"]]]);
    } finally { off(); }
  });
});

describe("旧图换口径之前的比对", () => {
  let ctx: ShellCtx, seen: Seen, unwire: () => void;
  const open = (w: World): void => { landWorld(ctx, w, "m", 0); ctx.grid = buildGridCells(ctx.meta, [], 0); };
  const done = (): boolean => marchMoveSig.peek()?.run === false;
  /* 约 19 km 的一段（格心折线再长一点）、日行程 18 km：旧账按整日算、超速；给足 11 时，新账强行军 */
  const LONG = (id: string, days: number): object => ({ ...U(id, [0, 100.01], [days, 100.181]), speed: 18 });
  beforeEach(() => { ({ ctx, seen } = mkCtx()); unwire = wireMarchCheck(ctx); });
  afterEach(() => unwire());

  it("逐支按两种口径各算一遍，报会有几段变状态；不写世界、不动核对结果", async () => {
    open(W([LONG("甲", 0.45), U("只有一点", [0, 100.05]), LONG("乙", 5), LONG("丙", 0.01), LONG("丁", 0.45)]));
    const w = worldSig.peek(), steps: string[] = [], off = effect(() => { const c = marchMoveSig.value; if (c) steps.push(`${c.run ? "算" : "完"} ${c.done}/${c.total}`); });
    marchMoveReqSig.value = true;
    await until(done);
    off();
    assert.deepEqual(steps, ["算 0/4", "算 1/4", "算 2/4", "算 3/4", "完 4/4"]);
    assert.deepEqual([seen.sent, seen.most], [["甲", "甲·新", "乙", "乙·新", "丙", "丙·新", "丁", "丁·新"], 1]);
    assert.deepEqual([marchMoveSig.peek()!.shift, marchMoveSig.peek()!.failed], [{ toOk: 0, toForced: 2, toOver: 0 }, []]);
    assert.deepEqual([worldSig.peek() === w, marchCheckSig.peek()], [true, null]);
  });
  it("算到一半取消：不再发单、不出结果，马上能再来一遍", async () => {
    open(W([LONG("甲", 0.45), LONG("乙", 0.45)]));
    seen.hang.add("甲");                                     // 这一单永远不落地
    marchMoveReqSig.value = true;
    await until(() => seen.sent.length === 1);
    marchMoveSig.value = null;
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual([seen.sent, marchMoveSig.peek()], [["甲"], null]);
    seen.hang.clear(); seen.sent.length = 0;
    marchMoveReqSig.value = true;
    await until(done);
    assert.deepEqual([seen.sent.length, marchMoveSig.peek()!.shift.toForced], [4, 2]);
  });
  it("图一改就作废，换过口径也算；换图清空", async () => {
    open(W([LONG("甲", 0.45)]));
    const ask = async (): Promise<void> => { marchMoveReqSig.value = true; await until(done); };
    await ask();
    mutateWorld(w => { w.units[0].speed = 20; });
    assert.equal(marchMoveSig.peek(), null, "改过图：旧数不能再照着换");
    await ask();
    switchMarch();
    assert.deepEqual([marchMoveSig.peek(), worldSig.peek()!.meta.marchVer], [null, MARCH_STAMP]);
    undoWorld();
    await ask();
    open(W([LONG("乙", 0.45)]));
    assert.equal(marchMoveSig.peek(), null);
  });
  it("某一支没算出来：记下来，其余照数", async () => {
    open(W([LONG("坏", 0.45), LONG("甲", 0.45)]));
    seen.fail.add("坏");
    const warn0 = console.warn; console.warn = () => {};
    try { marchMoveReqSig.value = true; await until(done); } finally { console.warn = warn0; }
    assert.deepEqual([marchMoveSig.peek()!.failed, marchMoveSig.peek()!.shift.toForced], [["坏"], 1]);
  });
});
