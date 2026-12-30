/* 检查器表单共用的几块：「起 / 止」两格、派系下拉的选项、表单末尾的动作行 */
import type { ComponentChildren } from "preact";
import { calOf, eraPh, eraTy, fmtWhenForm, UNTIL_PH } from "../core/calendar.ts";
import { SPAN_NOTE } from "../core/time.ts";
import { addOwner, NEW_FACTION, removeOwner, updateOwner } from "../app/editops.ts";
import { commitEdit, inspEditSig, isTacSig, modeSig, pickFaction, worldSig, yearSig } from "../app/state.ts";
import type { Owner, Timed, World } from "../core/types.ts";
import { useLiveForm } from "./liveform.ts";

/** setNow＝把起填成时间轴现在的时刻：给了就在起的旁边出「此刻」钮 */
interface SpanProps { id: string; name: string; span: Timed; setNow?(): void }

/** 「起 / 止」两格（id＝前缀 + since / until）：放在 useLiveForm 的表单里，由表单提交 */
export function SpanInputs({ id, name, span, setNow }: SpanProps) {
  const tac = isTacSig.value, cal = calOf(worldSig.value?.meta?.calendar);
  /* 战略图上 9999 年起是「至今」的旧写法 */
  const show = (v: number | null | undefined): string => v == null || (!tac && v >= 9999) ? "" : fmtWhenForm(cal, tac, v);
  return (
    <>
      <input class="fld" id={id + "since"} aria-label={name + " · 起"} type={eraTy(cal, tac)} placeholder={`起（${eraPh(cal, tac)}）`} defaultValue={show(span.since)} />
      {setNow && <button type="button" class="ghostbt tr" style={{ alignSelf: "center", flex: "none" }} title="起填成时间轴现在的时刻" onClick={setNow}>此刻</button>}
      <input class="fld" id={id + "until"} aria-label={name + " · 止"} type={eraTy(cal, tac)} placeholder={UNTIL_PH} defaultValue={show(span.until)} />
    </>
  );
}

/** 单独成一块、自己提交的「起 / 止」：onSet 收 putSpan 那种数字串，返回改没改。inWorld=false＝值不落进世界（见 liveForm） */
export function SpanOwn({ onSet, inWorld, ...p }: SpanProps & { onSet(v: { since?: string; until?: string }): boolean; inWorld?: boolean }) {
  const { form } = useLiveForm(r => {
    const tac = isTacSig.peek(), cal = calOf(worldSig.peek()?.meta?.calendar);
    return onSet({ since: r.when(cal, tac, p.id + "since"), until: r.when(cal, tac, p.id + "until") });
  }, inWorld);
  return <div {...form} class="span2" data-own=""><SpanInputs {...p} /></div>;
}

/** 派系下拉的选项（except＝不列哪一个），末尾带「＋ 新增派系…」：提交处过一遍 state.pickFaction 才是派系 id */
export function FactionOptions({ cur, except }: { cur: string | null | undefined; except?: string }) {
  return (
    <>
      {(worldSig.value?.factions || []).filter(f => f.id !== except).map(f => <option key={f.id} value={f.id} selected={cur === f.id}>{f.名称 || f.id}</option>)}
      <option value={NEW_FACTION}>＋ 新增派系…</option>
    </>
  );
}

/** 分时段归谁的编辑器，段序保持用户编排：地点写归属，派系写宗主。find＝在世界里找到这个对象 */
export function OwnersEditor({ kind, o: owned, find }: { kind: "node" | "faction"; o: { id: string; owners?: Owner[] }; find(w: World): { id: string; owners?: Owner[] } | undefined }) {
  const [名, 注, 无, 加] = kind === "node" ? ["归属沿革", "分时段归属，覆盖上方固定归属", "中立/自由", "加一段归属"] : ["宗主", "这段时间归谁管，疆域填它的颜色", "独立", "加一段宗主"];
  const mut = (fn: (x: { owners?: Owner[] }, w: World) => void): boolean => commitEdit(kind, find, fn);
  return (
    <div data-own="" style={{ display: "contents" }}>
      <div class="sub" style={{ marginTop: "4px" }}>{名}（{注}；{SPAN_NOTE}）</div>
      {(owned.owners || []).map((o, i) => (
        <div key={owned.id + ":o" + i}>
          <select class="fld" value={o.faction || ""} aria-label={`${名} ${i + 1} · 派系`} onChange={e => { const v = (e.currentTarget as HTMLSelectElement).value; mut((x, w) => updateOwner(x, i, { faction: pickFaction(w, v) })); }}>
            <option value="">{无}</option>
            <FactionOptions cur={o.faction} except={kind === "faction" ? owned.id : undefined} />
          </select>
          <div class="seg">
            <SpanOwn id={`ef_ow${i}_`} name={`${名} ${i + 1}`} span={o} onSet={v => mut(x => updateOwner(x, i, v))} />
            <button type="button" class="link" style={{ color: "var(--q-zhu)", alignSelf: "center" }} title="删除此段" aria-label={`删除${名} ${i + 1}`} onClick={() => mut(x => removeOwner(x, i))}>✕</button>
          </div>
        </div>
      ))}
      <div class="seg"><button type="button" class="tbtn" onClick={() => mut(x => addOwner(x, yearSig.peek()))}>＋ {加}</button></div>
    </div>
  );
}

const folded = new Set<string>();   // 折起来的分节：换选对象、重开表单都照旧（只记到这次会话）
/** 可折叠的分节 */
export function Fold({ name, cnt, children }: { name: string; cnt?: string; children?: ComponentChildren }) {
  return (
    <details class="fgroup" open={!folded.has(name)} onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) folded.delete(name); else folded.add(name); }}>
      <summary>{name}{cnt && <span class="cnt">{cnt}</span>}</summary>
      <div class="fin">{children}</div>
    </details>
  );
}

/** 表单末尾：返回卡片（编辑模式下恒开表单，没有这个钮）、别的命令、删除 */
export function FormActions({ del, what, children }: { del(): void; what: string; children?: ComponentChildren }) {
  return (
    <>
      <div class="sub">改完一格（离开这一格或按回车）就存下，每次一步，可以撤销。</div>
      <div class="in-actions">
        {modeSig.value !== "edit" && <button class="bt ghost tr" onClick={() => { inspEditSig.value = false; }}>返回卡片</button>}
        {children}
        <button class="bt danger-ghost tr" onClick={del}>删除此{what}</button>
      </div>
    </>
  );
}
