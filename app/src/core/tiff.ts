/* GeoTIFF 读法（导入高程栅格与地类栅格用）：TIFF / BigTIFF，分条或分块，不压缩 / LZW / deflate，预测器 1 / 2 / 3，
   单波段整数或浮点；只认经纬度坐标。字节怎么读、deflate 怎么解由调用方给（浏览器走 File.slice 与 DecompressionStream）。 */

/** 读文件的一段：[off, off + len) */
export type TiffRead = (off: number, len: number) => Promise<Uint8Array>;
/** 解 deflate（zlib 封装）的一段：至多给 need 字节，多出来的不解；数据坏了就拒绝 */
export type TiffInflate = (b: Uint8Array, need: number) => Promise<Uint8Array>;

/** 一层影像（全分辨率或一层概览） */
export interface TiffImage {
  W: number; H: number;
  /** 每样点字节数与格式（1 无符号整数 · 2 有符号整数 · 3 浮点） */
  bps: number; fmt: number;
  comp: number; pred: number; le: boolean;
  /** 块宽高（分条时块宽＝W、块高＝每条行数）与块数 */
  BW: number; BH: number; BX: number; BY: number;
  /** 分条（否则分块）：分条的末条只有剩下的几行，分块的边上那些块照样是满的 */
  strips: boolean;
  offs: number[]; lens: number[];
}
export interface GeoTiff {
  /** 全分辨率在前，其后是概览，按宽度递减 */
  levels: TiffImage[];
  /** 全分辨率左上角像素的西北角（度）与像素的经纬宽（度；dy 为正，向南） */
  lon0: number; lat0: number; dx: number; dy: number;
  nodata: number | null;
  /** 坐标系不是经纬度却也没写明（缺地理键目录）：按经纬度读了，调用方该提示 */
  guessed: boolean;
}

const MAX_TAGS = 4096, MAX_BLOCKS = 4_000_000, MAX_DIM = 4_000_000;
/** 全部目录里标签值的总个数上限（几十个目录可以指着同一张大块表）与一块的像素数上限（解出来按双精度存，八倍字节） */
const MAX_VALUES = 4 * MAX_BLOCKS;
export const MAX_BLOCK_PX = 1 << 25;
/** 不压缩、整幅一条的影像切成每段约这么多像素 */
const STRIP_PX = 1 << 20;
/** 用得到的标签：别的不读，文件里挂多大的无关标签都不占内存 */
const TAGS = new Set([254, 256, 257, 258, 259, 273, 277, 278, 279, 317, 322, 323, 324, 325, 339, 33550, 33922, 34264, 34735, 42113]);
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };

/** 读不了的文件：message 是给用户看的原因 */
export class TiffError extends Error {}

interface Ifd { tags: Map<number, number[] | string> }

