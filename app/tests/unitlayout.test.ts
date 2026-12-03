/* 部队在屏上怎么摆与怎么点（render/unitlayout）、标签怎么放（render/unitlabels）、作战线说明文字的落点（render/edges）、
   上级这一栏的读写。画法本身走截图目检。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project, type Camera } from "../src/core/projection.ts";
import { isCmd, trailWindow, unitLegAt, unitLoss, unitOrg } from "../src/core/units.ts";
import { STACK_H, layoutUnits, pickUnit, spotBox, unitSelSet } from "../src/render/unitlayout.ts";
import { placeUnitLabels, type BarGlyph, type UnitLabel } from "../src/render/unitlabels.ts";
import { createLabelField } from "../src/render/labels.ts";
import { opLabelPos } from "../src/render/edges.ts";
import { applyUnitForm } from "../src/app/editops.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { validateWorld } from "../src/core/validate.ts";
import type { Meta, Unit, World } from "../src/core/types.ts";

const META: Meta = { terrain: "plain", gridN: 48, mapKind: "tactical" };
/* 0.01°/px：纬度差 0.1° ＝ 屏上 10 px（往北为上） */
const cam: Camera = { lon0: 100, lat0: 30, degPerPx: 0.01, w: 800, h: 600, flat: false, lonShift: 0 };
const mk = (units: Unit[]): World => ({ meta: META, factions: [{ id: "a", 名称: "甲", color: "#2255aa" }, { id: "b", 名称: "乙", color: "#aa2222" }], nodes: [], edges: [], decor: [], terrainOverrides: [], units } as unknown as World);
/** 在视心正北 dy 像素处放一支 */
const U = (id: string, dy: number, over: Partial<Unit> = {}): Unit => ({ id, 名称: id, kind: "linf", faction: "a", strength: 1000, track: [{ t: 0, lon: 100, lat: 30 + dy * 0.01 }], ...over });
const ids = (ss: { u: Unit }[]): string[] => ss.map(s => s.u.id);

describe("部队的小工具（core/units）", () => {
  it("上级只认非空文本，读出来去掉两头空白", () => {
    assert.equal(unitOrg(U("x", 0, { org: " 第 I 军 " })), "第 I 军");
    assert.equal(unitOrg(U("x", 0)), "");
    assert.equal(unitOrg(U("x", 0, { org: 7 } as unknown as Partial<Unit>)), "");
  });
  it("所在航段：两端不同点才算在走；停在末航点、原地不动、未入场都不算", () => {
    const u: Unit = { id: "u", kind: "linf", track: [{ t: 0, lon: 1, lat: 1 }, { t: 2, lon: 2, lat: 1 }, { t: 4, lon: 2, lat: 1 }] };
    assert.deepEqual(unitLegAt(u, 1)!.map(q => q.t), [0, 2]);
    assert.equal(unitLegAt(u, 3), null, "两端同点＝驻止");
    assert.equal(unitLegAt(u, 9), null, "末航点之后");
    assert.equal(unitLegAt(u, -1), null, "未入场");
  });
  it("兵力剩几成对的是入场时的兵力；没降过 2% 不报", () => {
    const u: Unit = { id: "u", kind: "linf", track: [{ t: 0, lon: 1, lat: 1, strength: 1000 }, { t: 1, lon: 1, lat: 1, strength: 990 }, { t: 2, lon: 1, lat: 1, strength: 400 }] };
    assert.equal(unitLoss(u, 0), null);
    assert.equal(unitLoss(u, 1), null, "降 1% 不报");
    assert.equal(unitLoss(u, 2), 0.4);
    assert.equal(unitLoss({ id: "n", kind: "linf", track: [{ t: 0, lon: 1, lat: 1 }] }, 0), null, "没有兵力＝无从可取");
  });
  it("短尾回看多久：时间跨度的 5%，钳在 1/24～1/3", () => {
    const at = (a: number, b: number): Unit[] => [{ id: "u", kind: "linf", track: [{ t: a, lon: 1, lat: 1 }, { t: b, lon: 2, lat: 1 }] }];
    assert.equal(trailWindow(at(0, 4)), 0.2);
    assert.equal(trailWindow(at(0, 0.25)), 1 / 24, "短战役钳在下限");
    assert.equal(trailWindow(at(0, 100)), 1 / 3, "长战役钳在上限");
    assert.equal(trailWindow([]), 0.25);
  });
});

