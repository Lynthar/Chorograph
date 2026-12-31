/* 增量合成只重算变了的那片（core/elev 的 deltaOf 带 aux → applyDelta）：一串编辑里每一步都拿「不带 aux 的整窗合成」当神谕逐位比 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyDelta, deltaOf, type ElevField, type FieldGeom, type Surface } from "../src/core/elev.ts";
import { plusDelta } from "./fixtures/plusdelta.ts";

const COLS = 24, ROWS = 18, N = COLS * ROWS;
const GEOM: FieldGeom = { bb: { lonMin: 100, lonMax: 100 + COLS, latMin: 30, latMax: 30 + ROWS }, step: 1, cols: COLS, rows: ROWS };
let seed = 20261128;
const rnd = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const ri = (n: number): number => Math.floor(rnd() * n);
/** 细场：整幅（k 倍）或其中一块（块的原点落在细格网上） */
function fineOf(k: number, sub?: [number, number, number, number]): ElevField {
  const [c0, r0, c1, r1] = sub ?? [0, 0, COLS, ROWS], cols = (c1 - c0) * k, rows = (r1 - r0) * k, data = new Float32Array(cols * rows);
  for (let i = 0; i < data.length; i++) data[i] = rnd() * 1.4 - 0.4;
  return { bb: { lonMin: 100 + c0, latMin: 30 + r0, lonMax: 100 + c1, latMax: 30 + r1 }, step: 1 / k, cols, rows, data, eroded: true };
}
const bits = (a: Float32Array): Buffer => Buffer.from(a.buffer, a.byteOffset, a.byteLength);

/** 粗格这一侧的全部输入；step() 随机改其中几样，改到的一律换新数组（约定：数组不原地改） */
interface Coarse { now: Float32Array; drop: Float32Array | null; cells: string[][]; sf: Surface | null }
const NO_WATERS = { lab: new Int32Array(N).fill(-1), sea: new Uint8Array(0), by: new Uint8Array(0), surf: new Float32Array(0) };
const TYPES = ["plain", "hill", "mountain", "water", "plain/marsh", "coast"];
function start(base: Float32Array): Coarse {
  return { now: base.slice(), drop: null, cells: Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => TYPES[ri(3)])), sf: null };
}
function step(s: Coarse, base: Float32Array, kind: number): Coarse {
  const c0 = ri(COLS), r0 = ri(ROWS), w = 1 + ri(5), h = 1 + ri(4);
  const each = (fn: (i: number, r: number, c: number) => void): void => { for (let r = r0; r < Math.min(ROWS, r0 + h); r++) for (let c = c0; c < Math.min(COLS, c0 + w); c++) fn(r * COLS + c, r, c); };
  const out: Coarse = { ...s };
  if (kind === 0) { out.now = s.now.slice(); each(i => { out.now[i] += rnd() - 0.5; }); }                       // 高程笔：只动粗格场
  else if (kind === 1) { out.now = s.now.slice(); each(i => { out.now[i] = base[i]; }); }                        // 擦回去：窗会缩
  else if (kind === 2) { out.cells = s.cells.map(r => r.slice()); each((_, r, c) => { out.cells[r][c] = TYPES[ri(TYPES.length)]; }); }   // 地貌笔：格类型（含水）
  else if (kind === 3) { const d = out.drop = s.drop ? s.drop.slice() : new Float32Array(N); each(i => { d[i] = rnd() < 0.3 ? 0 : rnd(); }); }
  else if (kind === 4) out.drop = null;
  else if (kind === 5) {                                                                                         // 涂低：地板下移，连同水面
    const low = s.sf && s.sf.low ? s.sf.low.slice() : new Float32Array(N), wsurf = s.sf ? s.sf.wsurf.slice() : new Float32Array(N);
    each(i => { low[i] = -rnd(); wsurf[i] = rnd() * 0.2 - 0.1; });
    out.now = s.now.slice(); each(i => { out.now[i] -= 0.5; });
    out.sf = { field: out.now, wsurf, low, bodies: NO_WATERS };
  } else if (kind === 6) out.sf = null;
  else if (kind === 9) { if (s.sf) { const wsurf = s.sf.wsurf.slice(); each(i => { wsurf[i] += 0.05; }); out.sf = { ...s.sf, wsurf }; } }   // 湖面升降：只有水面那份换了
  else if (kind === 7) out.now = base.slice();                                                                   // 全擦掉：没有增量
  else { out.now = s.now.slice(); out.now[ri(N)] += 0.3; out.now[ri(N)] -= 0.3; }                                // 相隔很远的两格：窗撑到整幅
  return out;
}
/** 神谕：不带 aux，整个补丁窗重算 */
function oracle(fine: ElevField, base: Float32Array, s: Coarse, free: Uint8Array | null): Float32Array {
  const d = deltaOf(base, s.now, GEOM, s.drop);
  return d ? applyDelta(fine, d, s.now, GEOM, s.cells, free, s.sf).data : fine.data;
}

