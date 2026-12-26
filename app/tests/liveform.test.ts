/* 检查器表单的即存（ui/liveform）：事件委托、提交时机、只报改动过的格、没在敲的框跟着存的值走。DOM 用够用的假件。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/app/state.ts";
import { calOf } from "../src/core/calendar.ts";
import { enroll, fieldDraft, keepClick, kvShown, liveForm, unitKindFields, type FormRead } from "../src/ui/liveform.ts";
import { applyUnitForm } from "../src/app/editops.ts";
import type { Unit } from "../src/core/types.ts";

interface Fake { id: string; tag: string; value: string; defaultValue: string; validity: { badInput: boolean }; own: boolean; closest(s: string): unknown }
const PART = {};   // 自己管提交的那一块
const box = (id: string, v = "", o: Partial<Fake> = {}): Fake => ({ id, tag: "input", value: v, defaultValue: v, validity: { badInput: false }, own: false,
  closest(s) { return s === "[data-own]" && this.own ? PART : null; }, ...o });
/** 一张假表单：stored＝存着的值，写入端把读到的收进去，「重绘」＝按存着的值换 defaultValue 再 sync */
function rig(fields: Fake[], opt: { keep?: boolean; inWorld?: boolean } = {}) {
  const log: Record<string, string | undefined>[] = [], hits: string[][] = [];
  const root = { querySelector: (s: string) => fields.find(f => "#" + f.id === s) || null, querySelectorAll: () => fields.filter(f => f.tag !== "select"), contains: (x: unknown) => x === PART || fields.includes(x as Fake) };
  let extra: ((r: FormRead) => void) | null = null;
  const live = liveForm<object>(() => root as never, (r, over) => {
    log.push({ ...Object.fromEntries(r.ids.map(id => [id, r.val(id)])), ...over }); hits.push(fields.filter(f => r.touched(f.id)).map(f => f.id));
    extra?.(r);
    return !opt.keep;
  }, opt.inWorld);
  const ev = (f: Fake) => ({ target: f }) as never;
  return { log, hits, live, on: (fn: (r: FormRead) => void) => { extra = fn; },
    type(f: Fake, v: string, bad = false) { f.value = bad ? "" : v; f.validity.badInput = bad; live.onInput(ev(f)); },
    change: (f: Fake) => live.onChange(ev(f)), out: (f: Fake) => live.onFocusOut(ev(f)),
    render(stored: Record<string, string>) { for (const f of fields) if (f.id in stored) f.defaultValue = stored[f.id]; live.sync(); } };
}