describe("部队摆位（一摞、军级记号、圈组）", () => {
  it("同阵营挨着的标准框并成一摞：牌面在兵力最大的那支处，成员按兵力从大到小", () => {
    const lay = layoutUnits(cam, META, mk([U("s", 0, { strength: 500 }), U("big", 10, { strength: 3000 }), U("m", -10, { strength: 900 })]), 0);
    assert.equal(lay.stacks.length, 1);
    assert.deepEqual(ids(lay.stacks[0].members), ["big", "m", "s"]);
    assert.deepEqual([lay.stacks[0].x, lay.stacks[0].y], project(cam, 100, 30.1));
    assert.equal(lay.singles.length, 0);
    assert.equal(lay.stacks[0].org, "");
  });
  it("不同阵营不并：同点的两支沿一轴推开到不相压", () => {
    const lay = layoutUnits(cam, META, mk([U("p", 0), U("q", 0, { faction: "b" })]), 0);
    assert.equal(lay.stacks.length, 0);
    assert.equal(lay.singles.length, 2);
    const [a, b] = lay.singles.map(spotBox);
    assert.ok(a.y1 <= b.y0 || b.y1 <= a.y0 || a.x1 <= b.x0 || b.x1 <= a.x0, "两个框不相交");
  });
  it("指挥部不起摞也不计支数：指挥部加一支不成摞，加两支成摞并带上它", () => {
    const cmd = U("hq", 0, { kind: "cmd", strength: undefined });
    assert.ok(isCmd(cmd));
    assert.equal(layoutUnits(cam, META, mk([cmd, U("x", 5)]), 0).stacks.length, 0);
    const lay = layoutUnits(cam, META, mk([cmd, U("x", 5), U("y", -5)]), 0);
    assert.equal(lay.stacks.length, 1);
    assert.deepEqual(ids(lay.stacks[0].members).sort(), ["hq", "x", "y"]);
  });
  it("隔 40 px：没有上级的各画各的，同一上级的并成军级记号，摆在兵力加权中心", () => {
    assert.equal(layoutUnits(cam, META, mk([U("x", 0), U("y", 40)]), 0).stacks.length, 0);
    const lay = layoutUnits(cam, META, mk([U("x", 0, { org: "一军", strength: 3000 }), U("y", 40, { org: "一军", strength: 1000 })]), 0);
    assert.equal(lay.stacks.length, 1);
    assert.equal(lay.stacks[0].org, "一军");
    const [, y0] = project(cam, 100, 30);
    assert.ok(Math.abs(lay.stacks[0].y - (y0 - 10)) < 1e-6, "3000 在 0、1000 在北 40 px ⇒ 中心在北 10 px");
    assert.equal(lay.stacks[0].hull, null, "两支不画轮廓");
    assert.equal(layoutUnits(cam, META, mk([U("x", 0, { org: "一军" }), U("y", 40, { org: "一军", faction: "b" })]), 0).stacks.length, 0, "同名不同阵营不算一组");
  });
  it("军级记号的成员散得开、不少于三支才画轮廓", () => {
    const lay = layoutUnits(cam, META, mk([U("x", 0, { org: "一军" }), U("y", 55, { org: "一军" }), U("z", 110, { org: "一军" })]), 0);
    assert.equal(lay.stacks.length, 1);
    assert.ok(lay.stacks[0].hull && lay.stacks[0].hull.length >= 2);
  });
  it("同一上级、挨着的阵位条圈成一组，阵位条不并摞", () => {
    const near: Camera = { ...cam, degPerPx: 0.0004 };
    const bar = (id: string, lat: number, org?: string): Unit => ({ id, kind: "linf", faction: "a", frontKm: 4, depthKm: 1, ...(org ? { org } : {}), track: [{ t: 0, lon: 100, lat, facing: 0 }] });
    const lay = layoutUnits(near, META, mk([bar("p", 30, "一军"), bar("q", 30.012, "一军"), bar("r", 30.2, "一军"), bar("s", 30.024)]), 0);
    assert.equal(lay.stacks.length, 0);
    assert.equal(lay.singles.length, 4);
    assert.equal(lay.groups.length, 1);
    assert.deepEqual(ids(lay.groups[0].members).sort(), ["p", "q"]);
    assert.deepEqual([...lay.grouped].sort(), ["p", "q"], "离得远的 r 与没有上级的 s 不进组");
  });
  it("选中一摞里的一支：摞不变，另把它在真实位置单画", () => {
    const w = mk([U("big", 0, { strength: 3000 }), U("m", 10, { strength: 900 })]);
    const lay = layoutUnits(cam, META, w, 0, unitSelSet("m", null));
    assert.deepEqual(ids(lay.stacks[0].members), ["big", "m"]);
    assert.deepEqual(ids(lay.lifted), ["m"]);
    assert.deepEqual([lay.lifted[0].x, lay.lifted[0].y], project(cam, 100, 30.1));
    assert.equal(layoutUnits(cam, META, w, 0).lifted.length, 0);
  });
  it("选中集合：点选的一支加框选的，没有＝null", () => {
    assert.equal(unitSelSet(null, null), null);
    assert.deepEqual([...unitSelSet("a", ["b", "a"])!].sort(), ["a", "b"]);
  });
});

