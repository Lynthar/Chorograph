/* GeoTIFF 读法（core/tiff）：在测试里合成各种写法的文件，读回来逐样点比 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deflateSync, inflateSync } from "node:zlib";
import { openTiff, readBlock, TiffError, type TiffRead } from "../src/core/tiff.ts";

type Tag = [number, number, number[] | string];   // [标签, 类型, 值]
const SZ: Record<number, number> = { 2: 1, 3: 2, 4: 4, 12: 8, 16: 8 };
const inflate = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(inflateSync(b));

/** 合成一份 TIFF：ifds[k] 是第 k 个目录的标签与它的块（块字节由 writer 放在文件里，偏移自动填进 273/324） */
function tiff(ifds: { tags: Tag[]; blocks: Uint8Array[]; tiled: boolean }[], o: { le?: boolean; big?: boolean } = {}): Uint8Array {
  const le = o.le !== false, big = !!o.big, parts: Uint8Array[] = [];
  let pos = big ? 16 : 8;
  const put = (b: Uint8Array): number => { const at = pos; parts.push(b); pos += b.length; if (pos % 2) { parts.push(new Uint8Array(1)); pos++; } return at; };
  const enc = (type: number, v: number[] | string): Uint8Array => {
    if (typeof v === "string") return new TextEncoder().encode(v + "\0");
    const b = new Uint8Array(v.length * SZ[type]), d = new DataView(b.buffer);
    v.forEach((x, i) => type === 3 ? d.setUint16(i * 2, x, le) : type === 4 ? d.setUint32(i * 4, x, le) : type === 12 ? d.setFloat64(i * 8, x, le) : d.setBigUint64(i * 8, BigInt(x), le));
    return b;
  };
  const dirAt: number[] = [], dirs: Uint8Array[] = [];
  for (const f of ifds) {
    const offs = f.blocks.map(put), lens = f.blocks.map(b => b.length);
    const tags: Tag[] = [...f.tags, [f.tiled ? 324 : 273, big ? 16 : 4, offs] as Tag, [f.tiled ? 325 : 279, big ? 16 : 4, lens] as Tag].sort((a, b) => a[0] - b[0]);
    const es = big ? 20 : 12, body = new Uint8Array((big ? 8 : 2) + tags.length * es + (big ? 8 : 4)), d = new DataView(body.buffer);
    big ? d.setBigUint64(0, BigInt(tags.length), le) : d.setUint16(0, tags.length, le);
    tags.forEach(([tag, type, v], i) => {
      const o2 = (big ? 8 : 2) + i * es, data = enc(type, v), cnt = typeof v === "string" ? data.length : v.length;
      d.setUint16(o2, tag, le); d.setUint16(o2 + 2, type, le);
      big ? d.setBigUint64(o2 + 4, BigInt(cnt), le) : d.setUint32(o2 + 4, cnt, le);
      const vo = o2 + (big ? 12 : 8);
      if (data.length <= (big ? 8 : 4)) body.set(data, vo);
      else { const at = put(data); big ? d.setBigUint64(vo, BigInt(at), le) : d.setUint32(vo, at, le); }
    });
    dirs.push(body);
  }
  for (const b of dirs) dirAt.push(put(b));
  const out = new Uint8Array(pos), d = new DataView(out.buffer);
  out[0] = out[1] = le ? 0x49 : 0x4d;
  d.setUint16(2, big ? 43 : 42, le);
  if (big) { d.setUint16(4, 8, le); d.setBigUint64(8, BigInt(dirAt[0]), le); } else d.setUint32(4, dirAt[0], le);
  let p = big ? 16 : 8;
  for (const b of parts) { out.set(b, p); p += b.length; }
  dirs.forEach((b, k) => {   // 目录链：每个目录末尾写下一个目录的偏移
    const tail = dirAt[k] + b.length - (big ? 8 : 4), next = dirAt[k + 1] || 0;
    big ? d.setBigUint64(tail, BigInt(next), le) : d.setUint32(tail, next, le);
  });
  return out;
}
const reader = (b: Uint8Array): TiffRead => async (o, l) => b.slice(o, o + l);
/** TIFF 的 LZW 编码（高位在前），给测试造数据 */
function lzwEnc(src: Uint8Array): Uint8Array {
  const out: number[] = [];
  let acc = 0, nb = 0, width = 9;
  const emit = (c: number): void => { acc = (acc << width) | c; nb += width; while (nb >= 8) { out.push((acc >>> (nb - 8)) & 255); nb -= 8; } acc &= (1 << nb) - 1; };
  let dict = new Map<string, number>(), next = 258;
  const reset = (): void => { dict = new Map(); for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i); next = 258; width = 9; };
  reset(); emit(256);
  let w = "";
  for (const b of src) {
    const wc = w + String.fromCharCode(b);
    if (dict.has(wc)) { w = wc; continue; }
    emit(dict.get(w)!);
    dict.set(wc, next++);
    if (next >= 4094) { emit(256); reset(); }
    else if (next >= 1 << width) width++;   // 编码端到 2^宽 才换（同 libtiff），解码端因为加表晚一步而提早一个码
    w = String.fromCharCode(b);
  }
  if (w) emit(dict.get(w)!);
  emit(257);
  if (nb) out.push((acc << (8 - nb)) & 255);
  return Uint8Array.from(out);
}
/* 地理参考标签：西北角 (lon0, lat0)、像素经纬宽 dx；geoKeys 第一组键 1024（2＝经纬度）、1025（1＝像素是面、2＝像素是点） */
const geoTags = (lon0: number, lat0: number, dx: number, model = 2, raster = 1): Tag[] => [
  [33550, 12, [dx, dx, 0]], [33922, 12, [0, 0, 0, lon0, lat0, 0]], [34735, 3, [1, 1, 0, 2, 1024, 0, 1, model, 1025, 0, 1, raster]]];
