/* 外来的坏文件：每条入口要么说得清地拒掉、要么减料照收，都不许抛生错误，也不许拿几 KB 的文件把页面卡住。
   新加一种存档字段或导入格式，在这里补一条。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateWorld } from "../src/core/validate.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { packRiv, packSnap, snapField, snapHeights, snapOk } from "../src/core/snap.ts";
import { GEO_CAPS, scanGeoJSON } from "../src/core/geojson.ts";
import { simplifyLine } from "../src/core/geometry.ts";
import { openTiff, TiffError } from "../src/core/tiff.ts";
import type { World } from "../src/core/types.ts";

const N = 8, bb = { lonMin: 0, lonMax: 0.8, latMin: 0, latMax: 0.8 }, hm = new Float32Array(N * N).fill(50);
const world = (over: object = {}, snap: object = {}): unknown => ({ meta: { 名称: "t", worldModel: "flat", kmPerDeg: 100, bbox: bb, gridN: N, terrain: "snapshot" }, nodes: [], factions: [], edges: [],
  terrainSnap: { ...packSnap(bb, 0.1, N, N, ["plain", "water"], -1, new Uint16Array(N * N), 0.1, N, N, hm), v: 3, ...snap }, ...over });
/** 要在这么久之内答完（毫秒）；修之前这些都是几秒到几分钟，留足了慢机器的余量 */
const quick = (what: string, ms: number, f: () => void): void => { const t = performance.now(); f(); const d = performance.now() - t; assert.ok(d < ms, `${what} 用了 ${d.toFixed(0)} ms`); };

describe("存档：地形底稿", () => {
  const good = (world() as World).terrainSnap!, riv = packRiv([Float32Array.of(0, 4, 40, 200, 7, 4, 30, 200)], 1000);
  it("好的照收", () => { assert.ok(validateWorld(world()).ok && validateWorld(world({}, { riv })).ok); });
  it("样点或河道不是 base64、解出来的字节不够：校验不抛，当场拒掉并说清；展开时当没有", () => {
    const bad = (s: string): string[] => ["!" + s.slice(1), " ".repeat(4) + s.slice(4)];
    for (const h of bad(good.h)) {
      const w = world({}, { h }) as World, v = validateWorld(w);
      assert.ok(!v.ok && v.fatal.some(i => i.path === "terrainSnap" && /底稿.*坏/.test(i.msg)), JSON.stringify(v));
      assert.strictEqual(snapField(w.terrainSnap, { bb, step: 0.1, cols: N, rows: N }), null);
    }
    for (const d of bad(riv.d)) assert.ok(!validateWorld(world({}, { riv: { ...riv, d } })).ok);
    const idle = world({}, { h: "!" }) as World;
    idle.meta.terrain = "plain";
    assert.ok(validateWorld(idle).ok, "没有用到底稿的图照开，只提一句");
  });
  it("紧凑存法里写出二十亿米的高程：同没有数据，不进地形", () => {
    let u = 2 * 2_000_000_000 + 1; const b: number[] = [];
    while (u > 127) { b.push((u % 128) | 128); u = Math.floor(u / 128); }
    const s = { ...good, v: 4 as const, q: 1, h: btoa(String.fromCharCode(...b, u, ...new Array(N * N - 1).fill(0))) };
    assert.ok(snapOk(s));
    assert.ok(snapHeights(s).every(v => !(Math.abs(v) >= 1e5)));
  });
});

describe("存档：很短的文件，展开了很大", () => {
  const big = { 名称: "t", worldModel: "flat", kmPerDeg: 100, terrain: "plain", mapKind: "tactical", gridN: 1600, bbox: { lonMin: 0, lonMax: 1, latMin: 0, latMax: 1 } };
  it("几千条各盖满整幅的涂改：哪一份涂改里都拒；各盖一小块、条数再多也照收", () => {
    const full = Array.from({ length: 3000 }, () => ({ lon: 0.5, lat: 0.5, t: "mountain", dh: 0.1, peakM: 1000, step: 1000 })), one = Array.from({ length: 200_000 }, (_, i) => ({ lon: (i % 1000) / 1000, lat: 0.5, t: "mountain" }));
    for (const o of [{ terrainOverrides: full }, { heightOverrides: full }, { upliftOverrides: full }, { upliftDraft: full }, { baseOverrides: { terrain: full } }])
      quick("校验", 3000, () => { const v = validateWorld({ meta: big, nodes: [], ...o }); assert.ok(!v.ok && /亿格/.test(v.fatal[0].msg), Object.keys(o)[0]); });
    assert.ok(validateWorld({ meta: big, nodes: [], terrainOverrides: one }).ok);
    // 图幅、半径写坏的：打开时按改正后的算，拒不拒也得照那个数
    const { bbox, ...rest } = big;
    for (const bad of [{ bbox: {} }, { bbox: [] }, { bbox: "x" }, { bbox: { ...bbox, lonMax: "1" } }, { bbox: { lonMin: 1, lonMax: 0, latMin: 1, latMax: 0 } }, { bbox, gridN: undefined, kmPerDeg: -5 }])
      assert.ok(!validateWorld({ meta: { ...rest, ...bad }, nodes: [], terrainOverrides: full }).ok, JSON.stringify(bad));
  });
  it("二十万条空的旧版事件、一个事件挂两万支箭头：打开不随条数平方变慢，迁出来的与原先一样", () => {
    quick("空事件", 4000, () => { assert.strictEqual(normalizeWorld({ meta: {}, nodes: [], events: Array.from({ length: 200_000 }, () => ({})) }).nodes.length, 200_000); });
    const nodes = Array.from({ length: 20_000 }, (_, i) => ({ id: "n" + i, type: "city", lon: i / 1000, lat: 1 })), arrows = nodes.map((n, i) => ({ from: n.id, to: "n" + (19_999 - i) }));
    quick("箭头", 3000, () => { const w = normalizeWorld({ meta: {}, nodes, events: [{ id: "e", at: "n5", arrows }] }); assert.deepStrictEqual(w.nodes.at(-1)!.ops!.at(-1)!.pts, [[19.999, 1], [0, 1]]); });
    const w = normalizeWorld({ meta: {}, nodes: [{ id: "a", lon: 1, lat: 1 }, { id: "a", lon: 9, lat: 9 }], events: [{ id: "x", at: "a" }, { id: "x" }, { at: "x" }] });
    assert.deepStrictEqual(w.nodes.map(n => [n.id, n.lon]), [["a", 1], ["a", 9], ["x", 1.4], ["ev_m2", 1.8]], "重号取头一个、迁过的不再迁、挂得到刚迁出来的");
  });
});

