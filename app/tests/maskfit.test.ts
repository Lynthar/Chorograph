/* 粗格掩膜搬到细网格（core/maskfit）：边界圆滑，每个粗格格心的归属不变，窄处不断 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fitMask, inMask } from "../src/core/maskfit.ts";

const K = 20;   // 一个粗格切成 20×20 个细格
const rng = (s: number) => (): number => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const grid = (rows: string[]): ((c: number, r: number) => boolean) => (c, r) => rows[Math.max(0, Math.min(rows.length - 1, r))][Math.max(0, Math.min(rows[0].length - 1, c))] === "#";
const fine = (on: (c: number, r: number) => boolean, C: number, R: number): Uint8Array => {
  const f = fitMask(on, 0, 0, C, R), out = new Uint8Array(C * K * R * K);
  for (let y = 0; y < R * K; y++) for (let x = 0; x < C * K; x++) out[y * C * K + x] = inMask(f, (x + 0.5) / K - 0.5, (y + 0.5) / K - 0.5) ? 1 : 0;
  return out;
};
/** 值为 v 的细格里，从 s 起四邻连得到 t 吗 */
const linked = (A: Uint8Array, W: number, v: number, s: number, t: number): boolean => {
  const seen = new Uint8Array(A.length), st = [s]; seen[s] = 1;
  while (st.length) { const i = st.pop()!; if (i === t) return true; for (const j of [i % W ? i - 1 : -1, (i + 1) % W ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < A.length && A[j] === v && !seen[j]) { seen[j] = 1; st.push(j); } }
  return false;
};
const mid = (c: number, r: number, C: number): number => (r * K + K / 2) * C * K + c * K + K / 2;

describe("core/maskfit：粗格掩膜的圆滑边界", () => {
  it("随机掩膜：每个粗格格心都留在原来那一侧（多窄都一样），窗外按边格延伸", () => {
    for (const p of [0.2, 0.5, 0.8]) {
      const rnd = rng(p * 100), C = 40, R = 30, L = Array.from({ length: C * R }, () => rnd() < p), f = fitMask((c, r) => L[r * C + c], 0, 0, C, R);
      for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) assert.strictEqual(inMask(f, c, r), L[r * C + c], `${p}：${c},${r}`);
    }
    const all = fitMask(() => true, 5, 5, 6, 6);
    assert.ok(inMask(all, -100, 3) && inMask(all, 7.3, 200));
  });
  it("一格宽的海峡（直的与拐弯的）不断，一格宽的陆桥不断，单格小岛还在", () => {
    const strait = ["########", "########", "......##", "#####.##", "#####...", "########", "########"], C = 8, on = grid(strait), A = fine(on, C, strait.length);
    assert.ok(linked(A, C * K, 0, mid(0, 2, C), mid(7, 4, C)), "海峡断了");
    const inv = fine((c, r) => !on(c, r), C, strait.length);
    assert.ok(linked(inv, C * K, 1, mid(0, 2, C), mid(7, 4, C)), "陆桥断了");
    const isle = fine((c, r) => c === 4 && r === 3, 9, 7), n = isle.reduce((a, b) => a + b, 0);
    assert.ok(n > 0.15 * K * K && n < 1.2 * K * K, `单格小岛剩 ${n} 细格`);
  });
  it("斜岸不再是直角台阶：沿格的长直段大半没了，陆地的面积几乎不变", () => {
    const C = 24, R = 24, on = (c: number, r: number): boolean => r < 6 + Math.floor(c / 2), A = fine(on, C, R), W = C * K;
    const runs = (g: (x: number, y: number) => number): number => { let long = 0, tot = 0; for (let y = 1; y < R * K; y++) for (let x = 0, n = 0; x <= W; x++) { if (x < W && g(x, y) !== g(x, y - 1)) n++; else { tot += n; if (n >= K * 0.75) long += n; n = 0; } } return long / tot; };
    const step = runs((x, y) => (on(Math.floor(x / K), Math.floor(y / K)) ? 1 : 0)), now = runs((x, y) => A[y * W + x]);
    assert.ok(step > 0.99 && now < 0.35, `直段占比 ${step.toFixed(2)} → ${now.toFixed(2)}`);
    let was = 0; for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (on(c, r)) was += K * K;
    assert.ok(Math.abs(A.reduce((a, b) => a + b, 0) / was - 1) < 0.02);
  });
});
