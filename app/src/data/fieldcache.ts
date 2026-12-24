/* 侵蚀细分场缓存：按「算法代号＋输入内容」寻址（core/erode.erodeKey）存 Worker 算好的场。侵蚀是确定性纯函数——命中＝与重算逐位同一结果，
   开图、撤销、拨回看过的年份免去一两秒的重算。独立成库、不并进图库的 yutu2：那边有版本守卫与多标签语义要护，这里是内容寻址的幂等写，无冲突可言。
   单条随档位悬殊（战术工作档约 10.6 MB、精修场约 79 MB），上限因此只有几条 */
import { createLruStore } from "./lrustore.ts";
import { ERODE_VER } from "../core/erode.ts";
import type { ElevField } from "../core/elev.ts";

export const FIELD_CACHE_CAP = 8;
const S = createLruStore<Pick<ElevField, "data" | "cols" | "rows" | "step" | "bb">>({ db: "yutu2-fieldcache", ver: 2, store: "fields", cap: FIELD_CACHE_CAP,
  live: k => k.startsWith(ERODE_VER + "-"), warn: "侵蚀场缓存不可用（照常重算，不影响功能）：" });

/** 取一份场；未命中或任何故障＝null */
export async function fieldCacheGet(key: string): Promise<ElevField | null> {
  const e = await S.get(key);
  return e && { data: e.data, eroded: true, cols: e.cols, rows: e.rows, step: e.step, bb: e.bb };   // 只存侵蚀产出
}
/** 存一份场（尽力而为，永不抛） */
export const fieldCachePut = (key: string, f: ElevField, now?: number): Promise<void> =>
  S.put(key, { data: f.data, cols: f.cols, rows: f.rows, step: f.step, bb: f.bb }, now);
/** 整库清空（图库写满时让位） */
export const fieldCacheClear = (): Promise<void> => S.clear();
