/* 检查器表单的即存（ui/liveform）：事件委托、提交时机、只报改动过的格、没在敲的框跟着存的值走。DOM 用够用的假件。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/app/state.ts";
import { calOf } from "../src/core/calendar.ts";
import { kvShown, liveForm, type FormRead } from "../src/ui/liveform.ts";

interface Fake { id: string; tag: string; value: string; defaultValue: string; validity: { badInput: boolean }; own: boolean; closest(s: string): unknown }
const PART = {};   // 自己管提交的那一块
const box = (id: string, v = "", o: Partial<Fake> = {}): Fake => ({ id, tag: "input", value: v, defaultValue: v, validity: { badInput: false }, own: false,
  closest(s) { return s === "[data-own]" && this.own ? PART : null; }, ...o });
/** 一张假表单：stored＝存着的值，写入端把读到的收进去，「重绘」＝按存着的值换 defaultValue 再 sync */
function rig(fields: Fake[], opt: { keep?: boolean } = {}) {
  const log: Record<string, string | undefined>[] = [], hits: string[][] = [];
  const root = { querySelector: (s: string) => fields.find(f => "#" + f.id === s) || null, querySelectorAll: () => fields.filter(f => f.tag !== "select"), contains: (x: unknown) => x === PART };
  let extra: ((r: FormRead) => void) | null = null;
  const live = liveForm<object>(() => root as never, (r, over) => {
    log.push({ ...Object.fromEntries(r.ids.map(id => [id, r.val(id)])), ...over }); hits.push(fields.filter(f => r.touched(f.id)).map(f => f.id));
    extra?.(r);
    return !opt.keep;
  });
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
  it("属性框：填了几行、模板其余的行还留着接着填；存的变了就按存的写；一条没有＝类型模板", () => {
    const typed = "人口：三万\n驻军：\n城防：";
    assert.equal(kvShown({ 人口: "三万" }, "模板", typed), typed);
    assert.equal(kvShown({ 人口: "四万" }, "模板", typed), "人口：四万");
    assert.equal(kvShown(undefined, "模板", null), "模板");
    assert.equal(kvShown(undefined, "模板", "人口："), "人口：");
    assert.equal(kvShown({ 人口: 5 }, "模板", null), "人口：5");
  });
});
