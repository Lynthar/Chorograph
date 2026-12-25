/* 导入高程建的战略图上造山：山形怎么解（core/raise）、怎么写成涂改又擦得回去（app/editops）、点「应用」的一趟（shell/raise） */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { batch } from "@preact/signals-core";
import { raiseField, type RaiseIn } from "../src/core/raise.ts";
import { applyRaise, paintTerrainPath, paintUpliftPath, raiseInput, setErodeMode, wipeHeightPath } from "../src/app/editops.ts";
import { modeSig, raiseReqSig, raisingSig, toastSig, upliftModeOf, worldSig, yearSig } from "../src/app/state.ts";
import { wireRaise } from "../src/shell/raise.ts";
import { buildGridCells, gridGeom, type Grid } from "../src/core/grid.ts";
import { aimOn, buildSurface, elevUnitM, raiseOn, upliftOn } from "../src/core/elev.ts";
import { erodeBasis } from "../src/core/erode.ts";
import { packSnap, snapBase, snapField, snapFillBase } from "../src/core/snap.ts";
import { terrainProps } from "../src/core/constants.ts";
import { brushNominalKm } from "../src/core/brush.ts";
import { handleRouteMsg } from "../src/worker/routeProto.ts";
import type { Meta, World } from "../src/core/types.ts";
import type { ShellCtx } from "../src/shell/ctx.ts";

const C = 90, R = 60, NN = C * R;
/** 平地 200 米的一张网格；on(列, 行)＝涂了多高的目标 */
const flat = (on: (c: number, r: number) => number, extra: Partial<RaiseIn> = {}): RaiseIn => ({
  cols: C, rows: R, kmy: 10, kmx: new Float32Array(R).fill(10), wrap: false, z: new Float32Array(NN).fill(200), fixed: new Uint8Array(NN), river: new Uint8Array(NN),
  peak: Float32Array.from({ length: NN }, (_, i) => on(i % C, (i / C) | 0)), ...extra });
const band = (c: number, r: number): number => (c >= 10 && c < 80 && Math.abs(r - 30) <= 12 ? 4000 : 0);
const top = (inp: RaiseIn, dz: Float32Array, at: (c: number, r: number) => boolean = () => true): number => { let m = -Infinity; for (let i = 0; i < dz.length; i++) if (at(i % inp.cols, (i / inp.cols) | 0)) m = Math.max(m, inp.z[i] + dz[i]); return m; };