describe("GeoJSON", () => {
  it("一路变窄的锯齿折线：抽稀不随点数平方变慢，丢掉的点离留下的线不超过容差", () => {
    const zig = Array.from({ length: 200_000 }, (_, i): [number, number] => [i, (i % 2 ? 1 : -1) * (200_000 - i)]);
    let out: [number, number][] = [];
    quick("抽稀", 3000, () => { out = simplifyLine(zig, 0.5) as [number, number][]; });
    assert.deepStrictEqual([out[0], out.at(-1)], [zig[0], zig.at(-1)]);
    const wavy = Array.from({ length: 50_000 }, (_, i): [number, number] => [i / 1000, Math.sin(i / 400) + 0.01 * Math.sin(i / 7)]);
    assert.ok(simplifyLine(wavy, 0.02).length < 1500, "正常的弯曲折线照旧抽得动");
  });
  it("几何套了上万层：不爆栈，套得过深的不要；套三层的照收", () => {
    const nest = (n: number): unknown => { let g: unknown = { type: "Point", coordinates: [1, 2] }; for (let i = 0; i < n; i++) g = { type: "GeometryCollection", geometries: [g] }; return { type: "Feature", properties: {}, geometry: g }; };
    const s = scanGeoJSON({ type: "FeatureCollection", features: [nest(20_000), nest(3)] }, GEO_CAPS);
    assert.deepStrictEqual([s.counts.point, s.skipped], [1, 1]);
  });
});

describe("GeoTIFF", () => {
  /** 一幅 W×H 的 32 位浮点、不压缩；tags 可改写：[类型, 值] */
  const tif = (over: Record<number, [number, number]> = {}): Uint8Array => {
    const T: Record<number, [number, number]> = { 256: [3, 4], 257: [3, 4], 258: [3, 32], 259: [3, 1], 277: [3, 1], 339: [3, 3], 322: [3, 4], 323: [3, 4], 324: [4, 400], 325: [4, 64], ...over };
    const b = new Uint8Array(600), d = new DataView(b.buffer), keys = Object.keys(T).map(Number), n = keys.length + 2;
    d.setUint16(0, 0x4949); d.setUint16(2, 42, true); d.setUint32(4, 8, true); d.setUint16(8, n, true);
    keys.forEach((k, i) => { const o = 10 + i * 12, [t, v] = T[k]; d.setUint16(o, k, true); d.setUint16(o + 2, t, true); d.setUint32(o + 4, 1, true); if (t === 3) d.setUint16(o + 8, v, true); else if (t === 9) d.setInt32(o + 8, v, true); else if (t === 11) d.setFloat32(o + 8, v, true); else d.setUint32(o + 8, v, true); });
    for (const [j, tag, vals, at] of [[0, 33550, [0.1, 0.1, 0], 300], [1, 33922, [0, 0, 0, 10, 40, 0], 330]] as const) { const o = 10 + (keys.length + j) * 12; d.setUint16(o, tag, true); d.setUint16(o + 2, 12, true); d.setUint32(o + 4, vals.length, true); d.setUint32(o + 8, at, true); vals.forEach((v, i) => d.setFloat64(at + i * 8, v, true)); }
    return b;
  };
  const open = (b: Uint8Array) => openTiff(async (o, l) => b.slice(o, o + l), b.length);
  it("好的打得开", async () => { assert.strictEqual((await open(tif())).levels[0].W, 4); });
  it("块的位置写成负数、长度不是数、尺寸不是正整数：当场拒掉、说人话，不从文件尾上倒着读", async () => {
    for (const over of [{ 324: [9, -16] }, { 325: [9, -8] }, { 324: [11, NaN] }, { 256: [11, 4.5] }, { 322: [9, -4] }, { 323: [9, -1] }, { 257: [11, NaN] }] as Record<number, [number, number]>[])
      await assert.rejects(open(tif(over)), (e: Error) => e instanceof TiffError && /[\u4e00-\u9fff]/.test(e.message), JSON.stringify(over));
  });
});
