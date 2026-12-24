/* 检查器表单共用的几块：「起 / 止」两格、派系下拉的选项、表单末尾的动作行 */
import type { ComponentChildren } from "preact";
import { calOf, eraPh, eraTy, fmtWhenForm, UNTIL_PH } from "../core/calendar.ts";
import { NEW_FACTION } from "../app/editops.ts";
import { inspEditSig, isTacSig, modeSig, worldSig } from "../app/state.ts";
import type { Timed } from "../core/types.ts";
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

/** 派系下拉的选项，末尾带「＋ 新增派系…」：提交处过一遍 state.pickFaction 才是派系 id */
export function FactionOptions({ cur }: { cur: string | null | undefined }) {
  return (
    <>
      {(worldSig.value?.factions || []).map(f => <option key={f.id} value={f.id} selected={cur === f.id}>{f.名称 || f.id}</option>)}
      <option value={NEW_FACTION}>＋ 新增派系…</option>
    </>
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
