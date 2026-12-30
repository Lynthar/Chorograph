/* 部队在屏上怎么摆与怎么点（render/unitlayout）、记号怎么读（core/units）、标签怎么放（render/unitlabels）、
   作战线说明文字的落点（render/edges）、上级与记号几栏的读写。画法本身走截图目检。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project, type Camera } from "../src/core/projection.ts";
import { minDppFor } from "../src/core/projection.ts";
import { isCmd, unitArrowAt, unitFacingAt, unitFillAt, unitFull, unitLegAt, unitOrg, unitShape, unitStateAt } from "../src/core/units.ts";
import { MARK_MIN, MARK_R, layoutUnits, markAt, markPoly, markRadius, markTurn, pickUnit, spotBox, unitSelSet } from "../src/render/unitlayout.ts";
import { placeUnitLabels, type UnitLabel } from "../src/render/unitlabels.ts";
import { createLabelField } from "../src/render/labels.ts";
import { drawOp, opLabelPos, supplyTicks } from "../src/render/edges.ts";
import { drawUnitUnder, drawUnits } from "../src/render/units.ts";
import { addOp, applyUnitForm, findOp, removeFaction, removeOp, setUnitFacing, setUnitWaypointArrow } from "../src/app/editops.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { validateWorld } from "../src/core/validate.ts";
import type { Meta, Op, Unit, World } from "../src/core/types.ts";

/* 手动记号 20 px（半径 10）：并摞 30 px、并军级记号 64 px，摆位的几何用例按这两个数写 */
const META: Meta = { terrain: "plain", gridN: 48, mapKind: "tactical", markPx: 20 };
/* 0.01°/px：纬度差 0.1° ＝ 屏上 10 px（往北为上） */
const cam: Camera = { lon0: 100, lat0: 30, degPerPx: 0.01, w: 800, h: 600, flat: false, lonShift: 0 };
const mk = (units: Unit[]): World => ({ meta: META, factions: [{ id: "a", 名称: "甲", color: "#2255aa" }, { id: "b", 名称: "乙", color: "#aa2222" }], nodes: [], edges: [], decor: [], terrainOverrides: [], units } as unknown as World);
/** 在视心正北 dy 像素处放一支 */
const U = (id: string, dy: number, over: Partial<Unit> = {}): Unit => ({ id, 名称: id, kind: "linf", faction: "a", strength: 1000, track: [{ t: 0, lon: 100, lat: 30 + dy * 0.01 }], ...over });
const ids = (ss: { u: Unit }[]): string[] => ss.map(s => s.u.id);

