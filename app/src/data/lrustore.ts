/* 按内容键寻址的性能缓存：一个库两张表，记录表存大块数据，touch 表存 LRU 时间戳。
   是性能层不是数据层：任何失败（无 indexedDB、私隐模式拒开库、配额）一律静默降级为「未命中→照旧重算」，不进用户回执，console.warn 只响一次。
   ⚠ 时间戳绝不写进记录：IDB 整条覆盖，命中一次就把整份场重写一遍（精修场单条约 79 MB） */
import { clearStores, openDB, reqP, txDone } from "./idb.ts";

export interface LruStore<R extends object> {
  /** 取（时间戳背拍更新，不占取用延迟）；未命中或任何故障＝null */
  get(key: string): Promise<R | null>;
  /** 存（尽力而为，永不抛；now 可注入供测试定次序）。超上限淘汰时间戳最旧的；写不进去就整库清空，把余量让给图库 */
  put(key: string, rec: R, now?: number): Promise<void>;
  /** 整库清空，把地方让给图库（尽力而为，永不抛） */
  clear(): Promise<void>;
}

/**
 * @param db 库名（每种缓存独立成库：清场与清空只动自己）
 * @param ver 库版本
 * @param store 记录表的名字
 * @param cap 条目上限
 * @param live 键是不是当代的：开库时别的存货一律清掉，留着会让旧算法的结果还魂
 * @param warn 出故障时那一句告警
 */
export function createLruStore<R extends object>({ db: DB, ver, store, cap, live, warn }:
  { db: string; ver: number; store: string; cap: number; live: (key: string) => boolean; warn: string }): LruStore<R> {
  const STORES = [store, "touch"];
  let dbP: Promise<IDBDatabase | null> | null = null, warned = false;
  const moan = (e: unknown): void => { if (!warned) { warned = true; console.warn(warn, e); } };
  const open = (): Promise<IDBDatabase | null> => dbP ??= (async () => {
    if (typeof indexedDB === "undefined") return null;
    try {
      const db = await openDB(DB, ver, d => {
        if (!d.objectStoreNames.contains(store)) d.createObjectStore(store, { keyPath: "key" });
        if (!d.objectStoreNames.contains("touch")) d.createObjectStore("touch", { keyPath: "key" }).createIndex("t", "t");
      });
      /* 开库整理，等它做完再放行头一次取用：清掉不是当代的，touch 与记录表对齐（没有时间戳的按最旧补一条，排在淘汰队首）。键游标不掏值 */
      const t = db.transaction(STORES, "readwrite"), sr = t.objectStore(store), st = t.objectStore("touch"), bare = new Set<string>();
      const qr = sr.openKeyCursor();
      qr.onsuccess = () => {
        const c = qr.result;
        if (c) { const k = String(c.key); if (live(k)) bare.add(k); else sr.delete(c.key); c.continue(); return; }
        const qt = st.openKeyCursor();
        qt.onsuccess = () => {
          const d = qt.result;
          if (d) { if (!bare.delete(String(d.key))) st.delete(d.key); d.continue(); } else for (const key of bare) st.add({ key, t: 0 });
        };
      };
      await txDone(t);
      return db;
    } catch (e) { moan(e); return null; }
  })();
  const clear = async (): Promise<void> => {
    const db = await open();
    if (db) try { await clearStores(db, STORES); } catch (e) { moan(e); }
  };
  return {
    clear,
    async get(key) {
      const db = await open();
      if (!db) return null;
      try {
        const e = await reqP<R | undefined>(db.transaction(store, "readonly").objectStore(store).get(key));
        if (!e) return null;
        void (async () => {
          try { const t = db.transaction("touch", "readwrite"); t.objectStore("touch").put({ key, t: Date.now() }); await txDone(t); } catch { /* 次序略旧，无碍 */ }
        })();
        return e;
      } catch (e) { moan(e); return null; }
    },
    async put(key, rec, now = Date.now()) {
      const db = await open();
      if (!db) return;
      try {
        const t = db.transaction(STORES, "readwrite");
        t.objectStore(store).put({ ...rec, key });
        t.objectStore("touch").put({ key, t: now });
        await txDone(t);
        const t2 = db.transaction(STORES, "readwrite"), sr = t2.objectStore(store), st = t2.objectStore("touch");
        let drop = (await reqP(sr.count())) - cap;
        if (drop > 0) {
          const q = st.index("t").openKeyCursor();   // t 升序＝最旧在前
          q.onsuccess = () => {
            const c = q.result;
            if (!c || drop <= 0) return;
            sr.delete(c.primaryKey); st.delete(c.primaryKey); drop--;
            c.continue();
          };
        }
        await txDone(t2);
      } catch (e) {
        moan(e);
        await clear();
      }
    }
  };
}