describe("点部队（与摆位同源）", () => {
  const w = mk([U("big", 0, { strength: 3000 }), U("mid", 10, { strength: 900 }), U("sml", -10, { strength: 100 })]);
  const [x, y] = project(cam, 100, 30);
  it("点一摞：先是兵力最大的那支，再点换下一支，到头绕回", () => {
    const first = pickUnit(cam, META, w, 0, x + 14, y)!;
    assert.equal(first.u.id, "big");
    assert.equal(first.held, null, "只点在牌面上，光标下没有哪一支自己的记号");
    assert.deepEqual(ids(first.stack!), ["big", "mid", "sml"]);
    assert.equal(pickUnit(cam, META, w, 0, x + 14, y, unitSelSet("big", null))!.u.id, "mid");
    assert.equal(pickUnit(cam, META, w, 0, x + 14, y, unitSelSet("mid", null))!.u.id, "sml");
    assert.equal(pickUnit(cam, META, w, 0, x + 14, y, unitSelSet("sml", null))!.u.id, "big");
  });
  it("选中的那支单画在牌面上：按在它身上＝握住它，同时报出轮到谁", () => {
    const hit = pickUnit(cam, META, w, 0, x, y, unitSelSet("big", null))!;
    assert.equal(hit.held!.id, "big");
    assert.equal(hit.u.id, "mid");
    assert.ok(hit.stack);
  });
  it("牌面外不中；落单的框点中即握住", () => {
    assert.equal(pickUnit(cam, META, w, 0, x + 200, y), null);
    assert.equal(pickUnit(cam, META, w, 0, x, y + STACK_H), null, "牌面下方一个牌高");
    const lone = mk([U("only", 0)]), hit = pickUnit(cam, META, lone, 0, x + 5, y + 3)!;
    assert.equal(hit.u.id, "only");
    assert.equal(hit.held!.id, "only");
    assert.equal(hit.stack, null);
  });
});

/* 假画布：字宽按每字 7 px，其余调用一概吞掉 */
const ctx = new Proxy({}, { get: (_t, k) => k === "measureText" ? (s: string) => ({ width: s.length * 7 }) : () => {}, set: () => true }) as unknown as CanvasRenderingContext2D;

