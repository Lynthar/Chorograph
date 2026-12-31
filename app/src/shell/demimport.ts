/* 导入高程栅格的编排：读文件（按块、流式）、挑概览层、把块喂给 core/demimport 累加、报进度、可取消。
   不碰图库与信号——入库、开图与回执由调用方给（shell/library 经 demActions 接上）。 */
import { MAX_BLOCK_PX, openTiff, readBlock, type GeoTiff, type TiffImage, type TiffInflate, type TiffRead } from "../core/tiff.ts";
import { blocksIn, COVER_MIN_PX, coverAcc, coverAdd, demAcc, demAdd, demBlankWorld, demFinish, demExtIssue, demGrid, demMinPx, demTacSide, lakeMask, lakeMaskOk,
  levelGeo, pickLevel, rasterExt, type DemEstimate, type DemFileInfo, type DemGrid, type DemImportReq, type DemKind, type DemProgress, type DemRivers, type DemStats } from "../core/demimport.ts";
import { GEO_CAPS, scanGeoJSON } from "../core/geojson.ts";
import type { BBox, World } from "../core/types.ts";

const readerOf = (b: Blob): TiffRead => async (o, l) => new Uint8Array(await b.slice(o, o + l).arrayBuffer());
const inflate: TiffInflate = async (b, need) => {
  const r = new Blob([b.slice() as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate")).getReader(), out = new Uint8Array(need);
  for (let n = 0; ;) {
    const { done, value } = await r.read();   // 刚好够了也再读一次：读到流的末尾，尾上的校验和才查过
    if (done) return out.subarray(0, n);
    out.set(value.subarray(0, need - n), n);
    if ((n += value.length) > need) { await r.cancel(); return out; }
  }
};
/** 同时在读、在解的块数：至多这么多，加起来的像素也不过一块的上限——四块最大的一起解要占 2 GB */
const POOL = 4;

/** 打开的一份栅格：文件、解析结果与给界面看的摘要 */
export interface DemSource {
  blob: Blob; name: string; tiff: GeoTiff; ext: BBox;
  /** 像素的纬向宽（角秒）与样点类型、压缩方式的说法 */
  pxSec: number; dtype: string; comp: string;
}
/** @throws TiffError（message 给用户看） */
export async function openSource(blob: Blob, name: string): Promise<DemSource> {
  const tiff = await openTiff(readerOf(blob), blob.size), L = tiff.levels[0];
  const dtype = `${L.fmt === 3 ? "浮点" : L.fmt === 2 ? "整数" : "无符号整数"} ${L.bps * 8} 位`;
  const comp = L.comp === 1 ? "不压缩" : L.comp === 5 ? "LZW" : "deflate";
  return { blob, name, tiff, ext: rasterExt(tiff), pxSec: tiff.dy * 3600, dtype, comp };
}

/** 导入前的估算：按哪层读、读多少块、多少字节 */
export interface ReadPlan { level: number; W: number; H: number; blocks: number[]; bytes: number }
export function readPlan(src: DemSource, d: DemGrid, minPx: number): ReadPlan {
  const level = pickLevel(src.tiff, d, minPx), L = src.tiff.levels[level], blocks = blocksIn(L, levelGeo(src.tiff, L), d.real);
  let bytes = 0;
  for (const k of blocks) bytes += L.lens[k];
  return { level, W: L.W, H: L.H, blocks, bytes };
}
/** 按图种建出空白图与聚合网格，给界面报估算（还没读块） */
export function planImport(dem: DemSource, kind: DemKind, name: string, today: string, radiusKm: number): { world: World; grid: DemGrid } {
  const world = demBlankWorld(dem.ext, kind, name, today, radiusKm, dem.tiff.dx);
  return { world, grid: demGrid(world, dem.tiff.dy) };
}

async function eachBlock(src: DemSource, plan: ReadPlan, fn: (v: Float64Array, L: TiffImage, k: number) => void,
                         stage: DemProgress["stage"], onProgress: (p: DemProgress) => void, signal?: AbortSignal): Promise<void> {
  const L = src.tiff.levels[plan.level], read = readerOf(src.blob), todo = plan.blocks.slice();
  let done = 0, failed = false;   // 一条车道出错，别的车道手上这块读完就停：不再累加、不再报进度
  const worker = async (): Promise<void> => {
    for (let k = todo.shift(); k !== undefined && !failed; k = todo.shift()) {
      try {
        signal?.throwIfAborted();
        const v = await readBlock(L, k, read, inflate);
        if (failed) return;
        fn(v, L, k);
      } catch (e) { failed = true; throw e; }
      onProgress({ stage, done: ++done, total: plan.blocks.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(POOL, todo.length, Math.max(1, Math.floor(MAX_BLOCK_PX / (L.BW * L.BH)))) }, worker));
}

/**
 * 读完、聚合、打包：返回建好的世界（带第四版快照）、统计与要告诉用户的话。
 * @param water 已解析的水体 GeoJSON（可选）
 * @throws TiffError（读块失败）· AbortError（signal 取消）
 */
export async function runImport(opts: { dem: DemSource; cover?: DemSource | null; water?: unknown; waterName?: string; kind: DemKind; name: string; today: string; radiusKm: number; rivers: DemRivers },
                                onProgress: (p: DemProgress) => void, signal?: AbortSignal): Promise<{ world: World; stats: DemStats; notes: string[] }> {
  const bad = demExtIssue(opts.dem.ext, opts.kind, opts.radiusKm);
  if (bad) throw new Error(bad);
  const { world, grid } = planImport(opts.dem, opts.kind, opts.name, opts.today, opts.radiusKm), notes: string[] = [];
  if (opts.dem.tiff.guessed) notes.push("高程栅格没写坐标系，按经纬度读了");
  const tac = demTacSide(opts.dem.ext, opts.radiusKm);
  if (opts.kind === "tactical" && tac.grown) notes.push(`栅格较短边约 ${tac.short.toFixed(1)} km，不到战术图的下限：图幅放大到了 ${tac.side} km`);
  let lake: Uint8Array | null = null;
  if (opts.water != null) {
    onProgress({ stage: "water", done: 0, total: 1 });
    const scan = scanGeoJSON(opts.water, GEO_CAPS), polys = scan.features.flatMap(f => f.polys);
    if (!polys.length) notes.push(`「${opts.waterName || "水体"}」里没有面要素，没有出湖`);
    else if (!lakeMaskOk(grid)) notes.push("图太大，水体没有画（子格超上限）");
    else {
      const m = lakeMask(grid, polys, GEO_CAPS);
      if (m) { lake = m.mask; if (m.cut) notes.push("水体太复杂，只画了一部分"); }
    }
    if (scan.truncated) notes.push("水体文件太大，只读了前面一部分");
  }
  const acc = demAcc(grid, lake), dp = readPlan(opts.dem, grid, demMinPx(grid)), lgD = levelGeo(opts.dem.tiff, opts.dem.tiff.levels[dp.level]);
  if (!dp.blocks.length) throw new Error("高程栅格与图幅不相交");
  await eachBlock(opts.dem, dp, (v, L, k) => demAdd(acc, v, L.BW, L.BH, (k % L.BX) * L.BW, Math.floor(k / L.BX) * L.BH, lgD, opts.dem.tiff.nodata), "dem", onProgress, signal);
  let cov: Uint32Array | null = null;
  if (opts.cover) {
    const cp = readPlan(opts.cover, grid, COVER_MIN_PX), lgC = levelGeo(opts.cover.tiff, opts.cover.tiff.levels[cp.level]);
    if (!cp.blocks.length) notes.push("地类栅格与图幅不相交，没有用上");
    else {
      cov = coverAcc(grid);
      await eachBlock(opts.cover, cp, (v, L, k) => coverAdd(cov!, grid, v, L.BW, L.BH, (k % L.BX) * L.BW, Math.floor(k / L.BX) * L.BH, lgC), "cover", onProgress, signal);
    }
  }
  onProgress({ stage: "build", done: 0, total: 1 });
  const stats = demFinish(world, acc, cov, opts.rivers);
  const src = [`高程：${opts.dem.name}`, opts.water != null ? `水体：${opts.waterName || "GeoJSON"}` : "", opts.cover ? `地类：${opts.cover.name}` : ""].filter(Boolean).join("；");
  world.meta.说明 = `导入的高程（${src}）。发布前请核对各份数据的许可与署名。`;
  if (stats.filled) notes.push(`${stats.filled} 格没有数据，按最近的格补上`);
  return { world, stats, notes };
}

/**
 * 界面用的动作（LibActions 的 dem 几项）：打开过的文件按 File 对象记着，估算与导入不再读目录。
 * @param deps.importWorld 入库并开图，失败返回 null（它自己报错）
 */
export function demActions(deps: { importWorld(w: World, name: string): Promise<string | null>; today(): string; toast(msg: string): void }) {
  const srcs = new WeakMap<Blob, DemSource>(), waters = new WeakMap<Blob, unknown>();
  const info = (s: DemSource): DemFileInfo => {
    const L = s.tiff.levels[0];
    return { name: s.name, sizeMB: s.blob.size / 1048576, W: L.W, H: L.H, pxSec: s.pxSec, dtype: s.dtype, comp: s.comp, levels: s.tiff.levels.length,
      ext: s.ext, guessed: s.tiff.guessed };
  };
  return {
    /** @throws TiffError（message 给用户看） */
    async demInspect(f: File): Promise<DemFileInfo> { const s = await openSource(f, f.name); srcs.set(f, s); return info(s); },
    /** 读水体 GeoJSON，返回面要素数。@throws SyntaxError（不是 JSON） */
    async demWater(f: File): Promise<number> {
      const raw: unknown = JSON.parse(await f.text());
      waters.set(f, raw);
      return scanGeoJSON(raw, GEO_CAPS).counts.poly;
    },
    demEstimate(dem: File, cover: File | null, kind: DemKind, radiusKm: number): DemEstimate | null {
      const s = srcs.get(dem), c = cover ? srcs.get(cover) : undefined;
      if (!s) return null;
      const { grid } = planImport(s, kind, "", deps.today(), radiusKm), dp = readPlan(s, grid, demMinPx(grid)), cp = c ? readPlan(c, grid, COVER_MIN_PX) : null;
      return { cols: grid.cols, rows: grid.rows, k: grid.k, demBlocks: dp.blocks.length, demMB: dp.bytes / 1048576,
        coverBlocks: cp ? cp.blocks.length : 0, coverMB: cp ? cp.bytes / 1048576 : 0 };
    },
    /** 导入并开图；入库失败返回 false。@throws TiffError · AbortError（signal 取消） */
    async demImport(req: DemImportReq, onProgress: (p: DemProgress) => void, signal: AbortSignal): Promise<boolean> {
      const dem = srcs.get(req.dem) || await openSource(req.dem, req.dem.name);
      const cover = req.cover ? srcs.get(req.cover) || await openSource(req.cover, req.cover.name) : null;
      const water = req.water ? (waters.has(req.water) ? waters.get(req.water) : JSON.parse(await req.water.text())) : undefined;
      const r = await runImport({ dem, cover, water, waterName: req.water?.name, kind: req.kind, name: req.name, today: deps.today(), radiusKm: req.radiusKm, rivers: req.rivers }, onProgress, signal);
      signal.throwIfAborted();
      if (!await deps.importWorld(r.world, req.name)) return false;
      const g = r.world.terrainSnap!, st = r.stats, lakes = st.lakesSurface + st.lakesBed;
      deps.toast(`「${req.name}」导入完成：${req.kind === "tactical" ? "战术图" : "战略图"} ${g.cols}×${g.rows} 格${st.sea ? ` · 海 ${st.sea} 格` : ""}`
        + `${lakes ? ` · 湖 ${lakes} 片` : ""}${st.rivers ? ` · 河 ${st.rivers} 条` : ""}${r.notes.length ? "　" + r.notes.join("；") : ""}`);
      return true;
    }
  };
}
export type DemActions = ReturnType<typeof demActions>;
