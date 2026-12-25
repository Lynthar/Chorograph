/* 导入高程建的战略图上造山：面板点「应用」（raiseReqSig）→ 取此刻的地面与目标 → Worker 解山形（core/raise）→ 一次写回，画面只换一次、一步可撤销。
   算的时候图、地形或年份变了就不写：增高是照当时的地面算的，写上去别处会错位。 */
import { effect, untracked } from "@preact/signals-core";
import { applyRaise, raiseInput } from "../app/editops.ts";
import { holdToast, mutateWorld, raiseReqSig, raisingSig, showToast, worldSig, yearSig } from "../app/state.ts";
import { raiseOn } from "../core/elev.ts";
import { RAISE_VALLEY_CELLS } from "../core/raise.ts";
import { exclusive } from "./singleflight.ts";
import type { ShellCtx } from "./ctx.ts";

export function wireRaise(ctx: ShellCtx): () => void {
  const go = exclusive(async (): Promise<void> => {
    const w = worldSig.peek(), grid = ctx.grid, T = yearSig.peek();
    if (!w || !grid || !w.upliftDraft || !raiseOn(w.meta)) return;
    const was = [w.meta, w.upliftDraft, w.terrainOverrides, w.heightOverrides], inp = raiseInput(w, grid, T);
    if (!inp) { showToast("⚠ 此刻没有生效的目标：涂的目标都在别的年份，拨到那一年再点应用"); return; }
    raisingSig.value = true;
    const off = holdToast("正在算山形…");
    let r: Awaited<ReturnType<typeof ctx.routeClient.raise>> = null;
    try { r = await ctx.routeClient.raise(inp); } catch (e) { console.warn("造山没算出来：", e); }
    finally { raisingSig.value = false; off(); }
    const cur = worldSig.peek();
    if (!cur || cur.meta !== was[0]) return;   // 换了图：那边没有这份目标
    if (!r) { showToast("⚠ 山形没有算出来，地形没动，再点一次应用试试"); return; }
    if (cur.upliftDraft !== was[1] || cur.terrainOverrides !== was[2] || cur.heightOverrides !== was[3] || yearSig.peek() !== T || ctx.grid !== grid) {
      showToast("⚠ 算的时候图又改了，山没有长出来，再点一次应用"); return;
    }
    if (!r.areas.length) { showToast("⚠ 这里长不出山：涂的地方在水里、紧挨着水，或者本来就比目标高"); return; }
    const { dz, areas } = r;
    mutateWorld(q => { applyRaise(q, grid, T, inp, dz); }, { grid: true });
    const thin = areas.every(a => a.wide < RAISE_VALLEY_CELLS);
    showToast(thin ? `山长出来了　⚠ 最宽处不到 ${RAISE_VALLEY_CELLS} 格，山谷出不全` : "山长出来了", { undo: true });
  }, undefined);
  return effect(() => {
    if (!raiseReqSig.value) return;
    raiseReqSig.value = false;
    untracked(() => { void go(); });
  });
}