describe("部队标签（克制）", () => {
  const foot = (w: number, h: number): [number, number][] => [[100, 100], [100 + w, 100], [100 + w, 100 + h], [100, 100 + h]];
  const lab = (over: Partial<UnitLabel>): UnitLabel => ({ text: "第二师", chip: null, col: "#2255aa", pri: 1, box: { x0: 100, y0: 100, x1: 200, y1: 130 }, ...over });
  it("条里写得下：兵种字与名字连成一行写进条里；写不下：兵种字回条心，名字贴身放", () => {
    const at: ([number, number] | undefined)[] = [];
    const wide = foot(200, 30), bar: BarGlyph = { foot: wide, glyph: p => { at.push(p); } };
    const shown = placeUnitLabels(ctx, createLabelField(), [lab({ foot: wide, box: { x0: 100, y0: 100, x1: 300, y1: 130 } })], [bar]);
    assert.equal(shown.length, 1);
    assert.ok(at[0], "兵种字跟着名字走，不在条心");
    const at2: ([number, number] | undefined)[] = [];
    const thin = foot(200, 8), shown2 = placeUnitLabels(ctx, createLabelField(), [lab({ foot: thin, box: { x0: 100, y0: 100, x1: 300, y1: 108 } })], [{ foot: thin, glyph: p => { at2.push(p); } }]);
    assert.equal(shown2.length, 1, "条外有空位，贴身放");
    assert.deepEqual(at2, [undefined], "兵种字在条心");
  });
  it("放不下就不画；选中的必出", () => {
    const f = createLabelField();
    f.claim({ x: 0, y: 0, w: 400, h: 400 });
    assert.equal(placeUnitLabels(ctx, f, [lab({})], []).length, 0);
    assert.equal(placeUnitLabels(ctx, f, [lab({ force: true })], []).length, 1);
  });
  it("兵力大的先占位：只够放一个时留下的是它", () => {
    const f = createLabelField();
    /* 只在盒子正下方留一条缝，其余七个方向与外圈都堵上 */
    f.claim({ x: 0, y: 0, w: 400, h: 100 }); f.claim({ x: 0, y: 100, w: 100, h: 300 }); f.claim({ x: 200, y: 100, w: 200, h: 300 }); f.claim({ x: 100, y: 150, w: 100, h: 250 });
    const small = lab({ text: "小", pri: 10 }), big = lab({ text: "大", pri: 99 });
    assert.deepEqual(placeUnitLabels(ctx, f, [small, big], []).map(r => r.text), ["大"]);
  });
});

describe("作战线说明文字的落点", () => {
  const line: [number, number][] = [[0, 100], [400, 100]];
  it("没有避让场＝弧长中点右上（画线预览）", () => {
    assert.deepEqual(opLabelPos(line, 60), [205, 95]);
  });
  it("两条重合的线：后一条的字挪开，两块字不相压", () => {
    const f = createLabelField();
    const a = opLabelPos(line, 60, f), b = opLabelPos(line, 60, f);
    assert.deepEqual(a, [205, 95]);
    assert.notDeepEqual(b, a);
    assert.equal(f.tryPlace({ x: b[0], y: b[1] - 11, w: 60, h: 13 }), false, "后一条的落点也占了位");
  });
  it("处处被占：回中点照画并占位", () => {
    const f = createLabelField();
    f.claim({ x: -50, y: 0, w: 600, h: 200 });
    assert.deepEqual(opLabelPos(line, 60, f), [205, 95]);
  });
});

describe("上级这一栏的读写", () => {
  it("表单：填了就存（去两头空白），清空＝删键，没传＝不动", () => {
    const u: Unit = { id: "u", kind: "linf", track: [] };
    const base = { 名称: "", faction: "", kind: "linf", strength: "", speed: "", note: "" };
    applyUnitForm(u, { ...base, org: " 第 I 军 " });
    assert.equal(u.org, "第 I 军");
    applyUnitForm(u, base);
    assert.equal(u.org, "第 I 军", "没传＝不动");
    applyUnitForm(u, { ...base, org: "  " });
    assert.ok(!("org" in u));
  });
  it("存档：不是文本或只有空白的上级，归一时删掉、校验报一声", () => {
    const raw = { meta: {}, nodes: [], units: [{ id: "a", kind: "linf", org: 5, track: [] }, { id: "b", kind: "linf", org: " ", track: [] }, { id: "c", kind: "linf", org: " 近卫军 ", track: [] }] };
    assert.ok(validateWorld(raw).warnings.some(x => x.path === "units[0].org"));
    const w = normalizeWorld(raw);
    assert.deepEqual(w.units!.map(u => u.org), [undefined, undefined, "近卫军"]);
  });
});
