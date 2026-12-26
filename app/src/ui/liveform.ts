/* 检查器表单的即存：一格改完（离焦、回车；下拉与勾选即时）就提交，每次一步可撤销，没有「保存」钮。
   事件委托在表单容器上；自己管提交的一块（改类型、归属沿革、动向、生成参数）外层挂 data-own，外面这张表单不理它。 */
import { useLayoutEffect, useRef } from "preact/hooks";
import type { RefObject } from "preact";
import type { CalendarSpec } from "../core/calendar.ts";
import { ALL_KINDS } from "../core/constants.ts";
import type { Unit } from "../core/types.ts";
import { unitFireDirect } from "../core/units.ts";
import { tget } from "../core/util.ts";
import { filledKV, type UnitFormValues } from "../app/editops.ts";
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
  /** 这一格里有没有还没存的字；不归这张表单管、或它的值不落进世界＝undefined */
  draft(el: Element): boolean | undefined;
}

const badInput = (el: Field): boolean => !!el.validity?.badInput;
/** 框里的字与显示时的不同（下拉没有 defaultValue：发了 change 就是换过） */
const edited = (el: Field): boolean => badInput(el) || el.value !== (el as Text).defaultValue;

/** write 读表单写世界，返回 false＝什么都没改、不会重绘（commitEdit 的返回值）：没存下的字当场还原。
    inWorld=false＝值只记在本机：不参与世界的撤销——归了世界，撤掉的是别处的改动，这一格却不动 */
export function liveForm<O>(root: () => Root | null, write: (r: FormRead, over?: O) => boolean, inWorld = true): LiveForm<O> {
  const pending = new Set<Element>();   // 敲着还没存的框：敲回原样就不算
  const field = (id: string): Field | null => root()?.querySelector<Field>("#" + id) ?? null;
  const own = (el: Element): boolean => { const o = el.closest("[data-own]"), r = root(); return !!o && o !== r && !!r?.contains(o); };
  const sync = (): void => {
    for (const el of root()?.querySelectorAll<Text>("input, textarea") ?? [])
      if (!own(el) && !pending.has(el) && el.value !== el.defaultValue) el.value = el.defaultValue;
  };
  const commit = (over?: O, by?: Field): void => {
    const els = [...new Set([...pending as Set<Field>, ...(by ? [by] : [])])].filter(edited), hit = new Set(els.map(el => el.id));
    pending.clear();
    if (!els.length && over === undefined) return;   // 敲了又改回原样
    if (press) press.stored = true;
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
    draft: el => !inWorld || !root()?.contains(el) || own(el) ? undefined : pending.has(el),
    onInput(e) { const el = e.target as Field; if (own(el)) return; if (edited(el)) pending.add(el); else pending.delete(el); },
    onChange(e) { const el = e.target as Field; if (!own(el)) commit(undefined, el); },
    /* 空的数字框里敲坏字，浏览器不发 change：离焦时补上 */
    onFocusOut(e) { const el = e.target as Field; if (!own(el) && (pending.has(el) || badInput(el))) commit(undefined, el); }
  };
}

const forms = new Set<LiveForm<never>["draft"]>();   // 挂着的表单
/** 登记一张表单，返回注销 */
export function enroll(f: Pick<LiveForm<never>, "draft">): () => void {
  forms.add(f.draft);
  return () => { forms.delete(f.draft); };
}
/** 焦点格里有没有还没存的字；不是落进世界的表单里的格＝undefined。Ctrl+Z / Ctrl+Y 归谁由它定：true 与 undefined 归浏览器，false 归世界 */
export function fieldDraft(el: Element): boolean | undefined {
  for (const draft of forms) { const d = draft(el); if (d !== undefined) return d; }
  return undefined;
}

/* 按下鼠标＝敲着的格离焦、当场提交，表单随之重排：被按的钮挪开了，松手时浏览器不给它点击。
   松手还落在它按下时占的那块地方，就替它点一次；拖出去再松手的、重排之后已经不在的不点 */
let press: { at: HTMLElement; box: DOMRect; stored: boolean } | null = null;
export const keepClick = {
  down(e: Pick<MouseEvent, "button" | "target">): void {
    const at = e.button === 0 ? (e.target as Element | null)?.closest?.<HTMLElement>("button, summary, label, a, input") : null;
    press = at ? { at, box: at.getBoundingClientRect(), stored: false } : null;
  },
  up(e: Pick<MouseEvent, "target" | "clientX" | "clientY">): void {
    const p = press, { clientX: x, clientY: y } = e;
    press = null;
    if (!p?.stored || !p.at.isConnected || p.at.contains(e.target as Node)) return;   // 松在它身上＝浏览器自己会给
    if (x >= p.box.left && x <= p.box.right && y >= p.box.top && y <= p.box.bottom) p.at.click();
  }
};
/** 挂到窗口上（捕获阶段：先于表单自己的事件） */
export function wireForms(): void {
  addEventListener("mousedown", keepClick.down, true);
  addEventListener("mouseup", keepClick.up, true);
}

/** 组件里用：form 铺在表单容器上，commit 给按钮类的格 */
export function useLiveForm<O>(write: (r: FormRead, over?: O) => boolean, inWorld = true): {
  form: { ref: RefObject<HTMLDivElement> } & Pick<LiveForm<O>, "onInput" | "onChange" | "onFocusOut">; commit: LiveForm<O>["commit"] } {
  const ref = useRef<HTMLDivElement>(null), last = useRef(write), live = useRef<LiveForm<O> | null>(null);
  last.current = write;
  const f = live.current ??= liveForm<O>(() => ref.current, (r, over) => last.current(r, over), inWorld);
  useLayoutEffect(f.sync);
  useLayoutEffect(() => enroll(f), []);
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

/** 部队表单里兵种、移动方式与射击方式一起交：换了兵种，后两样回新兵种的缺省，它们的格里还停着旧兵种的那一档。
    射击方式显式落键——沿用旧兵种的档，火炮改成装甲就静默成了曲射；战略图、没有火力的与飞行的不交 */
export function unitKindFields(r: Pick<FormRead, "val">, tac: boolean): Pick<UnitFormValues, "kind" | "arm" | "fire"> {
  const kind = r.val("uf_kind"), k = kind === undefined ? null : tget(ALL_KINDS, kind);
  return { kind, arm: r.val("uf_arm"),
    fire: !k ? r.val("uf_fire") : tac && !k.noFire && k.arm !== "air" ? (unitFireDirect({ kind } as Unit) ? "direct" : "arc") : undefined };
}