async function readIfds(read: TiffRead, size: number): Promise<{ ifds: Ifd[]; le: boolean }> {
  const h = await read(0, Math.min(16, size));
  if (h.length < 8) throw new TiffError("文件太短，不是 TIFF");
  const le = h[0] === 0x49 && h[1] === 0x49, be = h[0] === 0x4d && h[1] === 0x4d;
  if (!le && !be) throw new TiffError("不是 TIFF 文件（文件头不对）");
  const dv0 = new DataView(h.buffer, h.byteOffset, h.byteLength), magic = dv0.getUint16(2, le), big = magic === 43;
  if (magic !== 42 && !big) throw new TiffError("不是 TIFF 文件（版本号不对）");
  const u64 = (dv: DataView, o: number): number => Number(dv.getBigUint64(o, le));
  let next = big ? u64(dv0, 8) : dv0.getUint32(4, le);
  const ifds: Ifd[] = [], seen = new Set<number>();
  let values = 0;
  while (next && ifds.length < 64) {
    if (seen.has(next) || next >= size) throw new TiffError("目录链坏了");
    seen.add(next);
    const hb = await read(next, big ? 8 : 2), hv = new DataView(hb.buffer, hb.byteOffset, hb.byteLength);
    const n = big ? u64(hv, 0) : hv.getUint16(0, le), es = big ? 20 : 12;
    if (n > MAX_TAGS) throw new TiffError("目录项太多，文件可能坏了");
    const body = await read(next + (big ? 8 : 2), n * es + (big ? 8 : 4)), bv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const tags = new Map<number, number[] | string>();
    for (let i = 0; i < n; i++) {
      const o = i * es, tag = bv.getUint16(o, le), type = bv.getUint16(o + 2, le), cnt = big ? u64(bv, o + 4) : bv.getUint32(o + 4, le);
      const ts = TYPE_SIZE[type];
      if (!TAGS.has(tag) || !ts || cnt > MAX_BLOCKS) continue;
      if ((values += cnt) > MAX_VALUES) throw new TiffError("块表太大，读不了");
      const vo = o + (big ? 12 : 8), sz = ts * cnt;
      let buf: Uint8Array;
      if (sz <= (big ? 8 : 4)) buf = body.subarray(vo, vo + sz);
      else { const at = big ? u64(bv, vo) : bv.getUint32(vo, le); if (at + sz > size) throw new TiffError("文件不完整，可能没下载完：文件头里登记的内容缺了一截"); buf = await read(at, sz); }
      const d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      if (type === 2) { tags.set(tag, new TextDecoder("latin1").decode(buf).replace(/\0+$/, "")); continue; }
      const v: number[] = new Array(cnt);
      for (let j = 0; j < cnt; j++) v[j] =
        type === 1 || type === 7 ? buf[j] : type === 6 ? d.getInt8(j) : type === 3 ? d.getUint16(j * 2, le) : type === 8 ? d.getInt16(j * 2, le)
        : type === 4 ? d.getUint32(j * 4, le) : type === 9 ? d.getInt32(j * 4, le) : type === 11 ? d.getFloat32(j * 4, le) : type === 12 ? d.getFloat64(j * 8, le)
        : type === 16 ? Number(d.getBigUint64(j * 8, le)) : type === 17 ? Number(d.getBigInt64(j * 8, le))
        : type === 5 ? d.getUint32(j * 8, le) / (d.getUint32(j * 8 + 4, le) || 1) : d.getInt32(j * 8, le) / (d.getInt32(j * 8 + 4, le) || 1);
      tags.set(tag, v);
    }
    ifds.push({ tags });
    const tail = n * es;
    next = big ? u64(bv, tail) : bv.getUint32(tail, le);
  }
  if (!ifds.length) throw new TiffError("文件里没有影像");
  return { ifds, le };
}

