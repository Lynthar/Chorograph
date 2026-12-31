/* 全图行程账的两样活，点了才算，只读不写世界，拨时间不重算。核对行军（marchReqSig → marchCheckSig）：逐支算账，归并成问题清单；
   换口径之前的比对（marchMoveReqSig → marchMoveSig）：逐支按两种口径各算一遍，数会有几段变状态。
   一支一单排着发：同一条车道上的寻路与视域单插得进来，不必等整张图算完。 */
import { effect, type Signal } from "@preact/signals-core";
import { calOf } from "../core/calendar.ts";
import { marchIssues, marchShift, type MarchIssue, type MarchShift } from "../core/march.ts";
import { editVerSig, isTacSig, marchCheckSig, marchMoveReqSig, marchMoveSig, marchReqSig, worldSig, type MarchCheck, type MarchMove } from "../app/state.ts";
import { MARCH_STAMP } from "../core/units.ts";
import { askLegs } from "./orchestrate.ts";
import { singleFlight } from "./singleflight.ts";
import type { ShellCtx } from "./ctx.ts";
import type { Unit } from "../core/types.ts";

/** 一趟活：one 算一支（false＝没算出来），shot 出当前的进度与结果 */
interface Tour<S> { one(u: Unit): Promise<boolean>; shot(at: { run: boolean; done: number; total: number; failed: string[] }): S }

/** req 置真即开一趟（begin），逐支算，进度与结果写 sig。sig 被别处清掉（换图、取消）＝这一趟作废，它收场之前又点的那一下记着、收场就补；没取消时再点不算 */
function wireTour<S>(ctx: ShellCtx, req: Signal<boolean>, sig: Signal<S | null>, begin: () => Tour<S>): () => void {
  let drop = (): void => {};
  const flight = singleFlight(async () => {
    const units = (worldSig.peek()!.units || []).filter(u => (u.track || []).length > 1), tour = begin(), failed: string[] = [];
    const put = (run: boolean, done: number): S => sig.value = tour.shot({ run, done, total: units.length, failed });
    /* 作废时不等在飞的那一单落地：等着的话，换图或取消之后再点的那一下会被闸吞掉 */
    const gone = new Promise<boolean>(res => { drop = () => res(false); });
    for (const [i, u] of units.entries()) {
      const now = put(true, i);
      await new Promise(r => setTimeout(r));   // 建不出 Worker 时账在主线程同步算：每支之间让一拍，进度才画得出来
      if (sig.peek() !== now) return;
      let ok = false;
      try { ok = await Promise.race([tour.one(u), gone]); }
      catch (e) { console.warn(`行程账：「${u.名称 || u.id}」没算出来：`, e); }
      if (sig.peek() !== now) return;
      if (!ok) failed.push(u.id);
    }
    put(false, units.length);
  }, () => { if (!sig.peek()) go(); });
  const go = (): void => { if (worldSig.peek() && ctx.grid && isTacSig.peek()) flight.fire(); };   // 战略图航点的时刻是年，行程账不成立
  const offReq = effect(() => {
    if (!req.value) return;
    req.value = false;
    go();
  });
  const offDrop = effect(() => { if (!sig.value) { flight.clearDirty(); drop(); } });
  return () => { offReq(); sig.value = null; offDrop(); };
}

export function wireMarchCheck(ctx: ShellCtx): () => void {
  const offCheck = wireTour<MarchCheck>(ctx, marchReqSig, marchCheckSig, () => {
    const ver = editVerSig.peek(), hpd = calOf((worldSig.peek()!.meta || {}).calendar).hpd, issues: MarchIssue[] = [];
    let n = 0;
    return {
      async one(u) {
        const grid = ctx.grid!, legs = await askLegs(ctx, u);   // grid 与这一单发出时寻路上下文里的是同一张
        if (!legs) return false;
        issues.push(...marchIssues(ctx.meta, grid, u, legs, hpd));
        n += legs.length;
        return true;
      },
      shot: at => ({ ...at, legs: n, issues, ver })   // 图改过由面板比 ver 标过期
    };
  });
  const offMove = wireTour<MarchMove>(ctx, marchMoveReqSig, marchMoveSig, () => {
    const shift: MarchShift = { toOk: 0, toForced: 0, toOver: 0 };
    return {
      async one(u) {
        const old = await askLegs(ctx, u), next = old && await ctx.routeClient.march(u, MARCH_STAMP);
        if (!old || !next) return false;
        const s = marchShift(old, next);
        for (const k of Object.keys(shift) as (keyof MarchShift)[]) shift[k] += s[k];
        return true;
      },
      shot: at => ({ ...at, shift })
    };
  });
  const offStale = effect(() => { editVerSig.value; marchMoveSig.value = null; });   // 图一改（撤销、换过口径也算）比对就作废，不留旧数让人照着换
  return () => { offCheck(); offMove(); offStale(); };
}
