/* 连线编辑表单（UI 1:1 还原 v0.14 edgeEditForm/ee_save）：名称/存在时段/属性/说明一次提交；
   删除带确认。类型在创建时定死（与旧版一致，改类型=删了重连）。字段带持久小标签（.frow>label）。 */
import { useRef } from "preact/hooks";
import { EDGE_STYLE, RIVER_TMPL, WALL_TMPL } from "../core/constants.ts";
import { calOf, eraPh, eraTy, fmtWhenForm, untilPh } from "../core/calendar.ts";
import { SPAN_NOTE } from "../core/time.ts";
import { deleteEdgeIdx, editObject, inspEditSig, isTacSig, modeSig, mutateWorld, parseWhenInput, showToast, warnNumInput, worldSig } from "../app/state.ts";
import { MEANDER_LEVELS, meanderLevelOf, saveEdgeForm } from "../app/editops.ts";
import { CertaintyChips, readCertainty } from "./CertaintyChips.tsx";
import type { Edge } from "../core/types.ts";
import { tget } from "../core/util.ts";

export function EdgeForm({ e, idx }: { e: Edge; idx: number }) {
  const box = useRef<HTMLDivElement>(null);
  const tac = isTacSig.value;
  const cal = calOf((worldSig.value?.meta || {}).calendar);
  const st = tget(EDGE_STYLE, e.type) || { 名: e.type };
  const mzRow = e.type === "river" && Array.isArray(e.pts), mzCur = mzRow ? meanderLevelOf(e) : "";
  const kvText = (e.字段 && Object.keys(e.字段).length)
    ? Object.entries(e.字段).map(([k, v]) => `${k}：${v}`).join("\n")
    : (e.type === "river" ? RIVER_TMPL : e.type === "wall" ? WALL_TMPL : "");
  const val = (id: string) => (box.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>("#" + id))?.value ?? "";
  /* 时间输入经历法解析折成数字串（applyEdgeForm parseFloat 空删语义；custom 战略=原样） */
  const timeVal = (id: string) => { const v = parseWhenInput(cal, tac, val(id)); return v == null ? "" : String(v); };

  const save = () => {
    warnNumInput(box.current?.querySelector<HTMLInputElement>("#ee_width"), "水面宽", "已清空，按示意细线画");
    mutateWorld(w => {
      const target = w.edges[idx];
      if (target) editObject(w, "edge", target, () => saveEdgeForm(w, idx, { 名称: val("ee_name"), note: val("ee_note"), kv: val("ee_kv"), since: timeVal("ee_since"), until: timeVal("ee_until"),
        widthM: e.type === "river" ? val("ee_width") : undefined,
        meander: mzRow ? val("ee_mz") : undefined,
        reverse: e.type === "wall"
          ? box.current?.querySelector("#ee_rev")?.getAttribute("aria-pressed") === "true"
          : undefined,
        faction: e.type === "rail" ? val("ee_fac") : undefined,
        certainty: readCertainty(box.current, "ee_cert") }));
    });
    inspEditSig.value = false;
    showToast("已保存修改", { undo: true });
  };
  const del = () => deleteEdgeIdx(idx);

  return (
    <div ref={box} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
      <div class="frow"><label for="ee_name">名称</label>
        <input class="fld" id="ee_name" defaultValue={e.名称 || ""} placeholder="如 梓泽江" /></div>
      <div class="frow"><label>存在 · 起 / 止（{SPAN_NOTE}）</label>
        <div class="fx2">
          <input class="fld" id="ee_since" aria-label="存在 · 起" type={eraTy(cal, tac)} placeholder={`起(${eraPh(cal, tac)})`} defaultValue={e.since != null ? fmtWhenForm(cal, tac, e.since) : ""} />
          <input class="fld" id="ee_until" aria-label="存在 · 止" type={eraTy(cal, tac)} placeholder={untilPh(cal, tac)} defaultValue={e.until != null ? fmtWhenForm(cal, tac, e.until) : ""} />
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
          {(worldSig.value?.factions || []).map(f => <option key={f.id} value={f.id} selected={e.faction === f.id}>{f.名称 || f.id}</option>)}
        </select></div>}
      {e.type === "wall" && <div class="frow"><label id="ee_rev_lab">齿面（缺省在画线方向左侧；岸线惯例＝齿朝水）</label>
        <div class="chips" role="group" aria-labelledby="ee_rev_lab"><button type="button" class="ch tr" id="ee_rev" aria-pressed={e.reverse ? "true" : "false"}
          onClick={ev => { const b = ev.currentTarget as HTMLButtonElement; b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true"); }}>翻转齿面</button></div></div>}
      <CertaintyChips id="ee_cert" value={typeof e.certainty === "string" ? e.certainty : ""} />
      <div class="frow"><label for="ee_kv">属性（每行「键：值」，值留空的行不保存）</label>
        <textarea class="fld" id="ee_kv" rows={7} placeholder={e.type === "river" ? "河流建议：宽度/深度/流量/水质/丰水期/枯水期" : e.type === "wall" ? "工事建议：形制/高度/守方/存废" : "键：值"} defaultValue={kvText} /></div>
      <div class="frow"><label for="ee_note">说明</label>
        <textarea class="fld" id="ee_note" rows={2} placeholder="说明" defaultValue={typeof e.note === "string" ? e.note : ""} /></div>
      <div class="in-actions">
        <button class="bt zhu tr" onClick={save}>保存修改</button>
        {modeSig.value !== "edit" && <button class="bt ghost tr" onClick={() => { inspEditSig.value = false; }}>返回卡片</button>}
        <button class="bt danger-ghost tr" onClick={del}>删除此连线</button>
      </div>
    </div>
  );
}
