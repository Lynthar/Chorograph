/* 核对行军的纯逻辑（core/march）：在一张真建出来的小战术图上，用真行程账（unitLegs）判每一类问题各报不报。
   图是 22 km 见方的平原，中间两道南北向的水、北端连着：陆行从南口绕得过去，船从北端绕得过去。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { marchIssues, straightBlockedKm, type MarchIssue } from "../src/core/march.ts";
import { buildGridCells } from "../src/core/grid.ts";
import { kmPerDeg } from "../src/core/geo.ts";
import { unitLegs } from "../src/core/units.ts";
import { normalizeWorld } from "../src/core/world.ts";
import type { TrackPt, Unit } from "../src/core/types.ts";

const water: object[] = [], block = (lon: number, lat: number): void => { water.push({ lon, lat, t: "water", step: 0.0198 }); };   // 比 0.02 略窄：边不压在格线上，恰 20 格
for (let k = 0; k < 9; k++) { block(100.10, 30.03 + 0.02 * k); block(100.14, 30.03 + 0.02 * k); }   // 两道水：经 100.09–100.11 与 100.13–100.15，南端 30.02 以下是陆
block(100.12, 30.19);                                                                               // 北端把两道水连起来
const w = normalizeWorld({
  meta: { 名称: "试", worldModel: "flat", kmPerDeg: 111.19, terrain: "plain", mapKind: "tactical", gridN: 200, bbox: { lonMin: 100, lonMax: 100.2, latMin: 30, latMax: 30.2 } },
  terrainOverrides: water
});
const grid = buildGridCells(w.meta, w.terrainOverrides, 0), cellKm = grid.step * kmPerDeg(w.meta);
const pt = (t: number, lon: number, lat: number): TrackPt => ({ t, lon, lat });
const unit = (kind: string, track: TrackPt[], extra: object = {}): Unit => ({ id: kind, kind, track, ...(kind === "fleet" ? { speed: 35 } : kind === "airforce" ? { speed: 200 } : {}), ...extra }) as unknown as Unit;
const check = (u: Unit): MarchIssue[] => marchIssues(w.meta, grid, u, unitLegs(w.meta, grid, undefined, u), 24);
/** 「直线有 N km」里的 N 是不是二十格（两道水各二十格宽、中间的陆也是二十格） */
const twenty = (text: string): boolean => Math.abs(parseFloat(/直线有 ([\d.]+) km/.exec(text)![1]) - 20 * cellKm) < cellKm;
const kinds = (u: Unit): string[] => check(u).flatMap(q => q.faults.map(f => `${q.i}:${f.kind}`));

