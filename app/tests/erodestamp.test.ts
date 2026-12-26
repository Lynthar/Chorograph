/* 侵蚀的版本章（meta.erodeVer）：新图出生时盖章，填洼的排水坡只给路由、不写回高程；没盖章的旧图键与输出逐位照旧 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ERODE_STAMP } from "../src/core/constants.ts";
import { blankWorld, normalizeWorld, sampleWorld } from "../src/core/world.ts";
import { blankTacticalWorld, createTacticalWorld } from "../src/core/tactical.ts";
import { demBlankWorld } from "../src/core/demimport.ts";
import { validateWorld } from "../src/core/validate.ts";
import { buildGridCells } from "../src/core/grid.ts";
import { erodeCarve, erodeField, erodeInput, erodeKey, ultraInput, type ErodeInput } from "../src/core/erode.ts";
import { tileInput, tileKey, tileKeyOf, tilePlan } from "../src/core/tiles.ts";
import type { HeightOverride, Meta, TerrainOverride, World } from "../src/core/types.ts";

/** 6 km 见方的小战场（60 格）：细格 480²，够跑粗级又不慢 */
const TAC = (extra: Partial<Meta> = {}): Meta => ({ mapKind: "tactical", worldModel: "flat", kmPerDeg: 100, terrain: "plain", relief: 0.7, gridN: 60,
  bbox: { lonMin: 100, lonMax: 100.06, latMin: 30, latMax: 30.06 }, ...extra });
