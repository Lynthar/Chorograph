/* 作战线的事实（只读时悬浮框照它列；可写时是一格格表单，见 OpBox）。线的种类写在框的标题上，这里不重复。 */
import { calOf } from "../core/calendar.ts";
import { fmtPeriod } from "../core/time.ts";
import type { Op, World, WorldNode } from "../core/types.ts";

/** 有的才列。ev＝挂着它的事件点，null＝战术图上独立的线：没填起止时前者只在事件那时显示，后者一直显示 */
export function opFacts(w: World, op: Op, ev: WorldNode | null | undefined): [string, string][] {
  const tac = w.meta.mapKind === "tactical", f = w.factions.find(x => x.id === op.side);
  const span = op.since != null || op.until != null ? fmtPeriod(calOf(w.meta.calendar), tac, op) : ev ? `事件${tac ? "当日" : "当年"}` : "一直";
  const rows: [string, string | null | undefined | false][] = [["派系", f ? f.名称 || f.id : op.side], ["部队", op.troop], ["标注", op.label], ["线型", op.dash && "虚线"],
    ["存在", span], ["事件", ev && (ev.名称 || ev.id)]];
  return rows.filter((r): r is [string, string] => !!r[1]);
}
