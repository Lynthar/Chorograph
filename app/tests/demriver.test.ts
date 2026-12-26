/* 从高程推河：走谷底、不拉直线、内流盆到底为止、平地不出河、入海入湖出图各有收头 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { demRivers, flowSplit, type DemRiver, type RiverIn } from "../src/core/demriver.ts";

const C = 120, R = 90;
const make = (f: (c: number, r: number) => number, wet: (c: number, r: number) => number = () => 0, km = 0.1, cols = C, rows = R): RiverIn => {
  const z = new Float32Array(cols * rows), w = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { w[r * cols + c] = wet(c, r); z[r * cols + c] = w[r * cols + c] ? 0 : f(c, r); }
  return { cols, rows, z, wet: w, kmy: km, kmx: () => km, px: 8 };
};
const pts = (v: DemRiver): [number, number][] => v.W.map((_, k) => [v.P[2 * k], v.P[2 * k + 1]]);
const end = (v: DemRiver): [number, number] => pts(v)[v.W.length - 1];
const big = (rs: DemRiver[]): DemRiver => rs.reduce((a, b) => (Math.max(...b.W) > Math.max(...a.W) ? b : a));
/** 谷底线：弯着从东往西下 */
const bed = (c: number): number => 45 + 18 * Math.sin(c / 14);
const valley = (c: number, r: number): number => 200 + 2 * c + 6 * Math.abs(r - bed(c));

describe("从高程推河", () => {
  it("干流沿弯着的谷底走、越往下游越宽，画到图廓上", () => {
    const v = big(demRivers(make(valley), 20)), P = pts(v);
    for (const [x, y] of P) if (x > 1) assert.ok(Math.abs(y - bed(x)) < 2.5, `${x},${y}`);
    assert.ok(P[0][0] > 90 && end(v)[0] === -0.5, "从东头流到西边图廓");
    for (let k = 1; k < v.W.length; k++) assert.ok(v.W[k] >= v.W[k - 1]);
    assert.ok(v.W[v.W.length - 1] > v.W[0]);
  });
  it("谷里有一道坝（或被抹平的峡谷）：坝上游的河照样沿谷走，不在洼地里拉直线", () => {
    const v = big(demRivers(make((c, r) => valley(c, r) + (c >= 40 && c <= 41 ? 60 : 0)), 20));
    for (const [x, y] of pts(v)) if (x > 1) assert.ok(Math.abs(y - bed(x)) < 2.5, `${x},${y}`);
    assert.strictEqual(end(v)[0], -0.5);
  });
  it("深而大的封闭盆地：河到盆底为止；同样形状而浅的照样流出去", () => {
    const bowl = (deep: number) => make((c, r) => { const d = Math.hypot(c - 60, r - 45); return d < 38 ? 1000 + deep * (d / 38) ** 2 : 1000 + deep - 3 * (d - 38); });
    const near = (rs: DemRiver[]): number => rs.filter(v => Math.hypot(end(v)[0] - 60, end(v)[1] - 45) < 8).length;
    assert.ok(near(demRivers(bowl(400), 60)) >= 1);
    for (const v of demRivers(bowl(60), 60)) { const [x, y] = end(v), out = x < 0 || y < 0 || x > C - 1 || y > R - 1; assert.ok(out || demRivers(bowl(60), 60).some(u => u !== v && pts(u).some(p => Math.hypot(p[0] - x, p[1] - y) < 1.5)), `${x},${y}`); }
  });
  it("看不出坡的平地上不出河；同一块地旁边有山，山上来的河照画", () => {
    const noise = (c: number, r: number): number => 50 + 2 * Math.sin(c * 12.9 + r * 78.2) - 0.005 * c;
    assert.deepStrictEqual(demRivers(make(noise), 60), []);
    assert.ok(demRivers(make((c, r) => noise(c, r) + (c < 50 ? 8 * (50 - c) + 5 * Math.abs(r - 45) : 0)), 60).length > 0);
  });
  it("入海、入湖停在水格上，出湖口另起一条，宽接着湖里的汇水", () => {
    const g = make(valley, (c, r) => (c < 10 ? 1 : c >= 50 && c < 58 && Math.abs(r - bed(54)) < 8 ? 2 : 0)), rs = demRivers(g, 20);
    const at = (p: [number, number]): number => g.wet[Math.round(p[1]) * C + Math.round(p[0])];
    const down = big(rs), up = rs.find(v => at(end(v)) === 2 && pts(v)[0][0] > 90)!;
    assert.strictEqual(at(end(down)), 1);
    assert.strictEqual(at(pts(down)[0]), 2);
    assert.ok(up && down.W[0] >= up.W[up.W.length - 1]);
    for (const v of rs) for (const p of pts(v).slice(1, -1)) assert.strictEqual(at(p), 0);
  });
  it("要得越多河越多，粗的那几条还在；全是水、极小的图不出错", () => {
    const g = make((c, r) => valley(c, r) + 15 * Math.sin(r / 3) * Math.cos(c / 4)), n = [20, 100, 400].map(s => demRivers(g, s));
    assert.ok(n[0].length < n[1].length && n[1].length < n[2].length);
    assert.strictEqual(Math.max(...n[0].flatMap(v => v.W)), Math.max(...n[2].flatMap(v => v.W)));
    assert.deepStrictEqual(demRivers(make(valley, () => 1), 300), []);
    assert.deepStrictEqual(demRivers(make(() => 5, () => 0, 0.1, 1, 1), 300), []);
  });
  it("格数过了走水的上限就并格来走，河还落在原来的谷里", () => {
    assert.deepStrictEqual([flowSplit(2e6), flowSplit(5e5), flowSplit(6.5e6)], [1, 2, 1]);
    const k = 15, g = make((c, r) => valley(c / k, r / k), () => 0, 0.1 / k, C * k, R * k);
    for (const [x, y] of pts(big(demRivers(g, 20)))) if (x > k) assert.ok(Math.abs(y / k - bed(x / k)) < 2.5);
  });
});