const inputOf = (m: Meta, ov: TerrainOverride[] = [], hov?: HeightOverride[]): ErodeInput => erodeInput(m, hov, buildGridCells(m, ov, 0), 0)!;
const span = (a: Float32Array): number => { let lo = Infinity, hi = -Infinity; for (const v of a) { if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo; };

describe("侵蚀的版本章", () => {
  it("每个出生点都盖章：空白战略图、空白战场、内置示例、导入高程、从战略图生成的战术图（母图没有章也盖）", () => {
    const src = blankWorld({ 名称: "母", worldModel: "sphere", planetRadiusKm: 10000, terrain: "plain", bbox: { lonMin: 100, lonMax: 110, latMin: 25, latMax: 35 } }, "2026-01-01");
    const tac = blankTacticalWorld({ lon: 100, lat: 30, diaKm: 20, battleYear: 1 }, "2026-01-01");
    const dem = { lonMin: 10, lonMax: 10.5, latMin: 40, latMax: 40.4 };
    for (const [name, w] of Object.entries({ src, tac, 示例: sampleWorld("mono", "2026-01-01"), 高程战术: demBlankWorld(dem, "tactical", "a", "", 6371, 0.001), 高程战略: demBlankWorld(dem, "strategic", "a", "", 6371, 0.001) }))
      assert.strictEqual(w.meta.erodeVer, ERODE_STAMP, name);
    delete src.meta.erodeVer;
    const child = createTacticalWorld(src, { id: "e", type: "event", lon: 105, lat: 30, year: 1 }, 20, {});
    assert.strictEqual(child.meta.erodeVer, ERODE_STAMP, "子图是新图");
    assert.strictEqual(src.meta.erodeVer, undefined, "母图不动");
  });
  it("规范化与校验：不认得的章删键、按没盖章处理并报一条；认得的与缺键都不报", () => {
    const W = (v?: unknown): World => ({ meta: v === undefined ? {} : { erodeVer: v }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [] }) as unknown as World;
    const hits = (w: World): string[] => validateWorld(w).warnings.filter(x => x.path === "meta.erodeVer").map(x => x.msg);
    assert.deepStrictEqual([hits(W()), hits(W(ERODE_STAMP))], [[], []]);
    for (const bad of [1, 99, "2", NaN, {}, "toString"]) {
      assert.strictEqual(hits(W(bad)).length, 1, JSON.stringify(bad));
      assert.ok(!("erodeVer" in normalizeWorld(W(bad)).meta), JSON.stringify(bad));
    }
    assert.strictEqual(normalizeWorld(W(ERODE_STAMP)).meta.erodeVer, ERODE_STAMP);
  });
});

describe("盖了章的图：填洼不把平地抬出坡", () => {
  it("空白平原侵蚀后逐格等于平原高程（粗级切割量恒 0，工作档与精修档都平）；没盖章的同一张图中心比图边高出几米", () => {
    const flat = inputOf(TAC({ erodeVer: ERODE_STAMP })), old = inputOf(TAC());
    const f = erodeField(flat).data, c = erodeCarve(flat)!, u = erodeField(ultraInput(flat, 520_000)!).data;
    assert.ok(f.every(v => v === f[0]) && f[0] === flat.elev0[0], "工作档");
    assert.ok(c.data.every(v => v === 0), "粗级");
    assert.ok(u.every(v => v === f[0]), "精修档");
    assert.ok(span(erodeField(old).data) * old.unitM > 4, "没盖章的照旧");
  });
  it("雕出一圈 600 m 高的环山：环外的平原不垫高（没盖章的高出两米多），环里围出的盆照旧不填成盆沿高的平台", () => {
    const hov: HeightOverride[] = [], at = (i: number): number => +(0.001 * (i + 0.5)).toFixed(4);
    for (let r = 0; r < 60; r++) for (let c = 0; c < 60; c++) { const d = Math.hypot(r - 30, c - 30); if (d >= 8 && d <= 12) hov.push({ lon: 100 + at(c), lat: 30 + at(r), dh: 0.3, step: 0.001 }); }
    const probe = (m: Meta): { out: number; mid: number } => {
      const inp = inputOf(m, [], hov), f = erodeField(inp), sx = f.cols / inp.cols, up = (v: number): number => (v - inp.elev0[0]) * inp.unitM;
      let out = -Infinity, mid = 0, n = 0;
      for (let r = 0; r < f.rows; r++) for (let c = 0; c < f.cols; c++) {
        const d = Math.hypot(r / sx - 30, c / sx - 30), v = up(f.data[r * f.cols + c]);
        if (d > 20) out = Math.max(out, v); else if (d < 3) { mid += v; n++; }
      }
      return { out, mid: mid / n };
    };
    const a = probe(TAC({ erodeVer: ERODE_STAMP })), b = probe(TAC());
    assert.ok(a.out < 1 && b.out > 2, `环外最高 ${a.out.toFixed(2)} m（没盖章 ${b.out.toFixed(2)} m）`);
    assert.ok(a.mid < 60, `盆心被抬 ${a.mid.toFixed(1)} m`);
  });
  it("山照样被刻出谷：山边有湖时，下切 20 m 以上的细格不比没盖章的少", () => {
    const hills: TerrainOverride[] = [{ lon: 100.02, lat: 30.02, t: "mountain", step: 0.016 }, { lon: 100.045, lat: 30.045, t: "water", step: 0.006 }];
    const cut = (m: Meta): number => {
      const inp = inputOf(m, hills), f = erodeField(inp), sx = f.cols / inp.cols;
      let n = 0;
      for (let r = 0; r < f.rows; r++) for (let c = 0; c < f.cols; c++) { const k = ((r / sx) | 0) * inp.cols + ((c / sx) | 0); if (!inp.water[k] && (inp.elev0[k] - f.data[r * f.cols + c]) * inp.unitM > 20) n++; }
      return n;
    };
    const a = cut(TAC({ erodeVer: ERODE_STAMP })), b = cut(TAC());
    assert.ok(b > 5000 && a >= b, `盖章 ${a}，没盖章 ${b}`);
  });
});

describe("版本章进键", () => {
  it("只在盖了章时追加：没盖章的输入不带这一项、键照旧；盖章换键；不认得的章按没盖章读", () => {
    const m = TAC(), a = inputOf(m), b = inputOf({ ...m, erodeVer: ERODE_STAMP });
    assert.ok(!("flatFill" in a) && b.flatFill === true);
    assert.strictEqual(erodeKey({ ...b, flatFill: undefined }), erodeKey(a));
    assert.notStrictEqual(erodeKey(b), erodeKey(a));
    assert.strictEqual(erodeInput({ ...m, erodeVer: 99 as never }, undefined, buildGridCells(m, [], 0), 0)!.flatFill, undefined);
  });
  it("块单带着它：块键与逐块算出来的一字不差，盖章与没盖章的块各用各的键", () => {
    const M: Meta = { terrain: "plain", relief: 0.7, gridN: 100, bbox: { lonMin: 100, lonMax: 115, latMin: 30, latMax: 40 } };
    const keys = [M, { ...M, erodeVer: ERODE_STAMP } as Meta].map(m => {
      const inp = inputOf(m), plan = tilePlan(inp, 1e9, 1)!, cv = erodeCarve(inp), i = plan.tiles[0], t = tileInput(inp, plan, cv, i);
      assert.strictEqual(t.flatFill, inp.flatFill);
      assert.strictEqual(tileKeyOf(inp, plan, cv, i), tileKey(t));
      return tileKey(t);
    });
    assert.notStrictEqual(keys[0], keys[1]);
  });
});