/** 垫底那趟里每次 fill() 用的颜色 */
function underFills(meta: Meta, u: Unit, T: number): string[] {
  const fills: string[] = [], w = { ...mk([u]), meta };
  const g = new Proxy({ fillStyle: "" } as Record<string, unknown>, { get: (o, p) => p === "fill" ? () => { fills.push(String(o.fillStyle)); } : p in o ? o[p as string] : () => {} });
  drawUnitUnder(g as unknown as CanvasRenderingContext2D, cam, meta, w, T, layoutUnits(cam, meta, w, T));
  return fills;
}
describe("现代图防区的底色", () => {
  const MOD: Meta = { ...META, period: "modern" }, FOOT = { frontKm: 80, depthKm: 20 };
  it("没填士气与士气满＝三成的派系色；士气越低越淡，0 仍留一点", () => {
    assert.deepEqual(underFills(MOD, U("x", 0, FOOT), 0), ["rgba(34,85,170,0.3)"]);
    assert.deepEqual(underFills(MOD, U("x", 0, { ...FOOT, morale: 100 }), 0), ["rgba(34,85,170,0.3)"]);
    const a = [100, 50, 0].map(m => +underFills(MOD, U("x", 0, { ...FOOT, morale: m }), 0)[0].match(/([\d.]+)\)$/)![1]);
    assert.ok(a[0] > a[1] && a[1] > a[2] && a[2] > 0, a.join(" "));
  });
  it("随航点变：士气写在后一个航点上，到那一刻才变淡", () => {
    const u = U("x", 0, { ...FOOT, track: [{ t: 0, lon: 100, lat: 30, morale: 100 }, { t: 5, lon: 100, lat: 30, morale: 40 }] });
    assert.equal(underFills(MOD, u, 4)[0], "rgba(34,85,170,0.3)");
    assert.notEqual(underFills(MOD, u, 5)[0], "rgba(34,85,170,0.3)");
  });
  it("溃退照旧用纸色底；古代图只画前沿线、不填底色", () => {
    const rout = U("x", 0, { ...FOOT, morale: 20, track: [{ t: 0, lon: 100, lat: 30, st: "rout" }] });
    assert.deepEqual(underFills(MOD, rout, 0), ["rgba(246,243,234,.5)"]);
    assert.deepEqual(underFills(META, U("x", 0, { ...FOOT, morale: 20 }), 0), []);
  });
});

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
  it("形状：只认圆与三角，其余（含没设）一律方块", () => {
    assert.equal(unitShape(U("x", 0)), "sq");
    assert.equal(unitShape(U("x", 0, { shape: "tri" })), "tri");
    assert.equal(unitShape(U("x", 0, { shape: "hex" } as unknown as Partial<Unit>)), "sq");
  });
  it("满编：自己填的优先，再兵力基线，再入场时的兵力；都没有＝null", () => {
    assert.equal(unitFull(U("x", 0, { full: 5000 })), 5000);
    assert.equal(unitFull(U("x", 0)), 1000, "取兵力基线");
    assert.equal(unitFull({ id: "n", kind: "linf", track: [{ t: 0, lon: 1, lat: 1, strength: 800 }] }), 800, "取入场时航点上的兵力");
    assert.equal(unitFull({ id: "n", kind: "linf", track: [] }), null);
  });
  it("填到几成：当前 ÷ 满编，超过按满；当前或满编无从可取按满", () => {
    const u: Unit = { id: "u", kind: "linf", full: 1000, track: [{ t: 0, lon: 1, lat: 1, strength: 1000 }, { t: 1, lon: 1, lat: 1, strength: 250 }, { t: 2, lon: 1, lat: 1, strength: 1500 }] };
    assert.equal(unitFillAt(u, 0), 1);
    assert.equal(unitFillAt(u, 1.5), 0.25, "存量回溯：没重新声明＝没变");
    assert.equal(unitFillAt(u, 2), 1, "超编按满");
    assert.equal(unitFillAt({ id: "n", kind: "linf", track: [{ t: 0, lon: 1, lat: 1 }] }, 0), 1, "没填兵力算满");
  });
  it("状态：航点上写的优先，旧档的对峙照读；没写而在走＝行进，驻止＝null", () => {
    const u: Unit = { id: "u", kind: "linf", track: [{ t: 0, lon: 1, lat: 1 }, { t: 2, lon: 2, lat: 1, st: "hold" }, { t: 4, lon: 2, lat: 1, st: "standoff" }, { t: 6, lon: 3, lat: 1 }, { t: 8, lon: 3, lat: 1 }] };
    assert.equal(unitStateAt(u, 1), "march");
    assert.equal(unitStateAt(u, 3), "hold");
    assert.equal(unitStateAt(u, 5), "standoff", "旧值不改写");
    assert.equal(unitStateAt(u, 7), null, "两端同点＝驻止");
    assert.equal(unitStateAt(u, -1), null, "未入场");
  });
  it("箭头长短粗细：取所处航段起点上记的，钳进 0.5–3 与 1–3，没记＝1", () => {
    const u: Unit = { id: "u", kind: "linf", track: [{ t: 0, lon: 1, lat: 1, arrL: 2, arrW: 1.5 }, { t: 2, lon: 2, lat: 1 }, { t: 4, lon: 3, lat: 1, arrL: 9, arrW: 0.2 }] };
    assert.deepEqual(unitArrowAt(u, 1), { L: 2, W: 1.5 });
    assert.deepEqual(unitArrowAt(u, 3), { L: 1, W: 1 }, "不回溯：同朝向，只管这一段");
    assert.deepEqual(unitArrowAt(u, 5), { L: 3, W: 1 }, "档外钳回");
    assert.deepEqual(unitArrowAt(u, -1), { L: 1, W: 1 });
  });
});