describe("检查器表单的即存", () => {
  it("一格改完提交一次、只交这一格；随后的离焦不再提交；没动过的与没渲染的都读出 undefined", () => {
    const a = box("a", "旧"), b = box("b", "乙"), t = rig([a, b]);
    t.type(a, "新");
    assert.equal(t.log.length, 0, "敲着不提交");
    t.change(a); t.out(a);
    assert.deepEqual(t.log, [{ a: "新" }]); assert.deepEqual(t.hits, [["a"]]);
    t.on(r => { assert.deepEqual([r.val("没渲染"), r.val("b"), r.val("a")], [undefined, undefined, "更新"]); assert.deepEqual([r.raw("b"), r.raw("没渲染")], ["乙", ""]); });
    t.type(a, "更新"); t.change(a);
    assert.equal(t.log.length, 2);
  });
  it("空格子里敲坏字浏览器不发 change：离焦时补一次；没敲过、敲了又改回原样＝不提交", () => {
    const a = box("a", "旧"), n = box("n", ""), t = rig([a, n], { keep: true });
    t.out(a); t.type(a, "旧改"); t.type(a, "旧"); t.out(a);
    assert.equal(t.log.length, 0);
    t.type(n, "x", true); t.out(n);
    assert.deepEqual(t.hits, [["n"]]);
  });
  it("数值警告只报这次改动过的格，坏字报一次就清掉", async () => {
    const a = box("a", "-5"), b = box("b", ""), t = rig([a, b]);
    t.on(r => { r.warn("a", "甲", "该项已清空"); r.warn("b", "乙", "该项已清空"); });
    S.toastSig.value = null;
    t.type(b, "x", true); t.change(b); b.validity.badInput = b.value !== ""; t.out(b);
    await new Promise(r => setTimeout(r, 5));
    assert.equal(S.toastSig.value!.text, "乙不是数值　该项已清空");
  });
  it("时刻格：没动过＝不给（按显示的精度绕一圈会抹掉零头）；动过的照新解析，清空与解不出＝空串，解不出报一声", async () => {
    const cal = calOf({ kind: "earth" }), s = box("s", "1815-6-18 2:58"), t = rig([s]), got: (string | undefined)[] = [];
    t.on(r => { got.push(r.when(cal, true, "s")); });
    t.live.commit({});
    for (const v of ["1815-6-18", "", "不是日期"]) { t.type(s, v); t.change(s); }
    assert.equal(got[0], undefined); assert.ok(got[1] && Number.isInteger(+got[1])); assert.deepEqual(got.slice(2), ["", ""]);
    await new Promise(r => setTimeout(r, 5));
    assert.match(S.toastSig.value!.text, /日期无法识别/);
  });
  it("时刻大到记不下：这一格当清空交出去，报一声", async () => {
    const cal = calOf({ kind: "custom", dpm: 9999, months: 999 }), s = box("s", "5"), t = rig([s]), got: (string | undefined)[] = [];
    t.on(r => { got.push(r.when(cal, true, "s"), r.when(cal, false, "s")); });
    S.toastSig.value = null;
    t.type(s, "99999999"); t.change(s);
    assert.deepEqual(got, ["", ""]);
    await new Promise(r => setTimeout(r, 5));
    assert.match(S.toastSig.value!.text, /时刻太大，记不下：99999999　该项已清空/);
  });
  it("重绘之后：没在敲的框跟着存的值走，正在敲的不动；提交后按存下的写法显示", () => {
    const a = box("a", "1"), b = box("b", "2"), o = box("o", "3", { own: true }), t = rig([a, b, o]);
    a.value = "敲过的旧字"; o.value = "自己管的";
    t.type(b, "正在敲");
    t.render({ a: "10", b: "20", o: "30" });
    assert.deepEqual([a.value, b.value, o.value], ["10", "正在敲", "自己管的"]);
    t.type(a, "12000"); t.change(a); t.render({ a: "1.2" });
    assert.equal(a.value, "1.2");
  });
  it("没存下（世界没变、不会重绘）＝框里当场还原", () => {
    const a = box("a", "旧"), t = rig([a], { keep: true });
    t.type(a, ""); t.change(a);
    assert.equal(a.value, "旧");
  });
  it("自己管提交的一块不理；按钮类的格直接提交，连带把正敲着的那格一起存", () => {
    const a = box("a", "旧"), o = box("o", "1", { own: true }), t = rig([a, o]);
    t.type(o, "2"); t.change(o); t.out(o);
    assert.equal(t.log.length, 0);
    t.type(a, "新"); t.live.commit({ 可靠性: "推断" });
    assert.deepEqual(t.log, [{ a: "新", 可靠性: "推断" }]); assert.deepEqual(t.hits, [["a"]]);
  });
  it("焦点格里有没有没存的字：敲着＝有；敲回原样、刚存过、没动过＝没有；自己管的一块与表单之外的格＝不归它答", () => {
    const a = box("a", "旧"), o = box("o", "1", { own: true }), out = box("x"), t = rig([a, o]), ask = (f: Fake) => fieldDraft(f as never), off = enroll(t.live);
    assert.deepEqual([a, o, out].map(ask), [false, undefined, undefined]);
    t.type(a, "新"); assert.equal(ask(a), true);
    t.type(a, "旧"); assert.equal(ask(a), false);
    t.render({ a: "更旧" }); assert.equal(a.value, "更旧", "敲回原样之后撤销：框里跟着变");
    t.type(a, "新"); t.change(a); assert.equal(ask(a), false);
    off(); assert.equal(ask(a), undefined);
  });
  it("值不落进世界的表单（⏳ 的起止）：敲着没敲着都不归世界撤销，存还是照存", () => {
    const a = box("a", "旧"), t = rig([a], { inWorld: false }), off = enroll(t.live);
    assert.equal(fieldDraft(a as never), undefined);
    t.type(a, "150"); assert.equal(fieldDraft(a as never), undefined);
    t.change(a); assert.deepEqual([t.log, fieldDraft(a as never)], [[{ a: "150" }], undefined]);
    off();
  });
  it("按下按钮引发的提交把按钮挪开了：松手还在它原来的地方＝替它点一次；没挪开、拖出去再松、钮没了、右键、没有提交＝不插手", () => {
    const a = box("a", "旧"), t = rig([a]);
    let clicks = 0, n = 0;
    const btn = (): Record<string, unknown> => { const b: Record<string, unknown> = { isConnected: true, getBoundingClientRect: () => ({ left: 10, right: 90, top: 100, bottom: 130 }), contains: (x: unknown) => x === b, click: () => { clicks++; } }; return b; };
    const tap = (o: { button?: number; x?: number; hit?: boolean; gone?: boolean; type?: boolean } = {}): number => {
      const b = btn(); clicks = 0; t.render({ a: a.value });
      if (o.type !== false) t.type(a, "新" + ++n);
      keepClick.down({ button: o.button ?? 0, target: { closest: () => b } } as never);
      t.change(a); t.out(a);
      if (o.gone) b.isConnected = false;
      keepClick.up({ target: o.hit ? b : {}, clientX: o.x ?? 50, clientY: 110 } as never);
      return clicks;
    };
    assert.deepEqual([tap(), tap({ hit: true }), tap({ x: 95 }), tap({ gone: true }), tap({ button: 2 }), tap({ type: false })], [1, 0, 0, 0, 0, 0]);
    keepClick.down({ button: 0, target: { closest: () => null } } as never); t.type(a, "末"); t.change(a);
    keepClick.up({ target: {}, clientX: 50, clientY: 110 } as never);
    assert.equal(clicks, 0, "按在空处");
  });
  it("属性框：填了几行、模板其余的行还留着接着填；存的变了就按存的写；一条没有＝类型模板", () => {
    const typed = "人口：三万\n驻军：\n城防：";
    assert.equal(kvShown({ 人口: "三万" }, "模板", typed), typed);
    assert.equal(kvShown({ 人口: "四万" }, "模板", typed), "人口：四万");
    assert.equal(kvShown(undefined, "模板", null), "模板");
    assert.equal(kvShown(undefined, "模板", "人口："), "人口：");
    assert.equal(kvShown({ 人口: 5 }, "模板", null), "人口：5");
  });
});

