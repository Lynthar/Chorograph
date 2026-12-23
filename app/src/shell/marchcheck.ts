/* 核对行军编排：「军」面板置 marchReqSig → 把有两个以上航点的部队逐支交 routeClient.legs 算账，归并成问题清单，
   进度与结果写 marchCheckSig。只读不写世界，拨时间不重算；图改过由面板比 ver 标过期。
   一支一单排着发：同一条车道上的寻路与视域单插得进来，不必等整张图算完。 */
import { effect } from "@preact/signals-core";
import { calOf } from "../core/calendar.ts";
import { marchIssues, type MarchIssue } from "../core/march.ts";
import { editVerSig, isTacSig, marchCheckSig, marchReqSig, worldSig, type MarchCheck } from "../app/state.ts";
import { singleFlight } from "./singleflight.ts";
import type { Leg } from "../core/units.ts";
import type { ShellCtx } from "./ctx.ts";

export function wireMarchCheck(ctx: ShellCtx): () => void {
  let drop = (): void => {};
  const flight = singleFlight(async () => {
    const w = worldSig.peek()!, ver = editVerSig.peek(), hpd = calOf((w.meta || {}).calendar).hpd;
    const units = (w.units || []).filter(u => (u.track || []).length > 1);
    const issues: MarchIssue[] = [], failed: string[] = [];
    let nLegs = 0;
    const put = (run: boolean, done: number): MarchCheck => marchCheckSig.value = { run, done, total: units.length, legs: nLegs, failed, issues, ver };
    /* 换图把进度清掉＝这一趟作废，不等在飞的那一单落地：等着的话，新图上点的那一下会被闸吞掉 */
    const gone = new Promise<null>(res => { drop = () => res(null); });
    for (const [i, u] of units.entries()) {
      const now = put(true, i);
      await new Promise(r => setTimeout(r));   // 建不出 Worker 时账在主线程同步算：每支之间让一拍，进度才画得出来
      if (marchCheckSig.peek() !== now) return;
      const grid = ctx.grid!;                  // 与这一单发出时寻路上下文里的是同一张
      let legs: Leg[] | null = null;
      try {
        legs = await Promise.race([ctx.routeClient.legs(u), gone]);
        if (legs) issues.push(...marchIssues(ctx.meta, grid, u, legs, hpd));
      } catch (e) { legs = null; console.warn(`核对行军：「${u.名称 || u.id}」没算出来：`, e); }
      if (marchCheckSig.peek() !== now) return;
      if (legs) nLegs += legs.length; else failed.push(u.id);
    }
    put(false, units.length);
  }, () => {});
  const offReq = effect(() => {
    if (!marchReqSig.value) return;
    marchReqSig.value = false;
    if (worldSig.peek() && ctx.grid && isTacSig.peek()) flight.fire();   // 战略图航点的时刻是年，行程账不成立
  });
  const offDrop = effect(() => { if (!marchCheckSig.value) drop(); });
  return () => { offReq(); marchCheckSig.value = null; offDrop(); };
}