describe("核对行军：每类问题各报不报", () => {
  it("没填速度的水行与飞行：不判时间，走不通照报；填了任一处就照判", () => {
    const far = [pt(0, 100.05, 30.10), pt(0.001, 100.18, 30.10)], bare = (kind: string, track: TrackPt[]): Unit => unit(kind, track, { speed: undefined });
    assert.deepEqual(kinds(bare("airforce", far)), []);
    assert.deepEqual(kinds(bare("fleet", [pt(0, 100.10, 30.10), pt(0.001, 100.05, 30.10)])).filter(k => k.endsWith(":slow")), []);
    assert.ok(kinds(bare("fleet", [pt(0, 100.10, 30.10), pt(3, 100.05, 30.10)])).length > 0, "船开到陆上照报");
    assert.deepEqual(kinds(bare("airforce", [{ ...far[0], speed: 200 }, far[1]])), ["1:slow"]);
    const [L] = unitLegs(w.meta, grid, undefined, bare("airforce", far)); assert.deepEqual([L.need, L.ok], [null, true]);
  });
  it("对得上的行程一条不报", () => {
    assert.deepEqual(check(unit("army", [pt(0, 100.02, 30.05), pt(1, 100.06, 30.10), pt(2, 100.06, 30.18)])), []);
  });
  it("超速：写出里程、要多久、只有多久，不足一日按本历法的时", () => {
    const u = unit("army", [pt(0, 100.02, 30.02), pt(0.1, 100.02, 30.18)]);   // 约 18 km，只给 2.4 时
    const [q] = check(u), [L] = unitLegs(w.meta, grid, undefined, u);
    assert.deepEqual(kinds(u), ["1:slow"]);
    assert.deepEqual([q.uid, q.t0, q.t1], ["army", 0, 0.1]);
    assert.ok(q.faults[0].text.includes("只有 2.4时"), q.faults[0].text);
    assert.ok(q.faults[0].text.includes(`要 ${+(L.need! * 24).toFixed(1)}时`), q.faults[0].text);
    assert.ok(marchIssues(w.meta, grid, u, [L], 10)[0].faults[0].text.includes("只有 1时"), "十时制的一日按十时报");
  });
  it("超出一点点、一位小数看不出差别时多写一位", () => {
    const u = unit("army", [pt(0, 100.02, 30.05), pt(0.0629, 100.02, 30.10)]), text = check(u)[0].faults[0].text;   // 限时比要用的少约 1%
    const [, need, have] = /要 ([\d.]+)时，只有 ([\d.]+)时/.exec(text)!;
    assert.ok(+need > +have && +need - +have < 0.1, text);
  });
  it("两个航点同一时刻：只报这一条，不再报超速或直线；前后两段照常判", () => {
    assert.deepEqual(kinds(unit("army", [pt(0, 100.02, 30.05), pt(1, 100.05, 30.10), pt(1, 100.18, 30.10), pt(2, 100.18, 30.12)])), ["2:same"]);
  });
  it("陆行直线穿水：报水面上那几公里与绕行的里程", () => {
    const u = unit("army", [pt(0, 100.05, 30.10), pt(3, 100.12, 30.10)]);
    const [L] = unitLegs(w.meta, grid, undefined, u), text = check(u)[0].faults[0].text;
    assert.deepEqual(kinds(u), ["1:cross"]);
    assert.ok(L.km > 15, `账是绕南口走的，实得 ${L.km}`);
    assert.ok(twenty(text) && text.includes("在水面上"), text);
    assert.ok(text.includes(`绕行 ${Math.round(L.km)} km`), text);
  });
  it("水行直线穿陆：同样报，并说明沿河走的船也会这样报", () => {
    const u = unit("fleet", [pt(0, 100.10, 30.10), pt(3, 100.14, 30.10)]), text = check(u)[0].faults[0].text;
    assert.deepEqual(kinds(u), ["1:cross"]);
    assert.ok(twenty(text) && text.includes("绕行") && text.includes("河不在地形格里"), text);
  });
  it("船开到陆上：走不通、按直线记账；直线那条不再说绕行", () => {
    const u = unit("fleet", [pt(0, 100.10, 30.10), pt(3, 100.05, 30.10)]);
    assert.deepEqual(kinds(u), ["1:noroute", "1:cross"]);
    assert.ok(check(u)[0].faults.every(f => !f.text.includes("绕行") && !f.text.includes("寻路")));
  });
  it("飞行不看地形，照样判超速", () => {
    assert.deepEqual(kinds(unit("airforce", [pt(0, 100.05, 30.10), pt(1, 100.18, 30.10)])), []);
    assert.deepEqual(kinds(unit("airforce", [pt(0, 100.05, 30.10), pt(0.001, 100.18, 30.10)])), ["1:slow"]);
  });
  it("原地不动的一段没有路可走：船停在陆上也不报走不通", () => {
    assert.deepEqual(check(unit("fleet", [pt(0, 100.05, 30.10), pt(1, 100.05, 30.10)])), []);
  });
});

describe("直线压在走不了的格上的里程", () => {
  it("沿海与沼泽对陆行、水行都走得过去", () => {
    for (const t of ["coast", "marsh"]) {
      const g = buildGridCells(w.meta, [{ lon: 100.1, lat: 30.1, t, step: 0.1 }], 0), a = pt(0, 100.06, 30.1), b = pt(1, 100.14, 30.1);
      assert.equal(straightBlockedKm(w.meta, g, a, b, "land"), 0, t);
      assert.equal(straightBlockedKm(w.meta, g, a, b, "water"), 0, t);
    }
  });
  it("斜穿一道水，长度准到半格上下", () => {
    const a = pt(0, 100.06, 30.06), b = pt(1, 100.12, 30.14);   // 经向 0.06° 里有 0.02° 是水＝三分之一
    const full = Math.hypot(0.06, 0.08) * 111.19;
    assert.ok(Math.abs(straightBlockedKm(w.meta, grid, a, b, "land") - full / 3) < cellKm);
  });
  it("压着不到一格的不报", () => {
    const edge = 100.11;   // 水陆交界的格线
    const near = pt(0, edge - 0.5 * grid.step, 30.1), u = unit("army", [near, pt(1, edge + 10 * grid.step, 30.1)]);
    const km = straightBlockedKm(w.meta, grid, near, u.track[1], "land");
    assert.ok(km > 0 && km < cellKm, `起点压着半格水，实得 ${km}`);
    assert.deepEqual(check(u), []);
  });
  it("坏档的航点在天边：不取上亿个样", () => {
    const t0 = performance.now();
    straightBlockedKm(w.meta, grid, pt(0, 100.05, 30.1), pt(1, 1e9, 30.1), "land");
    assert.ok(performance.now() - t0 < 500);
  });
});
