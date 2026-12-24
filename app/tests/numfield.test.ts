/* 数值框离焦即钳（ui/numfield）：写回框里的值与告诉用户的话。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { snapNumInput } from "../src/ui/numfield.ts";

describe("数值框离焦即钳", () => {
  const run = (value: string, badInput = false): [string, string] => {
    const el = { value, validity: { badInput } };
    return [snapNumInput(el, 100, 500000, 6371, "星球半径", " km"), el.value];
  };
  it("范围内的照收、不出声", () => assert.deepStrictEqual(run("3390"), ["", "3390"]));
  it("越界钳到边上，报原值与实得值", () => {
    assert.deepStrictEqual(run("5"), ["星球半径 5 km 超出 100~500000 km，已钳到 100 km", "100"]);
    assert.deepStrictEqual(run("9e9"), ["星球半径 9000000000 km 超出 100~500000 km，已钳到 500000 km", "500000"]);
  });
  it("留空或打了不是数字的，回到缺省并说出来", () => {
    const back = ["星球半径只收数字，已回到 6371 km", "6371"];
    assert.deepStrictEqual(run(""), back);
    assert.deepStrictEqual(run("", true), back);
  });
});
