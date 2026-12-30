/* 派系名（render/factions.drawFactionLabels）：最后占位，放不下就不写 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { drawFactionLabels, type FactionLabel } from "../src/render/factions.ts";
import { createLabelField } from "../src/render/labels.ts";

/* 每字 15 px 宽；记下写了什么、写在哪 */
const pen = () => {
  const out: [string, number, number][] = [];
  const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? (s: string) => ({ width: 15 * [...s].length }) : (...a: unknown[]) => { if (k === "fillText") out.push(a as [string, number, number]); }), set: () => true });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, out };
};
const L = (id: string, x: number, y: number, half: number, name = id): FactionLabel => ({ f: { id, 名称: name }, x, y, box: [x - half, y - half, x + half, y + half], size: 4 * half * half });
const draw = (labels: FactionLabel[], prep?: (f: ReturnType<typeof createLabelField>, m: ReturnType<typeof createLabelField>) => void, sel?: string) => {
  const p = pen(), field = createLabelField(), marks = createLabelField();
  if (prep) prep(field, marks);
  drawFactionLabels(p.ctx, labels, field, marks, sel);
  return { out: p.out, field };
};

describe("派系名的避让", () => {
  it("没人占就写在疆域中心，写完把位置占住", () => {
    const { out, field } = draw([L("甲国", 200, 200, 80)]);
    assert.deepStrictEqual(out, [["甲国", 200, 200]]);
    assert.strictEqual(field.tryPlace({ x: 195, y: 190, w: 10, h: 10 }), false, "后来的标高点与等高线数字让开它");
  });
  it("中心被地名占了就在自己疆域里挪开；记号也不压", () => {
    const name = draw([L("甲国", 200, 200, 80)], f => f.claim({ x: 180, y: 190, w: 40, h: 15 })).out;
    assert.ok(name.length === 1 && name[0][2] !== 200, JSON.stringify(name));
    const mark = draw([L("甲国", 200, 200, 80)], (_f, m) => m.claim({ x: 193, y: 188, w: 14, h: 14 })).out;
    assert.ok(mark.length === 1 && (mark[0][1] !== 200 || mark[0][2] !== 200));
  });
  it("疆域里都占满了就不写，不写到别人那儿去；选中的照写", () => {
    const full = (f: ReturnType<typeof createLabelField>): void => f.claim({ x: 100, y: 100, w: 200, h: 200 });
    assert.deepStrictEqual(draw([L("甲国", 200, 200, 80)], full).out, []);
    assert.deepStrictEqual(draw([L("甲国", 200, 200, 80)], full, "甲国").out, [["甲国", 200, 200]]);
    assert.deepStrictEqual(draw([L("甲国", 200, 200, 18)], f => f.claim({ x: 190, y: 190, w: 20, h: 20 })).out, [], "挪一行就出了疆域");
  });
  it("派系说了名字不写在图上：不写也不占位，选中也一样", () => {
    const q = L("甲国", 200, 200, 80); q.f.noName = true;
    const { out, field } = draw([q], undefined, "甲国");
    assert.deepStrictEqual(out, []);
    assert.ok(field.tryPlace({ x: 195, y: 190, w: 10, h: 10 }));
  });
  it("疆域在屏上比名字还小就不写；只有一两个据点的照写", () => {
    assert.deepStrictEqual(draw([L("很长的国名", 200, 200, 10)]).out, []);
    assert.strictEqual(draw([{ ...L("很长的国名", 200, 200, 10), dots: true }]).out.length, 1);
  });
  it("两个挤在一处：大的留在中心，小的让；没有名字的不占位", () => {
    const { out } = draw([L("小国", 205, 200, 40), L("大国", 200, 200, 90), L("无名", 200, 200, 200, " ")]);
    assert.deepStrictEqual(out[0], ["大国", 200, 200]);
    assert.ok(out.length === 2 && out[1][0] === "小国" && Math.abs(out[1][2] - 200) >= 17);
  });
});
