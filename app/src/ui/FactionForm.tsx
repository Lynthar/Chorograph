/* 派系编辑表单（UI 1:1 还原 v0.14 factionEditForm）：名称/颜色/阵营/存续/说明/双链，改完一格即存（ui/liveform）；
   删除走 state 的 deleteFactionAt 门面（与检查器卡片同一条路径，含 confirm 与涂域目标清理）。
   字段带持久小标签（.frow>label）。 */
import { applyFactionForm, type FactionFormValues } from "../app/editops.ts";
import { calOf } from "../core/calendar.ts";
import { SPAN_NOTE } from "../core/time.ts";
import { commitEdit, deleteFactionAt, isTacSig, worldSig } from "../app/state.ts";
import type { Faction } from "../core/types.ts";
import { FormActions, OwnersEditor, SpanInputs } from "./FormParts.tsx";
import { useLiveForm } from "./liveform.ts";

export function FactionForm({ f }: { f: Faction }) {
  const tac = isTacSig.value;
  const cal = calOf((worldSig.value?.meta || {}).calendar);
  const { form, commit } = useLiveForm<Partial<FactionFormValues>>((r, over) => commitEdit("faction", w => w.factions.find(x => x.id === f.id), t => applyFactionForm(t, {
    名称: r.val("ff_name"), color: r.val("ff_color"), 阵营: r.val("ff_camp"),
    since: r.when(cal, tac, "ff_since"), until: r.when(cal, tac, "ff_until"), note: r.val("ff_note"), link: r.val("ff_link"), ...over })));
  return (
    <div {...form} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
      <div class="frow"><label for="ff_name">名称</label>
        <input class="fld" id="ff_name" defaultValue={f.名称 || ""} placeholder="派系名称" />
        <label data-own=""><input type="checkbox" id="ff_named" checked={f.noName !== true}
          onChange={e => commit({ noName: !e.currentTarget.checked })} /> 名字写在图上</label></div>
      <div class="frow"><label>颜色 · 阵营</label>
        <div class="fx2" style={{ alignItems: "center" }}>
          <input type="color" id="ff_color" aria-label="颜色" defaultValue={f.color || "#888888"}
            style={{ width: "52px", height: "26px", flex: "none", padding: "0", border: "1px solid var(--q-ln)", borderRadius: "4px", background: "var(--q-pn)" }} />
          <input class="fld" id="ff_camp" aria-label="阵营" defaultValue={f.阵营 || ""} placeholder="如 守序中立" />
        </div></div>
      <div class="frow"><label>存续 · 起 / 止（{SPAN_NOTE}）</label>
        <div class="fx2">
          <SpanInputs id="ff_" name="存续" span={f} />
        </div></div>
      <div class="frow"><OwnersEditor kind="faction" o={f} find={w => w.factions.find(x => x.id === f.id)} /></div>
      <div class="frow"><label for="ff_note">说明</label>
        <textarea class="fld" id="ff_note" rows={3} placeholder="说明" defaultValue={typeof f.note === "string" ? f.note : ""} /></div>
      <div class="frow"><label for="ff_link">Obsidian 双链（不含 [[]]）</label>
        <input class="fld" id="ff_link" defaultValue={f.link || ""} placeholder="目标笔记名" /></div>
      <FormActions del={() => deleteFactionAt(f.id)} what="派系" />
    </div>
  );
}
