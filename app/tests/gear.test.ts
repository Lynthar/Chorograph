/* 装备（坦克、船、飞机……）：与人数各记各的、从不相加。读端、以谁为主、合计、摆位的先后、图上的字、写端、清洗与校验 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Camera } from "../src/core/projection.ts";
import { hasGear, setUnitPoint, unitFillAt, unitForce, unitGear, unitGearAt, unitGearFull, unitInheritedAt, unitMainAt, unitsFillAt, unitsForce, unitWeightAt } from "../src/core/units.ts";
import { applyUnitForm, setUnitWaypointNum } from "../src/app/editops.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { validateWorld } from "../src/core/validate.ts";
import { createLabelField } from "../src/render/labels.ts";
import { layoutUnits } from "../src/render/unitlayout.ts";
import { placeUnitLabels } from "../src/render/unitlabels.ts";
import { drawUnits } from "../src/render/units.ts";
import { legendItems, legendRows } from "../src/render/legend.ts";
import { trackNumIssue, unitNow, unitNowLine } from "../src/ui/unitnow.ts";
import type { Meta, Unit, World } from "../src/core/types.ts";

const META: Meta = { terrain: "plain", gridN: 48, mapKind: "tactical", markPx: 20 };
/* 0.01°/px：纬度差 0.1° ＝ 屏上 10 px */
const cam: Camera = { lon0: 100, lat0: 30, degPerPx: 0.01, w: 800, h: 600, flat: false, lonShift: 0 };
const mk = (units: Unit[]): World => ({ meta: META, factions: [{ id: "a", 名称: "甲", color: "#2255aa" }], nodes: [], edges: [], decor: [], terrainOverrides: [], units } as unknown as World);
/** 视心正北 dy 像素处的一支，四个时刻原地不动 */
const U = (id: string, over: Partial<Unit> = {}, dy = 0): Unit => ({ id, 名称: id, kind: "marmor", faction: "a", track: [0, 1, 2, 3].map(t => ({ t, lon: 100, lat: 30 + dy * 0.01 })), ...over });
const at = (u: Unit, i: number, o: object): Unit => { u.track[i] = { ...u.track[i], ...o }; return u; };
/** 这一刻部队层写出来的字 */
function texts(w: World, T = 0, sel?: ReadonlySet<string>): string[] {
  const out: string[] = [], own: Record<string, unknown> = { globalAlpha: 1, measureText: (s: string) => ({ width: s.length * 6 }), fillText: (s: string) => { out.push(s); } };
  const g = new Proxy(own, { get: (t, p) => p in t ? t[p as string] : () => undefined, set: (t, p, v) => { t[p as string] = v; return true; } });
  drawUnits(g as unknown as CanvasRenderingContext2D, cam, META, w, T, layoutUnits(cam, META, w, T, sel), { labels: true, sel });
  return out;
}

describe("装备：读端", () => {
  it("没声明＝沿用；0＝一件不剩，也是声明；之后补上又有了", () => {
    const u = at(at(U("u", { gear: " 坦克 ", gearN: 80 }), 1, { gearN: 0 }), 3, { gearN: 12 });
    assert.deepEqual([0, 1, 2, 3].map(t => unitGearAt(u, t)), [80, 0, 0, 12]);
    assert.equal(unitGear(u), "坦克"); assert.equal(unitGear(U("x")), "装备");
    assert.equal(unitInheritedAt(u, 0, "gearN"), 80); assert.equal(unitInheritedAt(u, 3, "gearN"), 0);
    assert.equal(unitGearAt(U("x"), 0), null, "没记不是 0");
  });
  it("满编：自己填的，再数量基线，再入场时的", () => {
    assert.equal(unitGearFull(U("u", { gearN: 80, gearFull: 100 })), 100);
    assert.equal(unitGearFull(U("u", { gearN: 80 })), 80);
    assert.equal(unitGearFull(at(U("u"), 0, { gearN: 60 })), 60);
    assert.equal(unitGearFull(U("u")), null);
  });
  it("记没记装备：填了名字、基线、或哪个航点上有数都算", () => {
    assert.deepEqual([U("a"), U("a", { gear: "船" }), U("a", { gearN: 3 }), at(U("a"), 2, { gearN: 0 }), U("a", { gear: " " })].map(hasGear), [false, true, true, true, false]);
  });
});

describe("装备：以哪个数为主", () => {
  const both = (o: Partial<Unit> = {}): Unit => at(U("u", { strength: 14000, gear: "坦克", gearN: 80, ...o }), 1, { gearN: 20 });
  it("缺省看人数；设了以装备为主看装备；要看的那样没记就看另一样", () => {
    assert.equal(unitMainAt(both(), 1)!.gear, false); assert.equal(unitFillAt(both(), 1), 1, "人没少＝满");
    assert.deepEqual(unitMainAt(both({ lead: "gear" }), 1), { gear: true, cur: 20, full: 80 }); assert.equal(unitFillAt(both({ lead: "gear" }), 1), .25);
    assert.equal(unitFillAt(both({ strength: undefined }), 1), .25, "只记了装备的自动看装备");
    assert.equal(unitMainAt(U("u", { strength: 900, lead: "gear" }), 0)!.gear, false, "没记装备回到人数");
    assert.equal(unitMainAt(U("u"), 0), null); assert.equal(unitFillAt(U("u"), 0), 1);
  });
  it("一件不剩＝空的，不是满的", () => assert.equal(unitFillAt(at(U("u", { gearN: 80 }), 1, { gearN: 0 }), 1), 0));
});