function imageOf(t: Map<number, number[] | string>, le: boolean, size: number): TiffImage {
  const num = (k: number, d?: number): number => { const v = t.get(k); if (Array.isArray(v) && v.length) return v[0]; if (d === undefined) throw new TiffError(`缺标签 ${k}`); return d; };
  const W = num(256), H = num(257), spp = num(277, 1), bits = num(258, 1), fmt = num(339, 1), comp = num(259, 1), pred = num(317, 1);
  const whole = (v: number, max: number): boolean => Number.isInteger(v) && v >= 1 && v <= max;
  if (!whole(W, MAX_DIM) || !whole(H, MAX_DIM)) throw new TiffError("影像尺寸不对");
  if (spp !== 1) throw new TiffError(`只认单波段（这个文件有 ${spp} 个波段）`);
  if (![8, 16, 32, 64].includes(bits) || (bits === 64 && fmt !== 3) || ![1, 2, 3].includes(fmt) || (fmt === 3 && bits < 32)) throw new TiffError(`不认的样点类型（${bits} 位、格式 ${fmt}）`);
  if (![1, 5, 8, 32946].includes(comp)) throw new TiffError(`不认的压缩方式（${comp}）：只认不压缩、LZW 与 deflate`);
  if (![1, 2, 3].includes(pred) || (pred === 3 && fmt !== 3)) throw new TiffError(`不认的预测器（${pred}）`);
  const tiled = t.has(322), BW = tiled ? num(322) : W;
  if (!whole(BW, MAX_DIM) || !whole(tiled ? num(323) : num(278, H), 2 ** 32)) throw new TiffError("分块的尺寸不对");
  let BH = tiled ? num(323) : Math.min(H, num(278, H)), offs = t.get(tiled ? 324 : 273), lens = t.get(tiled ? 325 : 279);
  if (!tiled && comp === 1 && Array.isArray(offs) && Array.isArray(lens) && offs.length === 1 && lens[0] >= W * H * bits / 8) {   // 不压缩、整幅一条：按行切开读，不必一次搬进内存
    const row = W * bits / 8, at = offs[0];
    BH = Math.max(1, Math.min(H, Math.floor(STRIP_PX / W)));
    const n = Math.ceil(H / BH);
    offs = Array.from({ length: n }, (_, k) => at + k * BH * row);
    lens = Array.from({ length: n }, (_, k) => Math.min(BH, H - k * BH) * row);
  }
  if (BW * BH > MAX_BLOCK_PX) throw new TiffError(`一块有 ${BW}×${BH} 像素，太大：先用 GDAL 重新分块（gdal_translate -co TILED=YES）`);
  const BX = Math.ceil(W / BW), BY = Math.ceil(H / BH);
  if (!Array.isArray(offs) || !Array.isArray(lens) || offs.length < BX * BY || lens.length < BX * BY || BX * BY > MAX_BLOCKS) throw new TiffError("块表对不上");
  for (let k = 0; k < BX * BY; k++) if (!(offs[k] >= 0 && lens[k] >= 0)) throw new TiffError("块表坏了：有的块位置是负数或不是数");
  for (let k = 0; k < BX * BY; k++) if (offs[k] + lens[k] > size) throw new TiffError("文件不完整，可能没下载完：高程数据缺了一截");
  return { W, H, bps: bits / 8, fmt, comp, pred, le, BW, BH, BX, BY, strips: !tiled, offs, lens };
}

/**
 * 打开一份 GeoTIFF：读目录、取全分辨率与概览、取经纬度地理参考与无数据值。
 * @throws TiffError 不是 TIFF、格式不认、不是经纬度坐标、带旋转——message 直接给用户看
 */
