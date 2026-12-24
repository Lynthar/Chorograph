/* 只读时作战线悬浮框列什么：有的写出来，没填的不列；起止没填时说它什么时候显示。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { opFacts } from "../src/ui/opread.ts";
import type { Op, World, WorldNode } from "../src/core/types.ts";

const w = (tac: boolean): World => ({ meta: tac ? { mapKind: "tactical", worldModel: "flat" } : {}, factions: [{ id: "f", 名称: "甲国" }], nodes: [], edges: [], decor: [], units: [], terrainOverrides: [] }) as unknown as World;
const op = (o: object): Op => ({ kind: "defense", pts: [[0, 0], [1, 1]], ...o }) as Op;
const ev = { id: "e", 名称: "某役", type: "event", year: 30 } as unknown as WorldNode;

describe("只读时的作战线", () => {
  it("派系写名字，部队、标注、虚线、起止与所属事件逐条列", () => {
    assert.deepEqual(opFacts(w(false), op({ side: "f", troop: "近卫军", label: "南下", dash: true, since: 30, until: 32 }), ev),
      [["派系", "甲国"], ["部队", "近卫军"], ["标注", "南下"], ["线型", "虚线"], ["存在", "SE30–SE32（不含）"], ["事件", "某役"]]);
  });
  it("没填的不列；起止都空＝挂在事件上的只在那时显示，独立的一直显示", () => {
    assert.deepEqual(opFacts(w(false), op({}), ev), [["存在", "事件当年"], ["事件", "某役"]]);
    assert.deepEqual(opFacts(w(true), op({ side: null, troop: "", label: "" }), { ...ev, 名称: undefined } as WorldNode), [["存在", "事件当日"], ["事件", "e"]]);
    assert.deepEqual(opFacts(w(true), op({}), null), [["存在", "一直"]]);
  });
  it("派系已经不在了的，写它的编号", () => {
    assert.deepEqual(opFacts(w(true), op({ side: "gone" }), null)[0], ["派系", "gone"]);
  });
});