describe("增量合成只重算变了的那片（core/elev.deltaOf 带 aux）", () => {
  for (const k of [1, 2, 3]) it(`一串随机编辑，整幅细场 ${k} 倍：每一步与整窗重算逐位相同`, () => {
    const base = Float32Array.from({ length: N }, () => rnd()), fine = fineOf(k), keep = fine.data.slice();
    const free = k === 2 ? Uint8Array.from({ length: N }, () => +(rnd() < 0.1)) : null;
    let s = start(base);
    for (let n = 0; n < 160; n++) {
      s = step(s, base, ri(10));
      const got = plusDelta(fine, base, s.now, GEOM, s.cells, free, s.drop, s.sf);
      assert.ok(bits(got.data).equals(bits(oracle(fine, base, s, free))), `第 ${n} 步对不上`);
    }
    assert.ok(bits(fine.data).equals(bits(keep)), "细场本身不许被改");
  });

  it("高处的湖：岸里一格的地面大降，岸格上的细格不被带到湖面以下显示成水", () => {
    const L = 0.5, i = (c: number): number => 9 * COLS + c, cells = Array.from({ length: ROWS }, () => new Array<string>(COLS).fill("mountain")); cells[9][10] = "water";
    const base = new Float32Array(N).fill(0.6), now = base.slice(), fine = fineOf(4), wsurf = new Float32Array(N); fine.data.fill(0.55);
    now[i(12)] = 0.05; for (const c of [9, 10, 11]) wsurf[i(c)] = L;
    const got = plusDelta(fine, base, now, GEOM, cells, null, null, { field: now, wsurf, low: null, bodies: NO_WATERS }).data, at = (c: number): number => Math.min(...Array.from({ length: 16 }, (_, q) => got[(9 * 4 + (q >> 2)) * fine.cols + c * 4 + q % 4]));
    assert.ok(at(11) >= L - 0.02 && at(12) < 0.3, `岸格最低 ${at(11)}，降下去的那格 ${at(12)}`);
  });
  it("工作档、精修与一块共用一份粗格输入：各自接着自己的上一回", () => {
    const base = Float32Array.from({ length: N }, () => rnd()), fields = [fineOf(1), fineOf(3), fineOf(2, [6, 4, 14, 12]), fineOf(2, [0, 0, 8, 8])];
    let s = start(base);
    for (let n = 0; n < 120; n++) {
      s = step(s, base, ri(10));
      const d = deltaOf(base, s.now, GEOM, s.drop, { cells: s.cells, free: null, sf: s.sf });
      assert.strictEqual(deltaOf(base, s.now, GEOM, s.drop, { cells: s.cells, free: null, sf: s.sf }), d, "同一批数组再问一次＝同一份");
      /* 第三张场隔几步才合成一回（块滚出视野又回来）：它的上一回接不上这一份，照样要对 */
      fields.forEach((f, j) => {
        if (j === 3 && n % 4) return;
        const got = d ? applyDelta(f, d, s.now, GEOM, s.cells, null, s.sf).data : f.data;
        assert.ok(bits(got).equals(bits(oracle(f, base, s, null))), `第 ${n} 步第 ${j} 张场对不上`);
      });
    }
  });

  it("两份粗格几何、两个 base 轮着配同一张细场：接不上的不拿来当上一回", () => {
    const b0 = Float32Array.from({ length: N }, () => rnd()), b1 = b0.map((v, i) => (i % COLS > 8 && i % COLS < 15 ? v + 0.5 : v));   // 第二个 base 只有中间几列不同
    const bases = [b0, b1], fine = fineOf(2);
    const geoms: FieldGeom[] = [GEOM, { ...GEOM, bb: { ...GEOM.bb, lonMin: GEOM.bb.lonMin - 1, lonMax: GEOM.bb.lonMax - 1 } }];
    const st = bases.map(b => start(b));
    for (let n = 0; n < 160; n++) {
      const j = ri(2), g = geoms[n % 3 ? 0 : 1];
      st[j] = n % 4 === 1 ? { ...st[1 - j] } : step(st[j], bases[j], ri(10));   // 隔几步两个 base 用同一批输入数组：增量不同，上一份不能通用
      const s = st[j], d0 = deltaOf(bases[j], s.now, g, s.drop), want = d0 ? applyDelta(fine, d0, s.now, g, s.cells, null, s.sf).data : fine.data;
      assert.ok(bits(plusDelta(fine, bases[j], s.now, g, s.cells, null, s.drop, s.sf).data).equals(bits(want)), `第 ${n} 步对不上`);
    }
  });

  it("输入一格没变：交出的就是上一回那个数组（渲染端按引用认，不重传）", () => {
    const base = new Float32Array(N), fine = fineOf(2), s = step(start(base), base, 0);
    const a = plusDelta(fine, base, s.now, GEOM, s.cells, null, s.drop, s.sf);
    assert.notStrictEqual(a.data, fine.data);
    assert.strictEqual(plusDelta(fine, base, s.now, GEOM, s.cells, null, s.drop, s.sf).data, a.data, "同一批数组");
    assert.strictEqual(plusDelta(fine, base, s.now.slice(), GEOM, s.cells.map(r => r.slice()), null, s.drop, s.sf).data, a.data, "内容相同的另一批数组");
  });

  it("合成时传的格类型与 deltaOf 记下的不是同一份：不走增量，结果照样对", () => {
    const base = Float32Array.from({ length: N }, () => rnd()), fine = fineOf(2);
    let s = start(base);
    for (let n = 0; n < 60; n++) {
      s = step(s, base, ri(10));
      const d = deltaOf(base, s.now, GEOM, s.drop, { cells: s.cells, free: null, sf: s.sf });
      if (!d) continue;
      const cells = n % 2 ? s.cells : s.cells.map(r => r.map(() => "water"));   // 隔一步传一份别的：这一步不许拿去当下一步的「上一回」
      const want = applyDelta(fine, deltaOf(base, s.now, GEOM, s.drop)!, s.now, GEOM, cells, null, s.sf).data;
      assert.ok(bits(applyDelta(fine, d, s.now, GEOM, cells, null, s.sf).data).equals(bits(want)), `第 ${n} 步对不上`);
    }
  });
});
