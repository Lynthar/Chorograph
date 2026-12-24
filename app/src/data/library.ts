/* 浏览器图库：IndexedDB 取代旧版 localStorage——配额从 ~5MB 提到磁盘级，
   世界对象结构化存储（不再字符串化）。数据布局沿袭旧版「索引 + 每图存档槽」的拆分：
   · maps  ：id → 完整世界对象（打开地图才读）
   · meta  ：id → 图库卡片条目（列表页只读这张小表）
   · kv    ：杂项（lastMap / 文件夹句柄 / 文件夹缓存 …）
   库名 yutu2——旧版占用 "yutu"(v1) 存文件夹句柄，同源并存期间不可动它（版本升级会把旧版打崩）。 */
import { normalizeWorld, countsOf, type MapCounts } from "../core/world.ts";
import type { World } from "../core/types.ts";
import { openDB, reqP, txDone } from "./idb.ts";
import { staleError, staleWrite } from "./guard.ts";
import { newId } from "../core/util.ts";
import { fieldCacheClear } from "./fieldcache.ts";
import { mesoCacheClear } from "./mesocache.ts";
import { tileCacheClear } from "./tilecache.ts";

export const LIB_DB = "yutu2";

/** 图库条目（旧版 yutu.maps.v1 索引条目的直接后继；srcLS 记录其 localStorage 出身，供增量迁移判重） */
export interface MapEntry {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  counts: MapCounts;
  thumb?: string | null;
  view?: { lon0: number; lat0: number; degPerPx: number };
  year?: number;
  srcLS?: { id: string; updatedAt: number; entryUpdatedAt: number };
}

/** 保存时一并落的快照字段（视角/纪年/缩略图；迁移另带 srcLS） */
export type EntrySnap = Partial<Pick<MapEntry, "view" | "year" | "thumb" | "srcLS">>;