describe("部队表单换兵种：移动方式与射击方式回新兵种的缺省", () => {
  /** 部队 u 的表单里把几格改成 to（下拉停在 u 现在的档上，与界面上一样），交一次 */
  const edit = (u: Partial<Unit>, to: Record<string, string>, tac = true): Unit => {
    const o = { id: "u", 名称: "某部", track: [], ...u } as unknown as Unit;
    const sel = (id: string, v: unknown): Fake => box(id, String(v ?? ""), { tag: "select", defaultValue: undefined }), f = [sel("uf_kind", u.kind), sel("uf_arm", u.arm), sel("uf_fire", u.fire)], t = rig(f);
    t.on(r => applyUnitForm(o, unitKindFields(r, tac)));
    for (const x of f) if (x.id in to) { x.value = to[x.id]; t.change(x); }
    return o;
  };
  const got = (u: Unit): unknown[] => [u.kind, u.arm, u.fire];
  it("射击方式：火炮改装甲＝直射、装甲改火炮＝曲射，两档都落键；没有火力的把键清掉；飞行的恒直射，不落键", () => {
    assert.deepEqual(got(edit({ kind: "mart", fire: "arc" }, { uf_kind: "marmor" })), ["marmor", undefined, "direct"]);
    assert.deepEqual(got(edit({ kind: "marmor", fire: "direct" }, { uf_kind: "mart" })), ["mart", undefined, "arc"]);
    assert.deepEqual(got(edit({ kind: "mart", fire: "arc" }, { uf_kind: "meng" })), ["meng", undefined, undefined]);
    assert.deepEqual(got(edit({ kind: "mart" }, { uf_kind: "mftr" })), ["mftr", undefined, undefined]);
  });
  it("移动方式：可选的兵种之间换，回新兵种的缺省，不带着旧的；换成定死的兵种删键", () => {
    assert.deepEqual(got(edit({ kind: "scout", arm: "water" }, { uf_kind: "log" })).slice(0, 2), ["log", "land"]);
    assert.deepEqual(got(edit({ kind: "scout", arm: "water" }, { uf_kind: "linf" })).slice(0, 2), ["linf", undefined]);
  });
  it("没换兵种：改哪一格交哪一格；战略图上没有射击方式那一格，换兵种也不写它", () => {
    assert.deepEqual(got(edit({ kind: "scout", arm: "land", fire: "arc" }, { uf_arm: "water" })), ["scout", "water", "arc"]);
    assert.deepEqual(got(edit({ kind: "mart", fire: "arc" }, { uf_fire: "direct" })), ["mart", undefined, "direct"]);
    assert.deepEqual(got(edit({ kind: "mart" }, { uf_kind: "marmor" }, false)), ["marmor", undefined, undefined]);
  });
});
