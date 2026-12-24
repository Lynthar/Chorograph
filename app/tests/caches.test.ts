/* 三个场缓存（data/fieldcache、tilecache、mesocache）共守的约：库名、表名与版本，开库按代号清场，写不进去整库清空且不抛。
   改了哪一条，用户本机已有的缓存要么作废、要么旧代的场还魂 */
import "fake-indexeddb/auto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ERODE_VER } from "../src/core/erode.ts";
import { MESO_VER } from "../src/core/gen2.ts";
import { TILE_VER } from "../src/core/tiles.ts";
import { fieldCacheGet, fieldCachePut } from "../src/data/fieldcache.ts";
import { openDB, reqP, txDone } from "../src/data/idb.ts";
import { mesoCacheGet, mesoCachePut } from "../src/data/mesocache.ts";
import { TILE_CACHE_CAP, tileCacheGet, tileCachePut } from "../src/data/tilecache.ts";

const F32 = (k: number): Float32Array => Float32Array.from({ length: 16 }, (_, i) => k + i / 3);
const FIELD = (k: number) => ({ data: F32(k), cols: 4, rows: 4, step: 0.25, bb: { lonMin: 1, lonMax: 2, latMin: 3, latMax: 4 }, eroded: true });
const SG = (k: number) => ({ h: Float64Array.from({ length: 16 }, (_, i) => k + i / 3), rcv: Int32Array.from({ length: 16 }, (_, i) => i) });
interface Cache { db: string; ver: number; store: string; live: (tag: string) => string; stale: string[]; rec: (k: number) => object; val: (k: number) => unknown;
  get: (k: string) => Promise<unknown>; put: (k: string, v: never, now?: number) => Promise<void> }
const CACHES: Record<string, Cache> = {
  侵蚀场: { db: "yutu2-fieldcache", ver: 2, store: "fields", live: t => `${ERODE_VER}-${t}`, stale: ["e旧代-a-b", `${ERODE_VER}x-a`], rec: FIELD, val: FIELD, get: fieldCacheGet, put: fieldCachePut },
  分块: { db: "yutu2-tilecache", ver: 1, store: "tiles", live: t => `${ERODE_VER}-${t}~t${TILE_VER}`, stale: [`e旧代-a~t${TILE_VER}`, `${ERODE_VER}-a~t0`], rec: k => ({ data: F32(k) }), val: F32, get: tileCacheGet, put: tileCachePut },
  中尺度: { db: "yutu2-mesocache", ver: 1, store: "sg", live: t => `m${MESO_VER}:${t}`, stale: ["m0:a", `m${MESO_VER}x:a`], rec: SG, val: SG, get: mesoCacheGet, put: mesoCachePut }
};
const keysOf = async (c: Cache): Promise<[string[], string[]]> => {
  const raw = await openDB(c.db, c.ver, () => {}), t = raw.transaction([c.store, "touch"], "readonly");
  const r = await Promise.all([c.store, "touch"].map(s => reqP(t.objectStore(s).getAllKeys()))) as [string[], string[]];
  raw.close();
  return r;
};

for (const [name, c] of Object.entries(CACHES)) describe(`${name}缓存`, () => {
  /* ⚠ 开库只在头一次取用时整理一遍：这一条必须排在最前 */
  it("本机已有的库照用：当代的存货命中，代号不同的连同时间戳一起清掉；没有时间戳的补一条，否则永远轮不到淘汰", async () => {
    const raw = await openDB(c.db, c.ver, d => {
      d.createObjectStore(c.store, { keyPath: "key" });
      d.createObjectStore("touch", { keyPath: "key" }).createIndex("t", "t");
    });
    const t = raw.transaction([c.store, "touch"], "readwrite");
    for (const key of [c.live("留"), ...c.stale]) { t.objectStore(c.store).put({ key, ...c.rec(7) }); t.objectStore("touch").put({ key, t: 5 }); }
    t.objectStore(c.store).put({ key: c.live("无戳"), ...c.rec(8) });
    await txDone(t);
    raw.close();
    assert.deepStrictEqual(await c.get(c.live("留")), c.val(7));
    const want = [c.live("无戳"), c.live("留")].sort();
    assert.deepStrictEqual((await keysOf(c)).map(k => k.sort()), [want, want]);
  });
  it("存进去的取出来逐位一致；没存过的＝null", async () => {
    await c.put(c.live("往返"), c.val(3) as never);
    assert.deepStrictEqual(await c.get(c.live("往返")), c.val(3));
    assert.strictEqual(await c.get(c.live("没存过")), null);
  });
  it("写不进去：不抛，整库清空让出余量，只报一次警", async t => {
    const warn = t.mock.method(console, "warn", () => {});
    const bad = (name === "分块" ? () => {} : { ...(c.val(1) as object), data: () => {}, h: () => {} }) as never;   // 函数过不了结构化克隆
    await c.put(c.live("坏"), bad);
    await c.put(c.live("坏"), bad);
    assert.strictEqual(warn.mock.callCount(), 1);
    assert.ok(String(warn.mock.calls[0].arguments[0]).includes("缓存不可用"));
    assert.deepStrictEqual(await keysOf(c), [[], []]);
    await c.put(c.live("再存"), c.val(2) as never);
    assert.deepStrictEqual(await c.get(c.live("再存")), c.val(2), "清空之后照样能存");
  });
});

describe("分块缓存的上限", () => {
  it("超出上限按时间戳淘汰最旧的，场与时间戳两张表一起删", async () => {
    const c = CACHES.分块, raw = await openDB(c.db, c.ver, () => {}), t = raw.transaction([c.store, "touch"], "readwrite");
    for (const s of [c.store, "touch"]) t.objectStore(s).clear();
    for (let i = 0; i < TILE_CACHE_CAP; i++) { const key = c.live("n" + i); t.objectStore(c.store).put({ key, data: F32(i) }); t.objectStore("touch").put({ key, t: 1000 + i }); }
    await txDone(t);
    raw.close();
    await tileCachePut(c.live("新"), F32(1), 9_000_000);
    const [a, b] = await keysOf(c);
    assert.strictEqual(a.length, TILE_CACHE_CAP);
    assert.deepStrictEqual([...a].sort(), [...b].sort());
    assert.ok(!a.includes(c.live("n0")) && a.includes(c.live("n1")) && a.includes(c.live("新")));
  });
});
