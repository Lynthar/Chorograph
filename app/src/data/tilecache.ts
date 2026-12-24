/* 分块精修的块缓存：按 core/tiles.tileKey 内容寻址存块心（每块约 1 MB，一张大陆级图一百多块）。
   与侵蚀场缓存分库：块的写入量大，配额出事只清本库，不连累整场缓存 */
import { createLruStore } from "./lrustore.ts";
import { ERODE_VER } from "../core/erode.ts";
import { TILE_VER } from "../core/tiles.ts";

/** 条目上限：约七张大陆级图的块（每块约 1 MB）。开图要等全图的块到齐，放不下的图每次重开都得重算一分钟 */
export const TILE_CACHE_CAP = 1024;
const S = createLruStore<{ data: Float32Array }>({ db: "yutu2-tilecache", ver: 1, store: "tiles", cap: TILE_CACHE_CAP,
  live: k => k.startsWith(ERODE_VER + "-") && k.endsWith("~t" + TILE_VER), warn: "分块精修缓存不可用（照常重算，不影响功能）：" });

/** 取一块；未命中或任何故障＝null */
export async function tileCacheGet(key: string): Promise<Float32Array | null> { return (await S.get(key))?.data ?? null; }
/** 存一块（尽力而为，永不抛） */
export const tileCachePut = (key: string, data: Float32Array, now?: number): Promise<void> => S.put(key, { data }, now);
/** 整库清空（图库写满时让位） */
export const tileCacheClear = (): Promise<void> => S.clear();