describe("core/raise：一片涂抹区长成一座山", () => {
  it("最高处恰到目标，没涂的格一米不动，山脊两侧有谷；同样的输入解出同一座山", () => {
    const inp = flat(band), a = raiseField(inp);
    assert.ok(Math.abs(top(inp, a.dz) - 4000) < 0.01 && a.areas.length === 1 && a.areas[0].wide >= 23, JSON.stringify(a.areas));
    for (let i = 0; i < NN; i++) if (!inp.peak[i]) assert.strictEqual(a.dz[i], 0); else assert.ok(a.dz[i] >= 0 && inp.z[i] + a.dz[i] <= 4000.01);
    let valleys = 0;   // 半坡上沿山脊走，两边都高出 100 米以上的低处
    for (let c = 14; c < 76; c++) { const h = (x: number): number => a.dz[24 * C + x]; if (h(c) < Math.max(h(c - 2), h(c - 4), h(c - 1)) - 100 && h(c) < Math.max(h(c + 2), h(c + 4), h(c + 1)) - 100) valleys++; }
    assert.ok(valleys >= 3, `只有 ${valleys} 处谷`);
    assert.deepStrictEqual(raiseField(flat(band)).dz, a.dz);
  });
  it("水面与岸、已有的河不抬；河不算山脚：河两岸照样是高山", () => {
    const river = Uint8Array.from({ length: NN }, (_, i) => (i % C === 45 ? 1 : 0)), fixed = Uint8Array.from({ length: NN }, (_, i) => (Math.abs(i % C - 25) < 3 && Math.abs(((i / C) | 0) - 30) < 3 ? 1 : 0));
    const inp = flat(band, { river, fixed }), { dz, areas } = raiseField(inp);
    for (let i = 0; i < NN; i++) if (river[i] || fixed[i]) assert.strictEqual(dz[i], 0);
    assert.strictEqual(areas.length, 1);
    assert.ok(top(inp, dz, c => Math.abs(c - 45) <= 5) > 1500, "河边五格之内就有山");
  });
  it("涂到现成的高山上：那里不动，别处照样长到目标", () => {
    const z = Float32Array.from({ length: NN }, (_, i) => (i % C < 30 ? 6000 : 200)), inp = flat(band, { z }), { dz } = raiseField(inp);
    for (let i = 0; i < NN; i++) if (z[i] === 6000) assert.strictEqual(dz[i], 0);
    assert.ok(Math.abs(top(inp, dz, c => c >= 30) - 4000) < 0.01);
    assert.strictEqual(raiseField(flat(band, { z: new Float32Array(NN).fill(5000) })).areas.length, 0, "整片都比目标高＝没有东西可长");
  });
  it("宽头后面拖着窄尾巴，尾巴也长得起来；两片互不相干、各到各的目标", () => {
    const tail = flat((c, r) => (Math.hypot(c - 22, r - 30) <= 16 || (c > 22 && c < 80 && Math.abs(r - 30) <= 3) ? 3000 : 0)), a = raiseField(tail);
    assert.ok(top(tail, a.dz, c => c > 50) > 1200, `尾巴最高 ${top(tail, a.dz, c => c > 50).toFixed(0)}`);
    const two = flat((c, r) => (Math.abs(r - 30) > 10 ? 0 : c > 5 && c < 35 ? 2000 : c > 50 && c < 85 ? 5000 : 0)), b = raiseField(two);
    assert.deepStrictEqual(b.areas.map(x => x.peakM), [2000, 5000]);
    assert.ok(Math.abs(top(two, b.dz, c => c < 40) - 2000) < 0.01 && Math.abs(top(two, b.dz, c => c > 45) - 5000) < 0.01);
  });
  it("跨着 ±180° 涂的是一座山，不在接缝上断开；不相接的图上是两座", () => {
    const on = (c: number, r: number): number => ((c < 25 || c >= C - 25) && Math.abs(r - 30) <= 10 ? 4000 : 0), one = flat(on, { wrap: true }), a = raiseField(one);
    assert.strictEqual(a.areas.length, 1);
    assert.ok(Math.max(...[...Array(20).keys()].map(k => a.dz[(20 + k) * C])) > 1000, "接缝那一列也是山");
    assert.strictEqual(raiseField(flat(on)).areas.length, 2);
  });
  it("单格、贴着图角、整张图都涂：都算得出，不出坏值", () => {
    for (const on of [(c: number, r: number) => (c === 0 && r === 0 ? 900 : 0), (c: number, r: number) => (c === 40 && r === 20 ? 900 : 0), () => 900]) {
      const inp = flat(on), { dz, areas } = raiseField(inp);
      assert.ok(dz.every(v => v >= 0 && isFinite(v)) && areas.length === 1 && Math.abs(top(inp, dz) - 900) < 0.01);
    }
  });
});

/* 导入高程建的图：一格 10 公里，西边五列是海，中间一口 3×3 的湖，其余平原带一片森林 */
const META: Meta = { 名称: "t", worldModel: "flat", kmPerDeg: 100, terrain: "snapshot", erode: "none", gridN: C, bbox: { lonMin: 0, lonMax: C / 10, latMin: 0, latMax: R / 10 } };
const lakeAt = (c: number, r: number): boolean => Math.abs(c - 60) <= 1 && Math.abs(r - 30) <= 1;
const world = (extra: Partial<World> = {}): World => {
  const cls = new Uint16Array(NN), hm = new Float32Array(NN);
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) { const i = r * C + c; cls[i] = c < 5 ? 1 : lakeAt(c, r) ? 2 : c < 40 ? 3 : 0; hm[i] = c < 5 ? -300 : lakeAt(c, r) ? 90 : 150 + 20 * Math.sin(c / 3) + 15 * Math.cos(r / 4); }
  return { meta: { ...META }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], terrainSnap: { ...packSnap(META.bbox!, 0.1, C, R, ["plain", "water", "water", "plain/forest"], 1, cls, 0.1, C, R, hm), v: 4, src: "import" }, ...extra } as World;
};
const gridOf = (w: World, T = 0): Grid => buildGridCells(w.meta, w.terrainOverrides, T, undefined, snapField(w.terrainSnap, gridGeom(w.meta)));
const surf = (w: World, T = 0) => buildSurface(w.meta, w.heightOverrides, gridOf(w, T), T);
const PATH: [number, number][] = Array.from({ length: 60 }, (_, k) => [(20.5 + k) / 10, 3.05]);
const aim = (w: World, peakM = 3000, era: Parameters<typeof paintUpliftPath>[7] = null, T = 0): boolean => paintUpliftPath(w, gridOf(w, T), T, PATH, { peakM }, 11, false, era);
const raise = (w: World, T = 0): { inp: RaiseIn; dz: Float32Array; n: number } => { const g = gridOf(w, T), inp = raiseInput(w, g, T)!, { dz } = raiseField(inp); return { inp, dz, n: applyRaise(w, g, T, inp, dz) }; };

