/* 中尺度稳态缓存：按 core/gen2.mesoKey 内容寻址存稳态解（高程 Float64 + 流向 Int32，整球图约 18 MB），重开图免去 6–30 s 的求解。
   存解本身而不是派生的基底：画抬升的影响带重解要求起点与现算逐位同，降精度就对不上。
   独立成库：侵蚀场缓存开库时会清掉不是侵蚀算法代号开头的键 */
import { createLruStore } from "./lrustore.ts";
import { MESO_VER, type Gen2Sg } from "../core/gen2.ts";

/** 条目上限：几张图来回切换够用，整球图每条约 18 MB */
export const MESO_CACHE_CAP = 6;
const S = createLruStore<Gen2Sg>({ db: "yutu2-mesocache", ver: 1, store: "sg", cap: MESO_CACHE_CAP,
  live: k => k.startsWith("m" + MESO_VER + ":"), warn: "中尺度缓存不可用（照常现算，不影响功能）：" });

/** 取一份稳态解；未命中或任何故障＝null */
export async function mesoCacheGet(key: string): Promise<Gen2Sg | null> { const e = await S.get(key); return e && { h: e.h, rcv: e.rcv }; }
/** 存一份稳态解（尽力而为，永不抛） */
export const mesoCachePut = (key: string, sg: Gen2Sg, now?: number): Promise<void> => S.put(key, { h: sg.h, rcv: sg.rcv }, now);
/** 整库清空（图库写满时让位） */
export const mesoCacheClear = (): Promise<void> => S.clear();