describe("记号大小", () => {
  const auto: Meta = { ...META, markPx: undefined };
  const floor = minDppFor(auto, NaN);
  it("手动：直径就是设置里的像素，不随缩放", () => {
    assert.equal(markRadius(cam, META), 10);
    assert.equal(markRadius({ ...cam, degPerPx: 1 }, META), 10);
  });
  it("自动：放大到这张图的底取 12 px，每缩远一倍收 1 px，到 9 px 为止", () => {
    const at = (k: number): number => markRadius({ ...cam, degPerPx: floor * k }, auto);
    assert.equal(at(1), MARK_R);
    assert.equal(at(2), MARK_R - .5);
    assert.equal(at(4), MARK_R - 1);
    assert.equal(at(64), MARK_MIN, "收到底");
    assert.equal(at(1 / 4), MARK_R, "不往大里放");
  });
  it("自动的大小相对这张图放大到底的那一档：同一个每像素度数，图的尺度不同，大小不同", () => {
    const wide: Meta = { ...auto, bbox: { lonMin: 60, lonMax: 140, latMin: 0, latMax: 60 }, mapKind: undefined };
    const c = { ...cam, degPerPx: minDppFor(wide, NaN) };
    assert.equal(markRadius(c, wide), MARK_R, "战略图放大到底也是 12 px");
  });
  it("有前沿线的记号贴在线中点的后侧，离线一个半径加 2 px", () => {
    const near: Camera = { ...cam, degPerPx: 0.0004 };
    const w = mk([{ id: "p", kind: "linf", faction: "a", frontKm: 4, depthKm: 1, track: [{ t: 0, lon: 100, lat: 30, facing: 0 }] }]);
    const s = layoutUnits(near, META, w, 0).singles[0];
    assert.ok(s.foot);
    const [mx, my] = markAt(s), frontY = (s.foot![0][1] + s.foot![1][1]) / 2;
    assert.ok(Math.abs(mx - s.x) < 1e-6, "朝北：记号与部队位置同一竖线");
    assert.ok(Math.abs(my - (frontY + 12)) < 1e-6, "在前缘之南（后侧）12 px");
  });
  it("有前沿线的记号转到对着线：朝北不转、朝东转 90°；三角的角顶着线，离线 2 px；没有前沿线的不转", () => {
    const near: Camera = { ...cam, degPerPx: 0.0004 };
    const at = (facing: number, shape?: "tri"): ReturnType<typeof layoutUnits>["singles"][number] =>
      layoutUnits(near, META, mk([{ id: "p", kind: "linf", faction: "a", frontKm: 4, depthKm: 1, ...(shape ? { shape } : {}), track: [{ t: 0, lon: 100, lat: 30, facing }] }]), 0).singles[0];
    assert.ok(Math.abs(markTurn(at(0))) < 1e-6);
    assert.ok(Math.abs(markTurn(at(90)) - Math.PI / 2) < 1e-3, "朝东＝顺时针转 90°");
    const t = at(0, "tri"), [mx, my] = markAt(t), frontY = (t.foot![0][1] + t.foot![1][1]) / 2;
    assert.ok(Math.abs(my - (frontY + 10 * 1.14 + 2)) < 1e-6, "三角按顶角离线 2 px");
    assert.ok(Math.abs(mx - t.x) < 1e-6);
    assert.equal(markTurn(layoutUnits(cam, META, mk([U("x", 0, { frontKm: 4, track: [{ t: 0, lon: 100, lat: 30, facing: 90 }] })]), 0).singles[0]), 0, "缩远了没有前沿线＝不转");
  });
  it("转过的记号外接盒罩住转后的轮廓（三角斜着时比正着宽）", () => {
    const near: Camera = { ...cam, degPerPx: 0.0004 };
    const s = layoutUnits(near, META, mk([{ id: "p", kind: "linf", faction: "a", shape: "tri", frontKm: 4, depthKm: 1, track: [{ t: 0, lon: 100, lat: 30, facing: 45 }] }]), 0).singles[0];
    const b = spotBox(s), [mx, my] = markAt(s), a = markTurn(s);
    for (const [u, v] of markPoly("tri", s.r)!) {
      const x = mx + u * Math.cos(a) - v * Math.sin(a), y = my + u * Math.sin(a) + v * Math.cos(a);
      assert.ok(x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1, "顶点在盒里");
    }
    assert.ok(b.x1 - b.x0 > 2 * (s.r + 2), "斜着的三角比正着的盒子宽");
  });
  it("两条前沿线挨着时，压着别的记号的那一个沿自己的线挪开", () => {
    const near: Camera = { ...cam, degPerPx: 0.0004 };
    const bar = (id: string, lat: number, strength: number, faction = "a"): Unit => ({ id, kind: "linf", faction, strength, frontKm: 8, depthKm: 0.4, track: [{ t: 0, lon: 100, lat, facing: 0 }] });
    const lay = layoutUnits(near, META, mk([bar("big", 30, 5000), bar("sml", 30.0005, 100, "b")]), 0);
    const [a, b] = lay.singles.map(spotBox);
    assert.ok(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0, "两个记号不相压");
    assert.equal(lay.singles.find(s => s.u.id === "big")!.sl, undefined, "兵力大的先占中点");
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
  it("有正面与纵深的部队：阵位里点中，同一高度的左边、右边再远也点不中", () => {
    const f = mk([U("bar", 0, { frontKm: 80, depthKm: 40, facing: 0 })]);
    assert.equal(pickUnit(cam, META, f, 0, x + 18, y)?.held?.id, "bar", "阵位以内");
    for (const dx of [-60, -200, -390, 60, 200, 390]) assert.equal(pickUnit(cam, META, f, 0, x + dx, y), null, `离阵位中心 ${dx} px`);
  });
  it("牌面外不中；落单的框点中即握住", () => {
    assert.equal(pickUnit(cam, META, w, 0, x + 200, y), null);
    assert.equal(pickUnit(cam, META, w, 0, x, y + 22), null, "牌面下方一个牌高");
    const lone = mk([U("only", 0)]), hit = pickUnit(cam, META, lone, 0, x + 5, y + 3)!;
    assert.equal(hit.u.id, "only");
    assert.equal(hit.held!.id, "only");
    assert.equal(hit.stack, null);
  });
});

/* 假画布：字宽按每字 7 px，其余调用一概吞掉 */
const ctx = new Proxy({}, { get: (_t, k) => k === "measureText" ? (s: string) => ({ width: s.length * 7 }) : () => {}, set: () => true }) as unknown as CanvasRenderingContext2D;

describe("部队标签（克制）", () => {
  const lab = (over: Partial<UnitLabel>): UnitLabel => ({ text: "第二师", chip: null, col: "#2255aa", pri: 1, box: { x0: 100, y0: 100, x1: 200, y1: 130 }, ...over });
  it("放不下就不画；选中的必出", () => {
    const f = createLabelField();
    f.claim({ x: 0, y: 0, w: 400, h: 400 });
    assert.equal(placeUnitLabels(ctx, f, [lab({})]).length, 0);
    assert.equal(placeUnitLabels(ctx, f, [lab({ force: true })]).length, 1);
  });
  it("兵力大的先占位：只够放一个时留下的是它", () => {
    const f = createLabelField();
    /* 只在盒子正下方留一条缝，其余七个方向与外圈都堵上 */
    f.claim({ x: 0, y: 0, w: 400, h: 100 }); f.claim({ x: 0, y: 100, w: 100, h: 300 }); f.claim({ x: 200, y: 100, w: 200, h: 300 }); f.claim({ x: 100, y: 150, w: 100, h: 250 });
    const small = lab({ text: "小", pri: 10 }), big = lab({ text: "大", pri: 99 });
    assert.deepEqual(placeUnitLabels(ctx, f, [small, big]).map(r => r.text), ["大"]);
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

describe("记号几栏与箭头的读写", () => {
  const base = { 名称: "", faction: "", kind: "linf", strength: "", speed: "", note: "" };
  it("表单：满编随兵力的单位折人数，空＝删；方块与认不得的形状删键；颜色只收 #rrggbb，空＝跟派系；没传＝不动", () => {
    const u: Unit = { id: "u", kind: "linf", track: [] };
    applyUnitForm(u, { ...base, full: "1.2", strengthUnit: "10000", shape: "tri", color: "#336699" });
    assert.deepEqual([u.full, u.shape, u.color], [12000, "tri", "#336699"]);
    applyUnitForm(u, base);
    assert.deepEqual([u.full, u.shape, u.color], [12000, "tri", "#336699"], "没传＝不动");
    applyUnitForm(u, { ...base, full: "", shape: "sq", color: "" });
    assert.ok(!("full" in u) && !("shape" in u) && !("color" in u));
  });
  it("存档：认不得的形状、非正的满编、不是 #rrggbb 的颜色删键；箭头倍数钳进范围、非正删键；校验各报一声", () => {
    const raw = { meta: { markPx: 99, markNames: { sq: " 步兵 ", ci: "", hex: "x" } }, nodes: [], units: [
      { id: "a", kind: "linf", shape: "hex", full: -3, color: "red", track: [{ t: 0, lon: 1, lat: 1, arrL: 7, arrW: -1 }] },
      { id: "b", kind: "linf", shape: "ci", full: "800", color: "#AABBCC", track: [{ t: 0, lon: 1, lat: 1, arrL: 0.8 }] }] };
    const ws = validateWorld(raw).warnings.map(x => x.path);
    for (const k of ["units[0].shape", "units[0].full", "units[0].color"]) assert.ok(ws.includes(k), k);
    const w = normalizeWorld(raw);
    const [a, b] = w.units!;
    assert.deepEqual([a.shape, a.full, a.color, a.track[0].arrL, a.track[0].arrW], [undefined, undefined, undefined, 3, undefined]);
    assert.deepEqual([b.shape, b.full, b.color, b.track[0].arrL], ["ci", 800, "#AABBCC", 0.8]);
    assert.equal(w.meta.markPx, 24, "记号大小钳进 8–24");
    assert.deepEqual(w.meta.markNames, { sq: "步兵" }, "只留三种形状的非空文本");
    assert.ok(!("markNames" in normalizeWorld({ meta: { markNames: { ci: " " } }, nodes: [] }).meta), "都空就删键");
  });
  it("航点上的箭头长短粗细：按行下标写，钳进范围，空＝删键", () => {
    const w = mk([U("u", 0)]);
    assert.ok(setUnitWaypointArrow(w, "u", 0, "arrL", "5"));
    assert.equal(w.units[0].track[0].arrL, 3);
    setUnitWaypointArrow(w, "u", 0, "arrW", "1.4");
    assert.equal(w.units[0].track[0].arrW, 1.4);
    setUnitWaypointArrow(w, "u", 0, "arrL", "");
    assert.ok(!("arrL" in w.units[0].track[0]));
    assert.equal(setUnitWaypointArrow(w, "u", 3, "arrL", "2"), false, "没有这一行");
  });
  it("拖箭头尖：朝向与长短写在所处航段起点上，1 倍不落键，别的键不掉", () => {
    const w = mk([{ id: "u", kind: "linf", track: [{ t: 0, lon: 1, lat: 1, st: "hold", strength: 900 }, { t: 2, lon: 2, lat: 1 }] }]);
    setUnitFacing(w, "u", 1, 45.4, 2.333);
    assert.deepEqual(w.units[0].track[0], { t: 0, lon: 1, lat: 1, st: "hold", strength: 900, facing: 45, arrL: 2.33 });
    setUnitFacing(w, "u", 1, 90, 1);
    assert.ok(!("arrL" in w.units[0].track[0]));
    setUnitFacing(w, "u", 1, 180);
    assert.equal((w.units[0].track[0] as { facing?: number }).facing, 180, "只转向不给长短");
    assert.equal(unitFacingAt(w.meta, w.units[0], 1), 180);
  });
});

describe("独立的线（战术图的防线、轨迹与补给线）", () => {
  it("evId＝null 加进 world.ops，删光删键；挂在事件点上的照旧", () => {
    const w = mk([]);
    w.nodes.push({ id: "ev", type: "event", lon: 1, lat: 1 } as World["nodes"][number]);
    const own = addOp(w, null, "trail", [[1, 1], [2, 2]])!;
    assert.equal(w.ops![0].w, 1.5, "轨迹缺省细");
    const hung = addOp(w, "ev", "attack", [[1, 1], [2, 2]])!;
    assert.deepEqual([findOp(w, own), findOp(w, hung), findOp(w, "没有"), findOp(w, null)], [{ op: w.ops![0], ev: null }, { op: w.nodes[0].ops![0], ev: w.nodes[0] }, null, null]);
    assert.equal(addOp(w, "nope", "defense", [[1, 1], [2, 2]]), null);
    w.ops![0].side = "a";
    removeFaction(w, "a");
    assert.equal(w.ops![0].side, null, "删派系也清独立的线上的归属");
    assert.ok(removeOp(w, own));
    assert.ok(!("ops" in w), "删光删键");
    assert.equal(removeOp(w, own), false);
  });
  it("存档：独立的线照事件点上的线净化，剔光删键；校验报坏成员", () => {
    const raw = { meta: {}, nodes: [], ops: [{ kind: "trail", pts: [[1, 1], [2, "x"], [3, 3]] }, null, { kind: "defense", pts: [[1, 1]] }] };
    assert.ok(validateWorld(raw).fatal.some(x => x.path === "ops[1]"), "成员不是对象＝致命（同别的顶层数组）");
    const ok = { meta: {}, nodes: [], ops: [{ kind: "trail", pts: [[1, 1], [2, "x"], [3, 3]] }, { kind: "defense", pts: [[1, 1]] }] };
    assert.ok(validateWorld(ok).warnings.some(x => x.path === "ops[1]"));
    const w = normalizeWorld(ok);
    assert.deepEqual(w.ops, [{ id: "op_m0", kind: "trail", pts: [[1, 1], [3, 3]] }]);
    assert.ok(!("ops" in normalizeWorld({ meta: {}, nodes: [], ops: [{ pts: [] }] })));
  });
  it("补给线：缺省细，存档照存，掉头只改记号", () => {
    const w = mk([]);
    addOp(w, null, "supply", [[1, 1], [2, 2]]);
    assert.equal(w.ops![0].w, 2);
    w.ops![0].reverse = true;
    const back = normalizeWorld(JSON.parse(JSON.stringify(w)));
    assert.deepEqual(back.ops, w.ops, "kind 与 reverse 原样读回");
  });
});

describe("补给线的沿线小箭头", () => {
  const span = (t: { x: number }[]) => t.map(q => q.x), VIEW = { w: 400, h: 200 };
  it("两头各让一段、其间均匀，尖朝画线方向", () => {
    const t = supplyTicks([[0, 0], [100, 0], [300, 0]], VIEW);
    assert.ok(t.length >= 3);
    assert.ok(t[0].x >= 24 && t[t.length - 1].x <= 276, "不贴两头");
    const gaps = span(t).slice(1).map((x, i) => x - span(t)[i]);
    assert.ok(Math.max(...gaps) - Math.min(...gaps) < 1e-9, "间距相等");
    assert.ok(t.every(q => q.ux === 1 && q.uy === 0));
    const r = supplyTicks([[300, 0], [100, 0], [0, 0]], VIEW);
    assert.ok(r.every(q => q.ux === -1), "倒着画＝箭头倒过来");
  });
  it("短得放不下两头的也在正中给一个；退化的线不给", () => {
    assert.deepEqual(supplyTicks([[0, 0], [20, 0]], VIEW), [{ x: 10, y: 0, ux: 1, uy: 0 }]);
    assert.deepEqual(supplyTicks([[5, 5], [5, 5]], VIEW), []);
  });
  it("伸到屏外很远的线：只给看得见的，位置与从头数过来的一样", () => {
    const inside = (t: { x: number; y: number }[]) => t.filter(q => q.x >= 0 && q.x <= 400 && q.y >= 0 && q.y <= 200);
    for (const pts of [[[-1e6, 50], [1e6, 50]], [[-1e5, 30], [100, 30], [100, 150], [1e5, 150]], [[200, 1e6], [200, -10]]] as [number, number][][]) {
      const S = 2e6, got = supplyTicks(pts, VIEW), want = inside(supplyTicks(pts.map(p => [p[0] + S, p[1] + S]), { w: 2 * S, h: 2 * S }).map(q => ({ ...q, x: q.x - S, y: q.y - S })));   // 参照：整条线挪进装得下它的视口里数
      assert.ok(got.length < 40, `给了 ${got.length} 个`);
      const seen = inside(got);
      assert.ok(seen.length > 1);
      assert.equal(seen.length, want.length);
      seen.forEach((q, i) => assert.ok(Math.abs(want[i].x - q.x) < 1e-3 && Math.abs(want[i].y - q.y) < 1e-3, `${q.x},${q.y}`));
    }
  });
  it("攻势线的方向标、防线的齿、部队正面的占位：一端在天边也只走看得见的那截", () => {
    let calls = 0;
    const ctx = new Proxy({ globalAlpha: 1, measureText: () => ({ width: 20 }) } as Record<string, unknown>, { set: (t, k, v) => { t[k as string] = v; return true; },
      get: (t, k) => k in t ? t[k as string] : () => { if (++calls > 5000) throw new Error("沿整条线走"); } }) as unknown as CanvasRenderingContext2D;
    const c: Camera = { lon0: 0, lat0: 0, degPerPx: 0.0001, w: 400, h: 200, flat: true }, w = { meta: {}, nodes: [], edges: [], factions: [], units: [] } as unknown as World;
    for (const kind of ["attack", "defense", "supply"] as const) { calls = 0; drawOp(ctx, c, { kind, pts: [[-50, 0], [0.001, 0.001], [100, 0.002]] }, w); assert.ok(calls > 10, kind); }
    const meta: Meta = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 111, terrain: "plain", bbox: { lonMin: -1, lonMax: 1, latMin: -1, latMax: 1 } };
    const uw = { ...mk([U("x", 0, { frontKm: 1e6, depthKm: 1, track: [{ t: 0, lon: 0, lat: 0, facing: 0 }] })]), meta }, f = createLabelField();
    let claims = 0;
    const field = { free: f.free, tryPlace: f.tryPlace, claim: (r: Parameters<typeof f.claim>[0]) => { if (++claims > 5000) throw new Error("沿整条前沿线占位"); f.claim(r); } };
    calls = 0; drawUnits(ctx, c, meta, uw, 0, layoutUnits(c, meta, uw, 0), { labels: true, labelField: field });
    assert.ok(claims > 10);
    assert.equal(f.tryPlace({ x: 300, y: 53, w: 6, h: 4 }), false, "看得见的那截照样占着");
  });
  it("画出来的箭头尖朝画线方向，reverse 掉头", () => {
    /* 记下每个「起笔—尖—收笔」三点：箭头是开口折线，尖在中间那一点 */
    const tips = (op: Op): number[] => {
      const seq: [string, number, number][] = [];
      const ctx = new Proxy({} as Record<string | symbol, unknown>, {
        get: (t, k) => k in t ? t[k] : (...a: number[]) => { if (k === "moveTo" || k === "lineTo") seq.push([k, a[0], a[1]]); },
        set: (t, k, v) => { t[k] = v; return true; }
      }) as unknown as CanvasRenderingContext2D;
      const cam: Camera = { lon0: 0.15, lat0: 0, degPerPx: 0.001, w: 400, h: 200, flat: true };
      drawOp(ctx, cam, op, { meta: {}, nodes: [], edges: [], factions: [], units: [] } as unknown as World);
      const out: number[] = [];
      for (let i = 0; i + 2 < seq.length; i++) if (seq[i][0] === "moveTo" && seq[i + 1][0] === "lineTo" && seq[i + 2][0] === "lineTo" && seq[i + 3]?.[0] !== "lineTo")
        out.push(seq[i + 1][1] - (seq[i][1] + seq[i + 2][1]) / 2);
      return out;
    };
    const op: Op = { kind: "supply", pts: [[0, 0], [0.3, 0]] };
    const fwd = tips(op), rev = tips({ ...op, reverse: true });
    assert.ok(fwd.length > 0 && fwd.every(d => d > 0), "自西往东画：尖在东");
    assert.ok(rev.length === fwd.length && rev.every(d => d < 0), "掉头：尖在西");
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