describe("造山写成涂改", () => {
  it("只有导入高程建的战略图走这条路；那里没有造盆地", () => {
    assert.ok(raiseOn(META) && aimOn(META) && !upliftOn(META) && !raiseOn({ ...META, mapKind: "tactical" }) && !aimOn({ ...META, terrain: "plain" }));
    assert.deepStrictEqual([upliftModeOf("floor", META), upliftModeOf("peak", META), upliftModeOf("peak", { ...META, terrain: "plain" })], ["peak", "peak", "sculpt"]);
  });
  it("屏上的地面恰是算出来的高程；圈外、海、湖面与岸一米不变；地貌随高程升、森林留着；目标用完就去掉", () => {
    const w = world({ edges: [{ type: "river", pts: [[4.55, 0.5], [4.55, 5.5]] }] } as Partial<World>), U = elevUnitM(w.meta), was = surf(w), cells0 = gridOf(w).cells;
    aim(w);
    const { inp, dz, n } = raise(w), now = surf(w), cells = gridOf(w).cells;
    assert.ok(n > 700 && !w.upliftDraft && !w.upliftOverrides);
    const lfs = new Set<string>();
    for (let i = 0; i < NN; i++) {
      const c = i % C, r = (i / C) | 0, up = dz[i] >= 1;
      assert.ok(Math.abs(now.field[i] * U - (up ? inp.z[i] + dz[i] : was.field[i] * U)) < 0.01, `${c},${r}`);
      assert.strictEqual(now.wsurf[i], was.wsurf[i]);
      if (c === 45 || lakeAt(c, r)) assert.ok(!up, "河与湖不抬");
      if (!up) assert.strictEqual(cells[r][c], cells0[r][c]); else { lfs.add(terrainProps(cells[r][c]).lf); assert.strictEqual(cells[r][c].endsWith("/forest"), c < 40); }
    }
    assert.ok(lfs.has("hill") && lfs.has("mountain"), [...lfs].join());
  });
  it("「擦回原样」连地貌一起退回去，与没造过山时逐格相同；中途用生态笔改过的只退地貌、生态留着", () => {
    const w = world(), was = surf(w).field, cells0 = gridOf(w).cells;
    aim(w); raise(w);
    const eco: [number, number][] = [[5.05, 3.05]];
    paintTerrainPath(w, gridOf(w), 0, eco, "plain/grassland", 3, false, null, "eco");
    assert.ok(wipeHeightPath(w, gridOf(w), 0, PATH, 14));
    const cells = gridOf(w).cells, now = surf(w).field;
    assert.ok(!(w.heightOverrides || []).length);
    for (let i = 0; i < NN; i++) {
      const c = i % C, r = (i / C) | 0, near = Math.hypot(c - 50, r - 30) <= 2.13;
      assert.strictEqual(cells[r][c], near ? "plain/grassland" : cells0[r][c], `${c},${r}`);
      assert.ok(Math.abs(now[i] - was[i]) < 1e-6);
    }
  });
  it("带时段的目标：山只在那几年；别的年份的目标留在草稿里", () => {
    const w = world(), U = elevUnitM(w.meta), was = surf(w, 0).field, era = { on: true, since: 10, until: 20 };
    paintUpliftPath(w, gridOf(w), 0, [[7.55, 1.05]], { peakM: 800 }, 3, false, { on: true, since: 50, until: null });
    aim(w, 3000, era, 10); raise(w, 10);
    assert.ok(w.upliftDraft!.length > 0 && w.upliftDraft!.every(o => o.since === 50));
    assert.ok(Math.abs(Math.max(...surf(w, 15).field) * U - 3000) < 0.5);
    assert.deepStrictEqual([surf(w, 0).field, surf(w, 20).field], [was, was]);
    assert.strictEqual(raiseInput(w, gridOf(w), 0), null, "此刻没有生效的目标");
  });
  it("手雕过的地方接着造山：雕过的高程并进去，不留两枚；手动档先把底图钉住", () => {
    const w = world(); setErodeMode(w, "base");
    const t0 = w.terrainOverrides, h0 = [{ lon: 5.05, lat: 3.05, dh: 0.2, step: 0.1 }];
    w.heightOverrides = h0; aim(w);
    const { inp, dz } = raise(w), i = 30 * C + 50;
    assert.strictEqual(w.heightOverrides!.filter(o => Math.abs(o.lon - 5.05) < 0.01 && Math.abs(o.lat - 3.05) < 0.01).length, 1);
    assert.ok(Math.abs(surf(w).field[i] * elevUnitM(w.meta) - inp.z[i] - dz[i]) < 0.01);
    assert.ok(h0[0].dh === 0.2 && erodeBasis(w).terrain === t0, "旧记录不动、侵蚀还看造山之前的");
  });
  it("Worker 那头解的是同一份", () => {
    const w = world(); aim(w);
    const inp = raiseInput(w, gridOf(w), 0)!, r = handleRouteMsg({}, { t: "raise", id: 7, inp }) as { t: string; dz: Float32Array };
    assert.ok(r.t === "raise"); assert.deepStrictEqual(r.dz, raiseField(inp).dz);
  });
});