export async function openTiff(read: TiffRead, size: number): Promise<GeoTiff> {
  const { ifds, le } = await readIfds(read, size).catch(e => { throw e instanceof RangeError ? new TiffError("文件不完整：目录读到一半就断了") : e; });
  const t0 = ifds[0].tags;
  const levels = [imageOf(t0, le, size)];
  for (const f of ifds.slice(1)) {
    const sub = f.tags.get(254), st = Array.isArray(sub) ? sub[0] : 0;
    if (!(st & 1) || st & 4) continue;   // 只要概览（缩小的整幅），不要掩膜
    try { levels.push(imageOf(f.tags, le, size)); } catch { /* 读不了的概览跳过，全分辨率照样能用 */ }
  }
  levels.sort((a, b) => b.W - a.W);
  if (t0.has(34264)) {
    const m = t0.get(34264) as number[];
    if (m[1] !== 0 || m[4] !== 0) throw new TiffError("影像带旋转，不认");
  }
  const scale = t0.get(33550) as number[] | undefined, tie = t0.get(33922) as number[] | undefined, mt = t0.get(34264) as number[] | undefined;
  let dx: number, dy: number, lon0: number, lat0: number;
  if (scale && tie && scale.length >= 2 && tie.length >= 6) { dx = scale[0]; dy = scale[1]; lon0 = tie[3] - tie[0] * dx; lat0 = tie[4] + tie[1] * dy; }
  else if (mt && mt.length >= 8) { dx = mt[0]; dy = -mt[5]; lon0 = mt[3]; lat0 = mt[7]; }
  else throw new TiffError("没有地理参考（不是 GeoTIFF）");
  const keys = t0.get(34735) as number[] | undefined, geo = new Map<number, number>();
  if (keys && keys.length >= 4) for (let i = 4; i + 3 < keys.length && i < 4 + 4 * keys[3]; i += 4) if (keys[i + 1] === 0) geo.set(keys[i], keys[i + 3]);
  const model = geo.get(1024);
  if (model === 1) throw new TiffError(`投影坐标的栅格（${geo.get(3072) ? "EPSG:" + geo.get(3072) : "投影坐标系"}）不认：先用 GDAL 等工具转成经纬度（EPSG:4326）`);
  if (model !== undefined && model !== 2) throw new TiffError("坐标系不是经纬度，不认");
  if (geo.get(1025) === 2) { lon0 -= dx / 2; lat0 += dy / 2; }   // 像素是点：地理参考落在像素中心
  if (!(dx > 0 && dy > 0 && isFinite(lon0) && isFinite(lat0))) throw new TiffError("地理参考对不上");
  const W = levels[0].W, H = levels[0].H;
  if (lon0 < -180.5 || lon0 + W * dx > 360.5 || lat0 > 90.5 || lat0 - H * dy < -90.5) throw new TiffError("范围超出经纬度：可能是投影坐标的栅格，先转成经纬度（EPSG:4326）");
  const nd = t0.get(42113);
  const nodata = typeof nd === "string" && nd.trim() !== "" && isFinite(+nd) ? +nd : null;
  return { levels, lon0, lat0, dx, dy, nodata, guessed: model === undefined };
}

/* TIFF 的 LZW（高位在前、提早换宽）：前缀树表，写串时从尾往前走。解不满 outLen 就只给解出来的那些 */
function lzw(src: Uint8Array, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen), pre = new Int32Array(4096), suf = new Uint8Array(4096), len = new Int32Array(4096), fst = new Uint8Array(4096);
  for (let i = 0; i < 256; i++) { pre[i] = -1; suf[i] = i; len[i] = 1; fst[i] = i; }
  let next = 258, width = 9, prev = -1, op = 0, ip = 0, buf = 0, nb = 0;
  const put = (code: number): void => {
    const L = len[code];
    let c = code;
    for (let p = op + L - 1; p >= op; p--) { if (p < outLen) out[p] = suf[c]; c = pre[c]; }
    op += L;
  };
  while (op < outLen) {
    while (nb < width && ip < src.length) { buf = (buf << 8) | src[ip++]; nb += 8; }
    if (nb < width) break;
    const code = (buf >>> (nb - width)) & ((1 << width) - 1);
    nb -= width; buf &= (1 << nb) - 1;
    if (code === 257) break;
    if (code === 256) { next = 258; width = 9; prev = -1; continue; }
    if (code < next && (code < 256 || code >= 258)) {
      if (prev >= 0 && next < 4096) { pre[next] = prev; suf[next] = fst[code]; len[next] = len[prev] + 1; fst[next] = fst[prev]; next++; }
      put(code);
    } else if (code === next && prev >= 0 && next < 4096) {
      pre[next] = prev; suf[next] = fst[prev]; len[next] = len[prev] + 1; fst[next] = fst[prev]; next++;
      put(code);
    } else throw new TiffError("LZW 数据坏了");
    prev = code;
    if (next + 1 >= 1 << width && width < 12) width++;
  }
  return op < outLen ? out.subarray(0, op) : out;
}

/**
 * 读一块，解成数值（行主序 BW×BH）。分条的末条只要影像里剩下的那几行，其余样点是 NaN；长度为 0 的块是没写进文件的空块，整块 NaN。
 * @throws TiffError 解压失败或数据不够
 */
