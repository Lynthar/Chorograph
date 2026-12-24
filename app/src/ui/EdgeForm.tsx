/* 连线编辑表单（UI 1:1 还原 v0.14 edgeEditForm）：改完一格即存（ui/liveform）。
   类型在创建时定死（与旧版一致，改类型=删了重连）。字段带持久小标签（.frow>label）。 */
import { useRef } from "preact/hooks";
import { RIVER_TMPL, WALL_TMPL } from "../core/constants.ts";
import { calOf } from "../core/calendar.ts";
import { SPAN_NOTE } from "../core/time.ts";
import { commitEdit, deleteEdgeIdx, isTacSig, pickFaction, worldSig } from "../app/state.ts";
import { MEANDER_LEVELS, meanderLevelOf, saveEdgeForm, type EdgeFormValues } from "../app/editops.ts";
import { CertaintyChips } from "./CertaintyChips.tsx";
import { FactionOptions, FormActions, SpanInputs } from "./FormParts.tsx";
import { kvShown, useLiveForm } from "./liveform.ts";
import type { Edge } from "../core/types.ts";

export function EdgeForm({ e, idx }: { e: Edge; idx: number }) {
  const tac = isTacSig.value;
  const cal = calOf((worldSig.value?.meta || {}).calendar);
  const mzRow = e.type === "river" && Array.isArray(e.pts), mzCur = mzRow ? meanderLevelOf(e) : "";
  const kvTyped = useRef<string | null>(null);
  const { form, commit } = useLiveForm<Partial<EdgeFormValues>>((r, over) => {
    r.warn("ee_width", "水面宽", "已清空，按示意细线画");
    const kv = r.val("ee_kv"), fac = r.val("ee_fac");
    if (kv !== undefined) kvTyped.current = kv;
    return commitEdit("edge", w => w.edges[idx], (_, w) => { saveEdgeForm(w, idx, {
      名称: r.val("ee_name"), note: r.val("ee_note"), kv, since: r.when(cal, tac, "ee_since"), until: r.when(cal, tac, "ee_until"), widthM: r.val("ee_width"),
      /* 生成的河画出来是直的、档位报「无」，一存就归用户：把「无」一起存下，画面不因为改了个名字就弯起来 */
      meander: r.val("ee_mz") ?? (mzRow && e.gen ? "0" : undefined), faction: fac === undefined ? undefined : pickFaction(w, fac), ...over }); });
  });

  return (
    <div {...form} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
      <div class="frow"><label for="ee_name">名称</label>
        <input class="fld" id="ee_name" defaultValue={e.名称 || ""} placeholder="如 梓泽江" /></div>
      <div class="frow"><label>存在 · 起 / 止（{SPAN_NOTE}）</label>
        <div class="fx2">
          <SpanInputs id="ee_" name="存在" span={e} />
        </div></div>
      {e.type === "river" && <div class="frow"><label for="ee_width">水面宽 米（留空＝示意细线；放大后按真实尺度显宽）</label>
        <input class="fld" id="ee_width" type="number" min={0} step={10}
          placeholder="如 200" defaultValue={e.widthM != null ? String(e.widthM) : ""} /></div>}
      {mzRow && <div class="frow"><label for="ee_mz">曲流（弯的波长随水面宽；没填水面宽不弯）</label>
        <select class="fld" id="ee_mz">
          {mzCur === "auto" && <option value="auto" selected>随地形（生成时逐点定）</option>}
          {MEANDER_LEVELS.map(o => <option value={o.v} selected={mzCur === o.v}>{o.名}</option>)}
          {mzCur !== "auto" && !MEANDER_LEVELS.some(o => o.v === mzCur) && <option value={mzCur} selected>（自定义 {mzCur}）</option>}
        </select></div>}
      {e.type === "rail" && <div class="frow"><label for="ee_fac">归属（轨道的深色换成派系色）</label>
        <select class="fld" id="ee_fac">
          <option value="" selected={!e.faction}>（无，画成黑白）</option>
          <FactionOptions cur={e.faction} />
        </select></div>}
      {e.type === "wall" && <div class="frow"><label id="ee_rev_lab">齿面（缺省在画线方向左侧；岸线惯例＝齿朝水）</label>
        <div class="chips" role="group" aria-labelledby="ee_rev_lab"><button type="button" class="ch tr" id="ee_rev" aria-pressed={e.reverse ? "true" : "false"}
          onClick={() => commit({ reverse: !e.reverse })}>翻转齿面</button></div></div>}
      <CertaintyChips id="ee_cert" value={typeof e.certainty === "string" ? e.certainty : ""} onSet={certainty => commit({ certainty })} />
      <div class="frow"><label for="ee_kv">属性（每行「键：值」，值留空的行不保存）</label>
        <textarea class="fld" id="ee_kv" rows={7} placeholder={e.type === "river" ? "河流建议：宽度/深度/流量/水质/丰水期/枯水期" : e.type === "wall" ? "工事建议：形制/高度/守方/存废" : "键：值"} defaultValue={kvShown(e.字段, e.type === "river" ? RIVER_TMPL : e.type === "wall" ? WALL_TMPL : "", kvTyped.current)} /></div>
      <div class="frow"><label for="ee_note">说明</label>
        <textarea class="fld" id="ee_note" rows={2} placeholder="说明" defaultValue={typeof e.note === "string" ? e.note : ""} /></div>
      <FormActions del={() => deleteEdgeIdx(idx)} what="连线" />
    </div>
  );
}
