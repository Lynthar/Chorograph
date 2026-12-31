/* 部队表单旁的「此刻」与动向各格的收与不收（ui/unitnow），以及改航点时刻（editops.setUnitWaypointTime） */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { setUnitWaypointTime } from "../src/app/editops.ts";
import { normalizeWorld } from "../src/core/world.ts";
import type { Unit } from "../src/core/types.ts";
import { inheritPh, trackNumIssue, unitNow, unitNowLine } from "../src/ui/unitnow.ts";

const U = (o: object = {}, track: object[] = [{ t: 0, lon: 100, lat: 30 }, { t: 10, lon: 100.1, lat: 30 }, { t: 20, lon: 100.1, lat: 30 }]): Unit =>
  normalizeWorld({ meta: { mapKind: "tactical" }, nodes: [], factions: [{ id: "a" }, { id: "b" }], edges: [], units: [{ id: "u", kind: "army", faction: "a", strength: 5000, morale: 70, track, ...o }] } as never).units[0];
const nm = (id: string): string => "派系" + id;

describe("部队表单：此刻与出场时", () => {
  it("动向里没改过＝一格都不出；改过的只出改过的那几格，按时刻取", () => {
    const u = U();
    assert.deepEqual(unitNow(u, 15, nm), {});
    Object.assign(u.track[1], { strength: 3200, morale: 0, faction: "b", org: "", speed: 45 });
    Object.assign(u, { org: "第 1 军" });
    assert.deepEqual(unitNow(u, 5, nm), {});
    assert.deepEqual(unitNow(u, 15, nm), { strength: "3200", morale: "0", faction: "派系b", org: "没有上级", speed: "45 km/日" });
  });
  it("阵形与各圈：明写成没有的也说出来；只改纵深只说纵深；没入场＝不出", () => {
    const u = U({ frontKm: 2, range: 0, vision: 8 });
    Object.assign(u.track[0], { depthKm: 1, vision: 0 });
    assert.deepEqual(unitNow(u, 1, nm), { depthKm: "纵深 1 km", vision: "没有视野" });
    Object.assign(u.track[1], { frontKm: 0 });
    assert.equal(unitNow(u, 12, nm).frontKm, "收起阵形"); assert.ok(!("depthKm" in unitNow(u, 12, nm)));
    assert.deepEqual(unitNow(u, -1, nm), {});
  });
  it("一行摘要：兵力、士气、状态；停着又没设状态＝驻止；没入场＝null", () => {
    const u = U();
    assert.equal(unitNowLine(u, 5), "兵力 5000 · 士气 70 · 行进");
    Object.assign(u.track[2], { st: "rout", strength: 900 });
    assert.equal(unitNowLine(u, 12), "兵力 5000 · 士气 70 · 驻止");
    assert.equal(unitNowLine(u, 25), "兵力 900 · 士气 70 · 溃退");
    assert.equal(unitNowLine(u, -3), null);
  });
});

describe("动向各格：收什么、留空写什么", () => {
  it("合法的与留空的收；打不进数、负数、不足一人的都不收并说得出为什么", () => {
    for (const [k, v] of [["strength", "1200"], ["strength", "0.6"], ["speed", "0.5"], ["morale", "0"], ["altM", "0"], ["range", "0"], ["speed", " "]] as const) assert.equal(trackNumIssue(k, v, false), null, k + v);
    assert.equal(trackNumIssue("speed", "", true), "不是数值");
    assert.equal(trackNumIssue("speed", "0", false), "须为正数"); assert.equal(trackNumIssue("speed", "-3", false), "须为正数");
    assert.equal(trackNumIssue("strength", "0.4", false), "不足一人"); assert.equal(trackNumIssue("strength", "-200", false), "须为正数");
    for (const k of ["morale", "altM", "frontKm", "range"] as const) assert.equal(trackNumIssue(k, "-1", false), "不能是负数");
  });
  it("占位符：沿用什么；没有可沿用的也写「沿用」", () => {
    assert.deepEqual([inheritPh(5000), inheritPh(0), inheritPh("第 1 军"), inheritPh(""), inheritPh(null)], ["沿用 5000", "沿用 0", "沿用 第 1 军", "沿用", "沿用"]);
  });
});

describe("改航点时刻", () => {
  const w = () => ({ meta: { mapKind: "tactical", calendar: { kind: "earth" } }, factions: [], nodes: [], edges: [], units: [U()] }) as never as Parameters<typeof setUnitWaypointTime>[0];
  it("改完仍按时刻排，别的键跟着走", () => {
    const x = w(), tr = x.units[0].track;
    Object.assign(tr[0], { strength: 700 });
    assert.equal(setUnitWaypointTime(x, "u", 0, 14.5), true);
    assert.deepEqual(x.units[0].track.map(q => [q.t, q.strength ?? null]), [[10, null], [14.5, 700], [20, null]]);
  });
  it("那一刻已有别的航点（显示出来是同一分钟就算）、没有这一行、不是数：不改并返回 false", () => {
    const x = w(), was = JSON.stringify(x.units);
    assert.equal(setUnitWaypointTime(x, "u", 0, 10), false); assert.equal(setUnitWaypointTime(x, "u", 0, 10 + 1e-5), false);
    assert.equal(setUnitWaypointTime(x, "u", 7, 3), false); assert.equal(setUnitWaypointTime(x, "没有", 0, 3), false); assert.equal(setUnitWaypointTime(x, "u", 0, NaN), false);
    assert.equal(JSON.stringify(x.units), was);
  });
});
