/* 几个圈并成一条外轮廓（render/ringunion）：量的是画出来的线有多长、落在哪，不管它分成几段。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { unionOutline as outline, type Reach } from "../src/render/ringunion.ts";
import { maskCoverage, maskOutline } from "../src/render/maskraster.ts";
import type { Pt } from "../src/core/geometry.ts";

const unionOutline = (rs: Reach[]): Pt[][] => outline(rs, 400, 300);
const disc = (cx: number, cy: number, r: number): Reach => ({ cx, cy, rx: r, ry: r });
/** 半径 60 px 的圈，掩膜 40×40 格、每格 3 px；on(x, y)＝离圆心多少像素的地方够得着 */
function masked(cx: number, cy: number, on: (x: number, y: number) => boolean): Reach {
  const N = 40, vis = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) vis[r * N + c] = +on((c + 0.5) * 3 - 60, 60 - (r + 0.5) * 3);   // 掩膜行 0 在南
  const cv = maskCoverage({ bb: { lonMin: 0, lonMax: 1, latMin: 0, latMax: 1 }, cols: N, rows: N, vis, nVis: vis.reduce((a, b) => a + b, 0), nIn: N * N, eyeOff: 0 }, 1);
  const rings = maskOutline(cv).map(p => { const q: Pt[] = []; for (let i = 0; i < p.length; i += 2) q.push([p[i], p[i + 1]]); return q; });
  return { ...disc(cx, cy, 60), mask: { cv, rings, box: [cx - 60, cy - 60, cx + 60, cy + 60] } };
}
const len = (ls: Pt[][]): number => ls.reduce((s, p) => s + p.slice(1).reduce((t, q, i) => t + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0), 0);
const near = (got: number, want: number, tol: number, why: string): void => assert.ok(Math.abs(got - want) <= tol, `${why}：${got.toFixed(1)}，该是 ${want.toFixed(1)}`);

describe("几个圈并成一条外轮廓", () => {
  it("单独一个整圆：一整圈，首尾相接", () => {
    const o = unionOutline([disc(100, 100, 50)]);
    assert.equal(o.length, 1);
    near(len(o), 100 * Math.PI, 2, "圆周");
    assert.ok(Math.hypot(o[0][0][0] - o[0].at(-1)![0], o[0][0][1] - o[0].at(-1)![1]) < 1e-9);
  });
  it("两圈相交：盖在对方里头的两段弧不画；不挨着的各画各的；整个在别人里头的不画", () => {
    const cross = unionOutline([disc(100, 100, 50), disc(150, 100, 50)]);
    near(len(cross), 2 * 50 * (2 * Math.PI - 2 * Math.acos(0.5)), 14, "并起来的外缘");
    for (const [x, y] of cross.flat()) assert.ok(Math.hypot(x - 100, y - 100) > 47 && Math.hypot(x - 150, y - 100) > 47, `(${x}, ${y}) 在圈里头`);
    near(len(unionOutline([disc(100, 100, 50), disc(300, 100, 50)])), 200 * Math.PI, 4, "两个圆周");
    near(len(unionOutline([disc(100, 100, 50), disc(110, 100, 20)])), 100 * Math.PI, 2, "只剩大圈");
  });
  it("两支在同一处、半径也一样：照画一圈，不会互相当成盖住了", () => {
    const o = unionOutline([disc(100, 100, 50), disc(100, 100, 50)]);
    near(len(o), 200 * Math.PI, 4, "两遍同一圈");
  });
  it("地形挡掉一半：轮廓＝半个圆周加那条界；另一支够得着那一半，界就没了", () => {
    const west = masked(100, 100, x => x < 0), half = unionOutline([west]);
    near(len(half), 60 * Math.PI + 120, 16, "半圆加直径");
    for (const [x] of half.flat()) assert.ok(x < 103, `x=${x} 画到够不着的那一半去了`);
    near(len(unionOutline([west, masked(100, 100, x => x > -6)])), 120 * Math.PI, 26, "合起来是一整圈");
  });
  it("一格放成好几个像素时轮廓不断：画出来的与掩膜的环一样长", () => {
    const blob = masked(100, 100, (x, y) => Math.hypot(x, y) < 30);
    const o = unionOutline([blob]);
    assert.equal(o.length, 1, "断成几截了");
    near(len(o), len(blob.mask!.rings.map(r => r.map(([x, y]): Pt => [x * 3, y * 3]))), 0.5, "整条环");
  });
  it("碎屑不画：坡后一小条死角", () => {
    const whole = len(unionOutline([masked(100, 100, () => true)]));
    near(len(unionOutline([masked(100, 100, (x, y) => !(Math.abs(x) < 20 && y > 0 && y < 6))])), whole, 0.5, "窄条");
    assert.ok(len(unionOutline([masked(100, 100, (x, y) => !(Math.abs(x) < 20 && Math.abs(y) < 20))])) > whole + 100, "对照：够大的死角照画");
  });
  it("放得极大：只走屏上看得见的那截，几百万像素的圈也不卡", () => {
    for (const R of [1e4, 1e7, 1e12, 1e20, Infinity]) {
      const o = outline([disc(200 - R, 150, R), disc(3 * R, 150, R / 2)], 400, 300);
      assert.ok(o.flat().length < 2000, `R=${R} 出了 ${o.flat().length} 个点`);
      if (R <= 1e7) near(len(o.map(p => p.filter(([, y]) => y > 0 && y < 300))), 300, 12, `R=${R} 竖穿屏幕的那条边`);
    }
  });
  it("一个都没有＝空", () => assert.deepEqual(unionOutline([]), []));
});