describe("点「应用」的一趟", () => {
  const setup = (raiseFn: (inp: RaiseIn) => Promise<unknown>) => {
    const w = world(); aim(w); worldSig.value = w;
    batch(() => { yearSig.value = 0; modeSig.value = "edit"; });
    const ctx = { grid: gridOf(w), routeClient: { raise: raiseFn } } as unknown as ShellCtx;
    return { off: wireRaise(ctx), w };
  };
  const settle = async (): Promise<void> => { for (let k = 0; k < 8; k++) await new Promise(r => setTimeout(r, 0)); };
  const said = (): string => toastSig.peek()?.text || "";
  it("算完一次写回；算的时候不再接第二单", async () => {
    let n = 0; const { off } = setup(async inp => { n++; assert.strictEqual(raisingSig.peek(), true); return raiseField(inp); });
    raiseReqSig.value = true; raiseReqSig.value = true; await settle(); off();
    assert.ok(n === 1 && !raisingSig.peek() && worldSig.peek()!.heightOverrides!.length > 500 && !worldSig.peek()!.upliftDraft && said().includes("山长出来了"), said());
  });
  it("算的时候目标又改了就不写；算不出来也不动图", async () => {
    let go: (() => void) | null = null;
    const a = setup(inp => new Promise(r => { go = () => r(raiseField(inp)); }));
    raiseReqSig.value = true; await settle();
    worldSig.value = { ...worldSig.peek()!, upliftDraft: worldSig.peek()!.upliftDraft!.slice(1) }; go!(); await settle(); a.off();
    assert.ok(!worldSig.peek()!.heightOverrides && worldSig.peek()!.upliftDraft && said().includes("图又改了"), said());
    const b = setup(async () => null); raiseReqSig.value = true; await settle(); b.off();
    assert.ok(!worldSig.peek()!.heightOverrides && worldSig.peek()!.upliftDraft && said().includes("没有算出来"), said());
  });
});

describe("连带的两处", () => {
  it("战略图笔刷末档：500 公里与 40 格取大的；战术图照旧", () => {
    const span = (lon: number, r: number): Meta => ({ worldModel: "sphere", planetRadiusKm: r, bbox: { lonMin: -lon / 2, lonMax: lon / 2, latMin: -lon / 4, latMax: lon / 4 } });
    assert.strictEqual(brushNominalKm(span(30, 6371), 32), 500);
    const globe = span(360, 17189), cell = gridGeom(globe).step * 17189 * Math.PI / 180;
    assert.ok(cell > 60 && Math.abs(brushNominalKm(globe, 32) - 40 * cell) < 1e-6 && brushNominalKm(globe, 1) === 20);
    assert.strictEqual(brushNominalKm({ mapKind: "tactical", worldModel: "flat", kmPerDeg: 111, bbox: { lonMin: 0, lonMax: 9, latMin: 0, latMax: 9 } }, 32), 20);
  });
  it("快照的两样底只补要到的格，补出来的与一次算全逐位相同", () => {
    const w = world(), g = gridGeom(w.meta), a = snapField(w.terrainSnap, g)!, b = snapField({ ...w.terrainSnap! }, g)!, need = Uint8Array.from({ length: NN }, (_, i) => (i % 7 === 3 ? 1 : 0));
    for (const f of [snapBase, snapFillBase]) {
      const some = f(a, need)!.slice(), all = f(b)!;
      for (let i = 0; i < NN; i++) assert.ok(need[i] ? Object.is(some[i], all[i]) : some[i] !== some[i]);
      assert.deepStrictEqual(f(a), all, "再要全部时接着补齐");
    }
  });
});