const imgTags = (W: number, H: number, bits: number, fmt: number, comp: number, pred: number, block: [number, number] | number): Tag[] => [
  [256, 4, [W]], [257, 4, [H]], [258, 3, [bits]], [259, 3, [comp]], [277, 3, [1]], [317, 3, [pred]], [339, 3, [fmt]],
  ...(typeof block === "number" ? [[278, 4, [block]] as Tag] : [[322, 4, [block[0]]] as Tag, [323, 4, [block[1]]] as Tag])];

describe("core/tiff：读 GeoTIFF", () => {
  it("分条、小端 16 位整数、不压缩：两条（末条不满）、无数据值、像素是面", async () => {
    const W = 5, H = 3, v = Int16Array.from({ length: W * H }, (_, i) => i * 37 - 200);
    const s0 = new Uint8Array(v.buffer, 0, W * 2 * 2), s1 = new Uint8Array(v.buffer, W * 2 * 2, W * 2);
    const f = tiff([{ tags: [...imgTags(W, H, 16, 2, 1, 1, 2), ...geoTags(8, 48, 0.25), [42113, 2, "-32768"]], blocks: [s0.slice(), s1.slice()], tiled: false }]);
    const g = await openTiff(reader(f), f.length), L = g.levels[0];
    assert.deepStrictEqual([g.lon0, g.lat0, g.dx, g.dy, g.nodata, g.guessed, L.BX, L.BY], [8, 48, 0.25, 0.25, -32768, false, 1, 2]);
    const a = await readBlock(L, 0, reader(f), inflate), b = await readBlock(L, 1, reader(f), inflate);
    assert.deepStrictEqual(Array.from(a), Array.from(v.slice(0, 10)));
    assert.deepStrictEqual(Array.from(b.slice(0, 5)), Array.from(v.slice(10)));
    assert.ok(b.slice(5).every(x => Number.isNaN(x)), "末条不满的部分是 NaN");
  });
  it("分块、大端无符号 16 位、LZW 加横向差分：差分在 0 与 65535 之间回绕也解得对", async () => {
    const W = 4, H = 4, v = [0, 65535, 1, 65534, 300, 299, 70, 65000, 5, 5, 5, 5, 40000, 0, 40000, 1];
    const raw = new Uint8Array(W * H * 2), d = new DataView(raw.buffer);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d.setUint16((y * W + x) * 2, (v[y * W + x] - (x ? v[y * W + x - 1] : 0) + 65536) % 65536, false);
    const f = tiff([{ tags: [...imgTags(W, H, 16, 1, 5, 2, [4, 4]), ...geoTags(0, 10, 1)], blocks: [lzwEnc(raw)], tiled: true }], { le: false });
    const g = await openTiff(reader(f), f.length);
    assert.deepStrictEqual(Array.from(await readBlock(g.levels[0], 0, reader(f), inflate)), v);
  });
  it("LZW 跨过换宽与清表（长串、几千个码）也解得对", async () => {
    const W = 256, H = 64, raw = Uint8Array.from({ length: W * H }, (_, i) => (i * 7 + (i >> 9) * 13) & 255);
    const f = tiff([{ tags: [...imgTags(W, H, 8, 1, 5, 1, H), ...geoTags(0, 10, 0.01)], blocks: [lzwEnc(raw)], tiled: false }]);
    const g = await openTiff(reader(f), f.length);
    assert.deepStrictEqual(Array.from(await readBlock(g.levels[0], 0, reader(f), inflate)), Array.from(raw));
  });
  it("分块、小端 32 位浮点、deflate 加浮点预测器", async () => {
    const W = 4, H = 2, v = [0.5, -12.25, 1000.125, 8848.86, -10935.5, 3.0e-5, 1.5, 2];
    const raw = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      const be = new Uint8Array(W * 4), bv = new DataView(be.buffer), row = new Uint8Array(W * 4);
      for (let x = 0; x < W; x++) bv.setFloat32(x * 4, v[y * W + x], false);
      for (let b = 0; b < 4; b++) for (let x = 0; x < W; x++) row[b * W + x] = be[x * 4 + b];
      for (let i = row.length - 1; i > 0; i--) row[i] = (row[i] - row[i - 1]) & 255;
      raw.set(row, y * W * 4);
    }
    const f = tiff([{ tags: [...imgTags(W, H, 32, 3, 8, 3, [4, 2]), ...geoTags(0, 10, 1)], blocks: [new Uint8Array(deflateSync(raw))], tiled: true }]);
    const g = await openTiff(reader(f), f.length);
    assert.deepStrictEqual(Array.from(await readBlock(g.levels[0], 0, reader(f), inflate)), v.map(x => Math.fround(x)));
  });
  it("浮点样点上的横向差分：差的是整数位型，32 位小端与 64 位大端都加得回去（正负相邻时回绕）", async () => {
    const W = 4, H = 2, v = [0.5, -12.25, 1000.125, 8848.86, -10935.5, 3.0e-5, 1.5, 2];
    const r32 = new Uint8Array(W * H * 4), d32 = new DataView(r32.buffer), r64 = new Uint8Array(W * H * 8), d64 = new DataView(r64.buffer), t = new DataView(new ArrayBuffer(8));
    const b32 = (x: number): number => { t.setFloat32(0, x); return t.getUint32(0); }, b64 = (x: number): bigint => { t.setFloat64(0, x); return t.getBigUint64(0); };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      d32.setUint32(i * 4, (b32(v[i]) - (x ? b32(v[i - 1]) : 0)) >>> 0, true);
      d64.setBigUint64(i * 8, BigInt.asUintN(64, b64(v[i]) - (x ? b64(v[i - 1]) : 0n)), false);
    }
    const f = tiff([{ tags: [...imgTags(W, H, 32, 3, 8, 2, [4, 2]), ...geoTags(0, 10, 1)], blocks: [new Uint8Array(deflateSync(r32))], tiled: true }]);
    assert.deepStrictEqual(Array.from(await readBlock((await openTiff(reader(f), f.length)).levels[0], 0, reader(f), inflate)), v.map(x => Math.fround(x)));
    const f2 = tiff([{ tags: [...imgTags(W, H, 64, 3, 1, 2, [4, 2]), ...geoTags(0, 10, 1)], blocks: [r64], tiled: true }], { le: false });
    assert.deepStrictEqual(Array.from(await readBlock((await openTiff(reader(f2), f2.length)).levels[0], 0, reader(f2), inflate)), v);
  });
  it("BigTIFF、32 位整数、deflate；概览按宽度排在后面、掩膜不收；像素是点的地理参考挪半个像素", async () => {
    const v = Int32Array.from([-5, 100000, 7, 8]), ov = Int32Array.from([42]);
    const f = tiff([
      { tags: [...imgTags(2, 2, 32, 2, 8, 1, [2, 2]), ...geoTags(10, 20, 2, 2, 2)], blocks: [new Uint8Array(deflateSync(new Uint8Array(v.buffer)))], tiled: true },
      { tags: [[254, 4, [4]], ...imgTags(2, 2, 8, 1, 1, 1, [2, 2])], blocks: [new Uint8Array(4)], tiled: true },
      { tags: [[254, 4, [1]], ...imgTags(1, 1, 32, 2, 8, 1, [1, 1])], blocks: [new Uint8Array(deflateSync(new Uint8Array(ov.buffer)))], tiled: true }
    ], { big: true });
    const g = await openTiff(reader(f), f.length);
    assert.deepStrictEqual(g.levels.map(L => L.W), [2, 1]);
    assert.deepStrictEqual([g.lon0, g.lat0], [9, 21]);
    assert.deepStrictEqual(Array.from(await readBlock(g.levels[0], 0, reader(f), inflate)), Array.from(v));
    assert.deepStrictEqual(Array.from(await readBlock(g.levels[1], 0, reader(f), inflate)), [42]);
  });
  it("投影坐标、多波段、不认的压缩都报出原因", async () => {
    const one = (tags: Tag[]): Uint8Array => tiff([{ tags, blocks: [new Uint8Array(4)], tiled: false }]);
    const why = async (f: Uint8Array): Promise<string> => { try { await openTiff(reader(f), f.length); return ""; } catch (e) { assert.ok(e instanceof TiffError); return (e as Error).message; } };
    assert.match(await why(one([...imgTags(2, 1, 16, 2, 1, 1, 1), ...geoTags(500000, 4000000, 30, 1)])), /投影坐标/);
    assert.match(await why(one([...imgTags(2, 1, 16, 2, 1, 1, 1).map(t => t[0] === 277 ? [277, 3, [3]] as Tag : t), ...geoTags(0, 0, 1)])), /单波段/);
    assert.match(await why(one([...imgTags(2, 1, 16, 2, 7, 1, 1), ...geoTags(0, 0, 1)])), /压缩/);
    assert.match(await why(one(imgTags(2, 1, 16, 2, 1, 1, 1))), /地理参考/);
    assert.match(await why(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), /不是 TIFF/);
  });
});
