/* 标高点编排：标高点层开着时，落定的规则场（app/state.ruleFieldSig）一换引用，就把它交 Worker 算全场峰表，结果进 spotTableSig。
   峰表要对整场排序（百万格约 0.1 s），在帧里同步算＝每次落定一个长任务；演算中与在飞期间沿用上一份。
   并发形制同视域：单飞行闸 + seq 令牌，换图与撤销重做（换 meta 对象）作废在飞的单。 */
import { effect } from "@preact/signals-core";
import { layerOn } from "../render/overlay.ts";
import { worldSig, layersSig, ruleFieldSig, spotPendSig, spotTableSig } from "../app/state.ts";
import { singleFlight } from "./singleflight.ts";
import { viewFieldOf } from "./viewshed.ts";
import type { RuleField } from "../core/elev.ts";
import type { Grid } from "../core/grid.ts";
import type { Meta } from "../core/types.ts";
import type { ShellCtx } from "./ctx.ts";

export function wireSpots(ctx: ShellCtx): () => void {
  let seq = 0, lineage: Meta | undefined;
  const flight = singleFlight((meta: Meta, f: RuleField, grid: Grid, wsurf: Float32Array) => {
    const my = ++seq, end = (): void => { if (ruleFieldSig.peek() === f) spotPendSig.value = false; };   // 场又换了的，闸落地后补发的那单接着算
    ctx.routeClient.setViewField(viewFieldOf(meta, f, grid, wsurf));
    return ctx.routeClient.peaks().then(t => {
      if (seq !== my) return;
      if (t) { spotTableSig.value = { f, t }; end(); }
      else flight.fire(meta, f, grid, wsurf);   // 车道在飞时崩了：闸落地后补发一次，下一单走同步回退
    }, e => { console.warn("标高点峰表计算失败（保持上一份）：", e); if (seq === my) end(); });
  }, () => fire());
  /** 落定的那份场还欠着峰表就发单，spotPendSig 亮到那份场算完或算不出为止 */
  function fire(): void {
    const w = worldSig.peek(), f = ruleFieldSig.peek(), meta = w ? w.meta || {} : null;
    if (!meta || !f || !ctx.grid || !ctx.wsurf || !layerOn(layersSig.peek(), meta, "spots") || spotTableSig.peek()?.f === f) { spotPendSig.value = false; return; }
    spotPendSig.value = true;
    flight.fire(meta, f, ctx.grid, ctx.wsurf);
  }
  const dispose = effect(() => {
    const w = worldSig.value;
    void ruleFieldSig.value; void layersSig.value;
    if (w && w.meta !== lineage) { lineage = w.meta; seq++; flight.clearDirty(); }
    fire();
  });
  return () => { seq++; dispose(); };
}
