/* 检查器表单的即存：一格改完（离焦、回车；下拉与勾选即时）就提交，每次一步可撤销，没有「保存」钮。
   事件委托在表单容器上；自己管提交的一块（改类型、归属沿革、动向、生成参数）外层挂 data-own，外面这张表单不理它。 */
import { useLayoutEffect, useRef } from "preact/hooks";
import type { RefObject } from "preact";
import type { CalendarSpec } from "../core/calendar.ts";
import { filledKV } from "../app/editops.ts";
import { parseWhenInput, warnNumInput } from "../app/state.ts";

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Text = HTMLInputElement | HTMLTextAreaElement;
type Root = Pick<HTMLElement, "querySelector" | "querySelectorAll" | "contains">;

/** 提交时读表单 */
export interface FormRead {
  /** 这次改动过的格 */
  ids: readonly string[];
  /** 改动过的格里的字；没动过、没渲染＝undefined＝写入端不动那个键。别兜成空串：空串是清空 */
  val(id: string): string | undefined;
  /** 框里现在的字，不管动没动：几格合起来才有意义的用它（经度与纬度、兵力与单位） */
  raw(id: string): string;
  touched(...ids: string[]): boolean;
  /** 数字框里敲的不是数（value 此时恒是空串） */
  bad(id: string): boolean;
  /** 改动过的时刻格 → 数字串（空与解不出＝""）；没动过＝undefined */
  when(cal: CalendarSpec, tac: boolean, id: string): string | undefined;
  /** 数值格的核对回执（warnNumInput），没动过的不报 */
  warn(id: string, 名: string, tail: string, allowZero?: boolean): void;
}

export interface LiveForm<O> {
  onInput(e: Event): void;
  onChange(e: Event): void;
  onFocusOut(e: Event): void;
  /** 按钮类的格（可靠性、翻转齿面）直接提交：over 盖在读到的那几格上 */
  commit(over?: O): void;
  /** 每次重绘之后：没在敲的框对齐存着的值 */
  sync(): void;
}

const badInput = (el: Field): boolean => !!el.validity?.badInput;
/** 框里的字与显示时的不同（下拉没有 defaultValue：发了 change 就是换过） */
const edited = (el: Field): boolean => badInput(el) || el.value !== (el as Text).defaultValue;

/** write 读表单写世界，返回 false＝什么都没改、不会重绘（commitEdit 的返回值）：没存下的字当场还原 */
export function liveForm<O>(root: () => Root | null, write: (r: FormRead, over?: O) => boolean): LiveForm<O> {
  const pending = new Set<Field>();   // 敲了还没提交的框
  const field = (id: string): Field | null => root()?.querySelector<Field>("#" + id) ?? null;
  const own = (el: Element): boolean => { const o = el.closest("[data-own]"), r = root(); return !!o && o !== r && !!r?.contains(o); };
  const sync = (): void => {
    for (const el of root()?.querySelectorAll<Text>("input, textarea") ?? [])
      if (!own(el) && !pending.has(el) && el.value !== el.defaultValue) el.value = el.defaultValue;
  };
  const commit = (over?: O, by?: Field): void => {
    const els = [...new Set([...pending, ...(by ? [by] : [])])].filter(edited), hit = new Set(els.map(el => el.id));
    pending.clear();
    if (!els.length && over === undefined) return;   // 敲了又改回原样
    const val = (id: string): string | undefined => hit.has(id) ? field(id)?.value : undefined;
    const done = write({
      ids: [...hit], val,
      raw: id => field(id)?.value ?? "",
      touched: (...ids) => ids.some(id => hit.has(id)),
      bad: id => { const el = field(id); return !!el && badInput(el); },
      when(cal, tac, id) {
        const s = val(id);
        return s === undefined ? undefined : String(parseWhenInput(cal, tac, s) ?? "");
      },
      warn(id, 名, tail, allowZero) { if (hit.has(id)) warnNumInput(field(id) as HTMLInputElement | null, 名, tail, allowZero); }
    }, over);
    /* 数字框里打坏的字浏览器留着、value 却是空串：不清掉，离焦时会再报一遍 */
    for (const el of els) if (badInput(el)) el.value = "";
    if (!done) sync();
  };
  return {
    sync, commit,
    onInput(e) { const el = e.target as Field; if (!own(el)) pending.add(el); },
    onChange(e) { const el = e.target as Field; if (!own(el)) commit(undefined, el); },
    /* 空的数字框里敲坏字，浏览器不发 change：离焦时补上 */
    onFocusOut(e) { const el = e.target as Field; if (!own(el) && (pending.has(el) || badInput(el))) commit(undefined, el); }
  };
}

/** 组件里用：form 铺在表单容器上，commit 给按钮类的格 */
export function useLiveForm<O>(write: (r: FormRead, over?: O) => boolean): {
  form: { ref: RefObject<HTMLDivElement> } & Pick<LiveForm<O>, "onInput" | "onChange" | "onFocusOut">; commit: LiveForm<O>["commit"] } {
  const ref = useRef<HTMLDivElement>(null), last = useRef(write), live = useRef<LiveForm<O> | null>(null);
  last.current = write;
  const f = live.current ??= liveForm<O>(() => ref.current, (r, over) => last.current(r, over));
  useLayoutEffect(f.sync);
  return { form: { ref, onInput: f.onInput, onChange: f.onChange, onFocusOut: f.onFocusOut }, commit: f.commit };
}

/** 属性框显示什么：刚敲的那段（typed）与存着的是同一份就照样留着——没填的模板行还要接着填；否则按存着的写，一条没有＝类型模板 */
export function kvShown(字段: Record<string, unknown> | undefined, tmpl: string, typed: string | null): string {
  const has = Object.entries(字段 || {});
  if (typed != null) {
    const t = filledKV(typed);
    if (Object.keys(t).length === has.length && has.every(([k, v]) => t[k] === String(v))) return typed;
  }
  return has.length ? has.map(([k, v]) => `${k}：${v}`).join("\n") : tmpl;
}
