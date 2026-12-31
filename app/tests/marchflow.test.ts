/* 行军账房整链：真 host、真编排、真寻路客户端（建不出 Worker，走同步那条路）——新建一张战术图，从摆部队到面板上读到的字 */
import { registerHooks } from "node:module";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { batch } from "@preact/signals";
import * as S from "../src/app/state.ts";
import { switchMarch } from "../src/app/settingsform.ts";
import { blankTacticalWorld } from "../src/core/tactical.ts";
import { marchStamped, unitLegs } from "../src/core/units.ts";
import { fmtDur, marchOf, tierNeed } from "../src/core/march.ts";
import { kmPerDeg } from "../src/core/geo.ts";
import { createHost } from "../src/shell/host.ts";
import { landWorld, wireOrchestration, wireRoute } from "../src/shell/orchestrate.ts";
import { wireMarchCheck } from "../src/shell/marchcheck.ts";
import { isForced, issueCount, legText, routeText, shiftText } from "../src/ui/marchread.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";
import type { World } from "../src/core/types.ts";

const els: Record<string, object> = {};
(globalThis as { document?: unknown }).document = { getElementById: (id: string) => (els[id] ||= { dataset: {}, value: "" }) };
registerHooks({ resolve: (spec, ctx, next) => spec.endsWith("?worker&inline")
  ? { url: "data:text/javascript,export default class { constructor() { throw new Error('建不出 Worker'); } }", shortCircuit: true } : next(spec, ctx) });
const { createRouteClient } = await import("../src/worker/routeClient.ts");

const until = async (ok: () => boolean): Promise<void> => { for (let t = 0; t < 600 && !ok(); t++) await new Promise(r => setTimeout(r, 5)); assert.ok(ok(), "等超时"); };
const D0 = 100;
/** 新建一张 80 km 的平原战场；每个 [里程, 日数] 一支日行程 24 km 的步兵，自南往北走一段 */
function battlefield(legs: [number, number][], arm = "land"): World {
  const w = blankTacticalWorld({ 名称: "战场", lon: 114, lat: 38, diaKm: 80, battleYear: 5, terrain: "plain" }, "2026-01-01"), k = kmPerDeg(w.meta), lat = w.meta.bbox!.latMin + 3 / k;
  w.units = legs.map(([km, days], i) => ({ id: `u${i}`, 名称: `第 ${i + 1} 队`, kind: "army", arm, speed: 24, track: [{ t: D0, lon: 113.8 + i / 50, lat }, { t: D0 + days, lon: 113.8 + i / 50, lat: lat + km / k }] })) as unknown as World["units"];
  return w;
}

describe("行军账房整链", () => {
  const off: (() => void)[] = [];
  let ctx: ShellCtx;
  const open = (w: World): void => { landWorld(ctx, w, "m", D0); };
  const ledger = async (id: string) => { S.selSig.value = { kind: "unit", id }; await until(() => !!S.unitLegsSig.peek().get(id)); return S.unitLegsSig.peek().get(id)!; };
  const check = async () => { S.marchReqSig.value = true; await until(() => S.marchCheckSig.peek()?.run === false); return S.marchCheckSig.peek()!; };
  before(() => {
    ctx = { canvas: {}, ov: {}, routeClient: createRouteClient(), DPR: 1, meta: {}, view: { lon0: 114, lat0: 38, degPerPx: 0.01 }, grid: null, elevField: null, R: { uploadGrid: () => {} },
      builtFor: null, repaint: null, lib: null, mapId: null, source: "browser", folderDir: null, fcache: {}, bootNote: "", savedAt: null, saveErr: null, libOpen: false } as unknown as ShellCtx;
    off.push(wireOrchestration(ctx, createHost(ctx)), wireRoute(ctx), wireMarchCheck(ctx));
  });
  after(() => { for (const f of off) f(); S.selSig.value = null; });

  it("新图：日行程 24 km 的陆行部队，一天走 24.0 km 正常、24.1 km 强行军并写明要走几小时、73 km 超速", async () => {
    open(battlefield([[24, 1], [24.1, 1], [73, 1]]));
    const say: string[] = [], forced: boolean[] = [];
    for (const id of ["u0", "u1", "u2"]) { const [L] = await ledger(id); say.push(legText(L, "land", 24)); forced.push(isForced(L)); }
    assert.deepEqual(say, ["24 km/1日·需8时", "强行军：24 km，每天要走 8.03时才到，平日走满 8时就歇", "⚠ 超速：73 km，不歇也要 1.01日，只有 1日"]);
    assert.deepEqual(forced, [false, true, false]);
    const c = await check();
    assert.deepEqual([issueCount(c.issues), c.legs], ["1 段行程有问题，1 段要强行军", 3]);
    assert.deepEqual(c.issues.map(q => q.faults.map(f => f.text)), [[say[1]], [say[2].slice(2)]]);
  });
  it("量距面板与动向报同一个数", async () => {
    open(battlefield([[24.1, 1]]));
    const [a, b] = S.worldSig.peek()!.units[0].track, mode0 = S.modeSig.peek();
    try {
      batch(() => { S.modeSig.value = "route"; S.routePtsSig.value = [{ lon: a.lon, lat: a.lat }, { lon: b.lon, lat: b.lat }]; });
      await until(() => !!S.routeResSig.peek());
      const r = S.routeResSig.peek()!, [L] = await ledger("u0");
      assert.equal(routeText(r), "24 km · 直线");
      assert.deepEqual([marchOf(r)!.eff, tierNeed(r, 24)], [(L as unknown as { eff: number }).eff, L.need]);
      assert.equal(fmtDur(tierNeed(r, 24), 24), "1日");
    } finally { batch(() => { S.setMode(mode0); S.routePtsSig.value = []; }); }
  });
  it("没盖章的旧图照旧账，换口径之前报会有几段变色，换过去就是报的那样", async () => {
    const w = battlefield([[24, 1], [24.1, 0.9], [60, 1.2]]);
    delete w.meta.marchVer;
    open(w);
    const [L] = await ledger("u1");
    assert.deepEqual(L, unitLegs(ctx.meta, ctx.grid!, undefined, w.units[1])[0]);
    assert.equal(legText(L, "land", 24), "24km/21.6时·需1日 ⚠");
    const old = await check(), slow = (c: typeof old): string[] => c.issues.filter(q => q.faults.some(f => f.kind === "slow")).map(q => q.uid);
    assert.deepEqual(slow(old), ["u0", "u1", "u2"]);
    S.marchMoveReqSig.value = true;
    await until(() => S.marchMoveSig.peek()?.run === false);
    assert.equal(shiftText(S.marchMoveSig.peek()!.shift), "会有 1 段不再超速、2 段变成强行军");
    switchMarch();
    assert.ok(marchStamped(S.worldSig.peek()!.meta));
    await until(() => isForced(S.unitLegsSig.peek().get("u1")![0]));
    const now = await check();
    assert.deepEqual([slow(now), issueCount(now.issues)], [[], "2 段要强行军"]);
  });
});