describe("装备：几支合起来", () => {
  const us = [U("甲", { strength: 7500 }), U("乙", { strength: 7500, gear: "坦克", gearN: 17 }), U("丙", { gear: "坦克", gearN: 200 }), U("丁", { gear: "飞机", gearN: 30 }), U("戊")];
  it("人数归人数，装备按名字分开、多的在前，没记的不写", () => {
    assert.deepEqual(unitsForce(us, 0), { men: "1.5万", gear: "坦克 217 · 飞机 30" });
    assert.deepEqual(unitsForce([us[2]], 0), { men: "", gear: "坦克 200" });
    assert.deepEqual(unitsForce([us[4]], 0), { men: "", gear: "" });
    assert.deepEqual(unitsForce([at(U("u", { gear: "船", gearN: 5 }), 1, { gearN: 0 })], 1), { men: "", gear: "船 0" }, "打光了写 0");
  });
  it("没有装备的几支：填充与旧式 Σ当前 ÷ Σ满编 逐位相同，超编的按满", () => {
    const old = [at(U("a", { strength: 3000 }), 1, { strength: 700 }), at(U("b", { strength: 1100, full: 900 }), 1, { strength: 1000 }), U("c")];
    assert.equal(unitsFillAt(old, 1), (700 + 900) / (3000 + 900));
    assert.equal(unitsFillAt([U("c")], 1), 1);
  });
  it("人与装备混着：两样都打掉一半就是一半；坦克打光看得出来", () => {
    const half = [at(U("a", { strength: 6500 }), 1, { strength: 3250 }), at(U("b", { gearN: 100 }), 1, { gearN: 50 })];
    assert.equal(unitsFillAt(half, 1), .5);
    assert.equal(unitsFillAt([half[0], at(U("b", { gearN: 100 }), 1, { gearN: 0 })], 0), 1);
    assert.equal(unitsFillAt([U("a", { strength: 6500 }), at(U("b", { gearN: 100 }), 1, { gearN: 0 })], 1), .5);
  });
});

describe("装备：摆位的先后", () => {
  it("有人数的按人数，只记装备的折算后一起排：200 辆的坦克军排在三千人的团前面、一万五千人的师后面", () => {
    const w = mk([U("团", { strength: 3000 }, 5), U("军", { gear: "坦克", gearN: 200 }), U("师", { strength: 15000, gear: "坦克", gearN: 999 }, -5)]);
    assert.deepEqual(layoutUnits(cam, META, w, 0).stacks[0].members.map(s => s.u.id), ["师", "军", "团"]);
    assert.equal(unitWeightAt(w.units[2], 0), 15000, "有人数就只看人数"); assert.equal(unitWeightAt(U("x"), 0), 0);
  });
});

describe("装备：图上的字", () => {
  const div = (o: Partial<Unit> = {}, dy = 0): Unit => at(U("师", { strength: 14000, gear: "坦克", gearN: 80, ...o }, dy), 1, { gearN: 20 });
  it("单支只写为主的那个数；选中的两样都写，为主的在前、带满编", () => {
    assert.deepEqual(texts(mk([div()])), ["师 1.4万"]);
    assert.deepEqual(texts(mk([div({ lead: "gear" })])), ["师 坦克 80"]);
    assert.deepEqual(texts(mk([div({ lead: "gear" })]), 1, new Set(["师"])), ["师 坦克 20 / 80 · 1.4万"]);
    assert.deepEqual(texts(mk([div()]), 1, new Set(["师"])), ["师 1.4万 · 坦克 20 / 80"]);
    assert.deepEqual(texts(mk([U("空")])), ["空"]);
  });
  it("军级记号的合计两样分开写，不再混加", () => {
    const org = "第 3 军";
    assert.ok(texts(mk([U("a", { org, strength: 7500 }), U("b", { org, strength: 15000 }, 8), U("c", { org, gear: "坦克", gearN: 320 }, -8)])).includes("第 3 军 2.25万 · 坦克 320"));
  });
  it("合计带装备、全文放不下：退回只写名字；没有装备的照旧不画", () => {
    const lab = { text: "第 3 军 2万 · 坦克 320", chip: null, col: "#2255aa", pri: 1, box: { x0: 100, y0: 100, x1: 110, y1: 110 } }, g = { measureText: (s: string) => ({ width: s.length * 6 }) } as Record<string, unknown>;
    const ctx = new Proxy(g, { get: (t, p) => p in t ? t[p as string] : () => undefined }) as unknown as CanvasRenderingContext2D;
    /* 只在记号右边留一条 60 px 宽的缝 */
    const field = (): ReturnType<typeof createLabelField> => { const f = createLabelField(); for (const b of [[-300, -300, 408, 800], [174, -300, 400, 800], [100, -300, 80, 393], [100, 118, 80, 400]]) f.claim({ x: b[0], y: b[1], w: b[2], h: b[3] }); return f; };
    assert.deepEqual(placeUnitLabels(ctx, field(), [lab]).length, 0);
    assert.deepEqual(placeUnitLabels(ctx, field(), [{ ...lab, short: "第 3 军" }]).map(r => r.text), ["第 3 军"]);
    assert.deepEqual(placeUnitLabels(ctx, createLabelField(), [{ ...lab, short: "第 3 军" }]).map(r => r.text), [lab.text], "放得下就写全");
  });
  it("图例：有哪支看装备，「填充」那一行才提装备", () => {
    const row = (u: Unit): string | undefined => legendRows(legendItems(mk([u]), 0, {}, META), false).map(r => r.label).find(s => s.startsWith("填充"));
    assert.equal(row(div()), "填充：兵力（当前 ÷ 满编）"); assert.equal(row(div({ lead: "gear" })), "填充：兵力或装备（当前 ÷ 满编）");
  });
});

