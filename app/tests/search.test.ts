/* 顶栏搜索：搜得到什么、选中之后飞到哪、时间轴拨到哪。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { landing, searchAll } from "../src/ui/search.ts";
import type { World } from "../src/core/types.ts";

const w = {
  meta: {}, decor: [], terrainOverrides: [],
  nodes: [{ id: "a", type: "city", 名称: "甲城", lon: 10, lat: 20 }, { id: "b", type: "city", 名称: "乙城", lon: 14, lat: 24, since: 50 },
    { id: "e", type: "event", 名称: "甲水之战", year: 30, lon: 11, lat: 21 }, { id: "o", type: "city", 名称: "故都", lon: 1, lat: 1, until: 20 }],
  factions: [{ id: "f", 名称: "甲国", since: 60 }],
  edges: [{ type: "river", 名称: "甲水", pts: [[0, 0], [1, 0], [10, 0]] }, { type: "road", 名称: "甲道", from: "a", to: "b", since: 70 }, { id: "cut", type: "road", 名称: "断头路", from: "a", to: "没了" },
    { type: "wall", 名称: "甲墙", pts: [[5, 5], [5, 5]] }]
} as unknown as World;
const hit = (q: string, i = 0) => searchAll(w, q)[i];

describe("搜索", () => {
  it("地点、派系、连线都按名字搜；搜不到是空的", () => {
    assert.deepEqual(searchAll(w, "甲").map(r => r.label), ["甲城", "甲水之战", "甲国", "甲水", "甲道", "甲墙"]);
    assert.deepEqual(searchAll(w, "不存在"), []);
    assert.deepEqual(searchAll(w, "  "), []);
  });
  it("自由折线飞到沿线正中，不是哪个顶点；连两地的飞到两端之间", () => {
    assert.deepEqual(landing(w, hit("甲水", 1), 0).fly, { lon: 5, lat: 0 });
    assert.deepEqual(landing(w, hit("甲道"), 80).fly, { lon: 12, lat: 22 });
    assert.deepEqual(landing(w, hit("甲墙"), 0).fly, { lon: 5, lat: 5 }, "整条线缩成一点也有落点");
  });
  it("跨 180° 的线飞到画着的那一段正中，不是地球背面；平面图照经度直着算", () => {
    const over = (worldModel: string) => ({ ...w, meta: { worldModel }, nodes: [{ id: "a", type: "city", 名称: "东", lon: 170, lat: 0 }, { id: "b", type: "city", 名称: "西", lon: -178, lat: 4 }],
      edges: [{ id: "r", type: "road", 名称: "跨线道", from: "a", to: "b" }, { id: "s", type: "river", 名称: "跨线河", pts: [[178, 10], [-178, 10], [-170, 10]] }] }) as unknown as World;
    const fly = (m: string, q: string) => { const x = over(m); return landing(x, searchAll(x, q)[0], 0).fly; };
    assert.deepEqual([fly("sphere", "跨线道"), fly("sphere", "跨线河")], [{ lon: 176, lat: 2 }, { lon: -176, lat: 10 }]);
    assert.deepEqual(fly("flat", "跨线道"), { lon: -4, lat: 2 });
  });
  it("找不着端点的连线不飞，照样选中", () => {
    const l = landing(w, hit("断头路"), 0);
    assert.deepEqual([l.fly, l.sel], [undefined, { kind: "edge", id: "cut" }]);
  });
  it("这一刻不在场的，时间轴拨到它在的时候；在场的不动；事件跳到那一年", () => {
    assert.equal(landing(w, hit("乙城"), 0).year, 50);
    assert.equal(landing(w, hit("故都"), 100).year, 19, "止不含，退一刻");
    assert.equal(landing(w, hit("甲道"), 0).year, 70);
    assert.equal(landing(w, hit("甲国"), 0).year, 60);
    assert.equal(landing(w, hit("甲城"), 0).year, undefined);
    assert.equal(landing(w, hit("甲水之战"), 0).year, 30);
  });
});