export interface Library {
  list(): Promise<MapEntry[]>;
  getEntry(id: string): Promise<MapEntry | null>;
  getWorld(id: string): Promise<World | null>;
  /** 同事务读「世界 + 条目」：守卫的基准必须与内存里的这份快照**同源**——分两次读之间的落盘
      会让基准偏新，此后每次写都过守卫，把基于旧快照的内容整份写回去（静默吃掉对方的改动）。
      IDB 对同一 store 的读写事务串行，故这一趟读到的两样必然出自同一时刻。 */
  getWorldAt(id: string): Promise<{ world: World | null; entry: MapEntry | null }>;
  /** 世界规范化后入库；over 可指定 id/时间戳等（迁移用），undefined 值忽略。存储失败（配额等）抛异常。 */
  create(world: unknown, over?: Partial<MapEntry>): Promise<MapEntry>;
  /** 覆写世界并同步条目（名称/统计自动取自世界）；at 可指定 updatedAt（迁移保留旧时间线用）。
      base=本标签上次见到的 updatedAt——给了就在**同事务内**做陈旧写入守卫（guard.ts），
      拦下时抛 staleError 且一字不写。返回落库后的 updatedAt，调用方据此更新基准。 */
  save(id: string, world: World, snap?: EntrySnap, at?: number, base?: number | null): Promise<number>;
  /**
   * 不读就写：世界与条目在本调用栈里交给存储并提交，之后页面停住也落盘（离页那一刻用）。
   * 页面随即销毁时 Chromium 照样落盘；Firefox 要存储那头做完才算，大图来不及（确认框停留的那点时间够它做完）。
   * 条目按本实例上次读到或写下的那份拼，名称、统计与快照字段同 save；返回落库后的 updatedAt。
   * 调用方必须先确认别处没写过这张图：这里不读版本号、不做陈旧写入守卫，别处的改动会被整份盖掉。
   * @returns 本实例没读过也没写过这张图的条目时返回 null，什么都不写
   */
  saveNow(id: string, world: World, snap?: EntrySnap): Promise<number> | null;
  /** 打补丁到条目（undefined 值忽略——与旧版 upsertEntry 同语义）；bump=推更新时间 */
  patchEntry(id: string, patch: Partial<MapEntry>, bump: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  kvGet<T = unknown>(k: string): Promise<T | undefined>;
  kvSet(k: string, v: unknown): Promise<void>;
  kvDel(k: string): Promise<void>;
  close(): void;
}

export function newMapId(): string { return newId("m"); }

/** 只覆盖有值的键（undefined 跳过） */
function applyDefined<T extends object>(dst: T, patch: Partial<T>): T {
  for (const k in patch) if (patch[k] !== undefined) (dst as Record<string, unknown>)[k] = patch[k];
  return dst;
}

/** 图库写遇配额满：清掉三个缓存库（重算得回来，最多能占一个多 GB）再写一次；还是写不进就照抛 */
async function withRoom<T>(write: () => Promise<T>): Promise<T> {
  try { return await write(); }
  catch (e) {
    if ((e as { name?: unknown } | null)?.name !== "QuotaExceededError") throw e;
    console.warn("浏览器存储满了：清空地形缓存后重写图库，下次开图要重算地形");
    await Promise.all([fieldCacheClear(), mesoCacheClear(), tileCacheClear()]);
    return write();
  }
}

export async function openLibrary(dbName: string = LIB_DB): Promise<Library> {
  const db = await openDB(dbName, 1, d => {
    if (!d.objectStoreNames.contains("maps")) d.createObjectStore("maps");
    if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta", { keyPath: "id" });
    if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
  });

  /* 本实例上次读到或写下的条目：saveNow 不读库，靠它拼条目。本实例的每条写路径都要更新它，
     漏一条＝离页那一笔把本标签自己刚写的缩略图、视角等倒回旧值 */
  const seen = new Map<string, MapEntry>();
  const lib: Library = {
    async list() {
      const all = await reqP<MapEntry[]>(db.transaction("meta", "readonly").objectStore("meta").getAll());
      return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    },
    async getEntry(id) {
      return (await reqP(db.transaction("meta", "readonly").objectStore("meta").get(id))) as MapEntry ?? null;
    },
    async getWorld(id) {
      return (await reqP(db.transaction("maps", "readonly").objectStore("maps").get(id))) as World ?? null;
    },
    async getWorldAt(id) {
      const t = db.transaction(["maps", "meta"], "readonly");   // 一个事务读两个 store＝内容与版本同源
      const world = (await reqP(t.objectStore("maps").get(id))) as World ?? null;
      const entry = (await reqP(t.objectStore("meta").get(id))) as MapEntry ?? null;
      if (entry) seen.set(id, { ...entry });
      return { world, entry };
    },
    async create(world, over = {}) {
      const w = normalizeWorld(world);
      const now = Date.now();
      const entry = applyDefined<MapEntry>({
        id: newMapId(), name: (w.meta && w.meta.名称) || "未命名",
        createdAt: now, updatedAt: now, counts: countsOf(w), thumb: null
      }, over);
      await withRoom(async () => {
        const t = db.transaction(["maps", "meta"], "readwrite");
        t.objectStore("maps").put(w, entry.id);
        t.objectStore("meta").put(entry);
        await txDone(t);
      });
      seen.set(entry.id, { ...entry });
      return entry;
    },
    save(id, world, snap = {}, at, base) {
      return withRoom(async () => {
        /* 读比写同事务（IDB 对同一 store 的 readwrite 事务串行）＝守卫真原子；
           ⚠ 先读后写：拦下时 t.abort() 才有东西可回滚，原先「先 put maps 再读 meta」拦不干净。 */
        const t = db.transaction(["maps", "meta"], "readwrite");
        const metaStore = t.objectStore("meta");
        const e = (await reqP(metaStore.get(id))) as MapEntry | undefined;
        if (staleWrite(base, e ? e.updatedAt : null)) {
          t.abort();   // ⚠ 不能再走 txDone：abort 会让它 reject，没人 await 即成 unhandled rejection
          throw staleError({ base: base as number, cur: (e as MapEntry).updatedAt });
        }
        const now = at ?? Date.now();
        /* 条目不存在＝这张图已被移出图库（另一处删了）。原先只 put maps 不写 meta，留下的是
           列表里看不见、却占着配额的孤儿 world，底栏还报「已自动保存」＝假已保存（审计修过的
           同一类症）。按守卫「无证据不拦」之规，这里把条目一并重建＝把图恢复回图库。 */
        const ent: MapEntry = e ?? { id, name: "未命名", createdAt: now, updatedAt: now, counts: countsOf(world), thumb: null };
        ent.name = (world.meta && world.meta.名称) || "未命名";
        ent.counts = countsOf(world);
        applyDefined(ent, snap);
        ent.updatedAt = now;
        t.objectStore("maps").put(world, id);
        metaStore.put(ent);
        t.commit();   // 写完就提交：离页时这一单若还在途，等不到页面自己收尾
        await txDone(t);
        seen.set(id, { ...ent });
        return now;
      });
    },
    saveNow(id, world, snap = {}) {
      const prev = seen.get(id);
      if (!prev) return null;
      let ent: MapEntry, done: Promise<void>;
      try {   // 同步抛（克隆失败、连接已关）也走返回的 promise：调用方在 beforeunload 里，抛出去就不弹确认框了
        ent = applyDefined<MapEntry>({ ...prev, name: (world.meta && world.meta.名称) || "未命名", counts: countsOf(world) }, snap);
        ent.updatedAt = Date.now();
        const t = db.transaction(["maps", "meta"], "readwrite");
        t.objectStore("maps").put(world, id);
        t.objectStore("meta").put(ent);
        done = txDone(t);
        t.commit();
      } catch (e) { return Promise.reject(e); }
      return done.then(() => { seen.set(id, ent); return ent.updatedAt; });
    },
    async patchEntry(id, patch, bump) {
      const t = db.transaction("meta", "readwrite");
      const store = t.objectStore("meta");
      const e = (await reqP(store.get(id))) as MapEntry | undefined;
      if (!e) return;
      applyDefined(e, patch);
      if (bump) e.updatedAt = Date.now();
      store.put(e);
      await txDone(t);
      seen.set(id, { ...e });
    },
    async remove(id) {
      const t = db.transaction(["maps", "meta", "kv"], "readwrite");
      t.objectStore("maps").delete(id);
      t.objectStore("meta").delete(id);
      const kv = t.objectStore("kv");
      if ((await reqP(kv.get("lastMap"))) === id) kv.delete("lastMap");
      await txDone(t);
      seen.delete(id);
    },
    async kvGet(k) { return (await reqP(db.transaction("kv", "readonly").objectStore("kv").get(k))) as never; },
    async kvSet(k, v) {
      const t = db.transaction("kv", "readwrite");
      t.objectStore("kv").put(v, k);
      await txDone(t);
    },
    async kvDel(k) {
      const t = db.transaction("kv", "readwrite");
      t.objectStore("kv").delete(k);
      await txDone(t);
    },
    close() { db.close(); }
  };
  return lib;
}