describe("装备：写端、清洗与校验", () => {
  it("表单：取整，不足一件与空＝删键；没传＝不动；以谁为主只认装备", () => {
    const u = U("u");
    applyUnitForm(u, { gear: " 坦克 ", gearN: "80.4", gearFull: "100", lead: "gear" });
    assert.deepEqual([u.gear, u.gearN, u.gearFull, u.lead], ["坦克", 80, 100, "gear"]);
    applyUnitForm(u, { strength: "5" });
    assert.deepEqual([u.gear, u.gearN, u.gearFull, u.lead], ["坦克", 80, 100, "gear"]);
    applyUnitForm(u, { gear: " ", gearN: "0.3", gearFull: "", lead: "" });
    assert.ok(!("gear" in u) && !("gearN" in u) && !("gearFull" in u) && !("lead" in u));
  });
  it("航点：0 留着，负数与空＝删键；同日再拖一下位置不掉", () => {
    const w = mk([U("u", { gearN: 9 })]), q = (): Unit["track"][0] => w.units[0].track[1];
    setUnitWaypointNum(w, "u", 1, "gearN", "0"); assert.equal(q().gearN, 0);
    setUnitWaypointNum(w, "u", 1, "gearN", "3.6"); assert.equal(q().gearN, 4);
    setUnitPoint(w.units[0], 1, 100.5, 30); assert.equal(q().gearN, 4);
    for (const s of ["-1", ""]) { q().gearN = 7; setUnitWaypointNum(w, "u", 1, "gearN", s); assert.ok(!("gearN" in q())); }
    assert.equal(trackNumIssue("gearN", "0", false), null); assert.equal(trackNumIssue("gearN", "0.2", false), "不足一件"); assert.equal(trackNumIssue("gearN", "-2", false), "不能是负数");
  });
  it("存档：坏的删键并各报一声，好的原样；没有装备的部队一个键都不多", () => {
    const raw = { meta: {}, nodes: [], units: [{ id: "a", kind: "linf", gear: 7, gearN: -3, gearFull: "x", lead: "men", track: [{ t: 0, lon: 1, lat: 1, gearN: -1 }] },
      { id: "b", kind: "linf", gear: " 船 ", gearN: "40", gearFull: 50, lead: "gear", track: [{ t: 0, lon: 1, lat: 1, gearN: 0 }] }, { id: "c", kind: "linf", track: [] }] };
    const ws = validateWorld(raw).warnings.map(x => x.path);
    assert.deepEqual(ws.filter(p => p.startsWith("units[0]")).sort(), ["units[0].gear", "units[0].gearFull", "units[0].gearN", "units[0].lead", "units[0].track[0].gearN"]);
    assert.ok(!ws.some(p => p.startsWith("units[1]")));
    const [a, b, c] = normalizeWorld(raw).units;
    assert.ok(!("gear" in a) && !("gearN" in a) && !("gearFull" in a) && !("lead" in a)); assert.equal(unitGearAt(a, 0), null);
    assert.deepEqual([b.gear, b.gearN, b.gearFull, b.lead, b.track[0].gearN], ["船", 40, 50, "gear", 0]);
    assert.ok(!Object.keys(c).some(k => /gear|lead/.test(k)));
  });
  it("表单旁的「此刻」与一行摘要", () => {
    const u = at(U("u", { strength: 900, gear: "坦克", gearN: 80 }), 1, { gearN: 0 });
    assert.deepEqual(unitNow(u, 0, String), {}); assert.deepEqual(unitNow(u, 1, String), { gearN: "0" });
    assert.equal(unitNowLine(u, 0), "兵力 900 · 坦克 80 · 驻止");
    assert.deepEqual(unitForce(u, 1, true), { men: "900", gear: "坦克 0 / 80" });
  });
});