export async function readBlock(img: TiffImage, k: number, read: TiffRead, inflate: TiffInflate): Promise<Float64Array> {
  const { BW, BH, bps, fmt, comp, pred, le } = img;
  const rows = img.strips ? Math.min(BH, img.H - k * BH) : BH, n = rows * BW, need = n * bps, blank = (): Float64Array => new Float64Array(BW * BH).fill(NaN);
  if (!img.lens[k]) return blank();
  const raw = await read(img.offs[k], comp === 1 ? Math.min(need, img.lens[k]) : img.lens[k]);
  let px: Uint8Array;
  if (comp === 1) px = raw;
  else if (comp === 5) px = lzw(raw, need);
  else { try { px = await inflate(raw, need); } catch { throw new TiffError("deflate 数据坏了"); } }
  if (px.length < need) throw new TiffError(`第 ${k + 1} 块的数据不够（要 ${need} 字节，只有 ${px.length}）：文件不完整`);
  const out = blank();
  if (pred === 3) {   // 浮点预测器：逐行先把字节差分加回去，几层字节高位在前，拼成大端样点再整行读
    const row = new Uint8Array(BW * bps), be = new Uint8Array(BW * bps), bv = new DataView(be.buffer);
    for (let y = 0; y < rows; y++) {
      row.set(px.subarray(y * BW * bps, (y + 1) * BW * bps));
      for (let i = 1; i < row.length; i++) row[i] = (row[i] + row[i - 1]) & 255;
      for (let b = 0; b < bps; b++) for (let x = 0, s = b * BW; x < BW; x++) be[x * bps + b] = row[s + x];
      const o = y * BW;
      if (bps === 4) for (let x = 0; x < BW; x++) out[o + x] = bv.getFloat32(x * 4, false);
      else for (let x = 0; x < BW; x++) out[o + x] = bv.getFloat64(x * 8, false);
    }
    return out;
  }
  const dv = new DataView(px.buffer, px.byteOffset, px.byteLength);
  if (pred === 2 && fmt === 3) {   // 浮点样点上的横向差分：差的是样点的整数位型，按字长回绕着加回去再当浮点读
    const w = new DataView(new ArrayBuffer(8));
    for (let y = 0; y < rows; y++) {
      const o = y * BW;
      if (bps === 4) for (let x = 0, a = 0; x < BW; x++) { a = (a + dv.getUint32((o + x) * 4, le)) >>> 0; w.setUint32(0, a); out[o + x] = w.getFloat32(0); }
      else for (let x = 0, a = 0n; x < BW; x++) { a = BigInt.asUintN(64, a + dv.getBigUint64((o + x) * 8, le)); w.setBigUint64(0, a); out[o + x] = w.getFloat64(0); }
    }
    return out;
  }
  const get = bps === 1 ? (fmt === 2 ? (o: number) => dv.getInt8(o) : (o: number) => dv.getUint8(o))
    : bps === 2 ? (fmt === 2 ? (o: number) => dv.getInt16(o, le) : (o: number) => dv.getUint16(o, le))
    : bps === 4 ? (fmt === 3 ? (o: number) => dv.getFloat32(o, le) : fmt === 2 ? (o: number) => dv.getInt32(o, le) : (o: number) => dv.getUint32(o, le))
    : (o: number) => dv.getFloat64(o, le);
  for (let i = 0; i < n; i++) out[i] = get(i * bps);
  if (pred === 2) {   // 横向差分：按样点类型回绕
    const bitsN = bps * 8, mod = 2 ** bitsN, half = mod / 2;
    for (let y = 0; y < rows; y++) for (let x = 1; x < BW; x++) {
      const i = y * BW + x;
      let v = out[i] + out[i - 1];
      v = ((v % mod) + mod) % mod;
      out[i] = fmt === 2 && v >= half ? v - mod : v;
    }
  }
  return out;
}
