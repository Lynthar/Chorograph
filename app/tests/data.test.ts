/* 数据层测试：IndexedDB 图库 / localStorage 旧档迁移 / 文件夹图库。
   indexedDB 由 fake-indexeddb 提供（纯 JS devDependency，进程内内存实现——node --test
   每个文件独立进程，互不污染）；目录句柄用 40 行内存替身实现 folder.ts 的结构面。 */
import "fake-indexeddb/auto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openLibrary, newMapId, type Library } from "../src/data/library.ts";
import { migrateFromLocalStorage, migrateFolderHandle, type LSLike } from "../src/data/migrate.ts";
import { fcachePatch, fcacheRemove, folderCreate, folderList, folderMtime, folderReadWorld, folderRemove,
  folderReadWorldAt, folderUniqueFilename, folderWriteWorld, type DirHandleLike, type FolderCache, type FolderCacheEntry } from "../src/data/folder.ts";
import { isStaleError, staleError, staleWrite } from "../src/data/guard.ts";
import { openDB, reqP, txDone } from "../src/data/idb.ts";
import { calendarOf, parseTemplates, pickCalendarCfg, removeTemplate, upsertTemplate, type CalTemplate } from "../src/data/calstore.ts";
import { createTabSync, tabMapKey, TAB_WARN_OPEN, TAB_WARN_SAVED, type TabHello, type TabMsg } from "../src/data/tabsync.ts";

let seq = 0;
const freshLib = () => openLibrary("test-db-" + (++seq));
const mkLS = (obj: Record<string, string>): LSLike => ({ getItem: k => (k in obj ? obj[k] : null) });

/* —— 内存目录句柄（folder.ts 结构面的测试替身；_reads 计数用于断言缓存避免重读） —— */
function memDir(name = "地图夹", init: Record<string, string> = {}) {
  let clock = 1000;
  const files: Record<string, string> = { ...init };
  const mt: Record<string, number> = {};
  for (const k of Object.keys(files)) mt[k] = ++clock;
  let reads = 0;
  const fileHandle = (fn: string) => ({
    kind: "file",
    async getFile() { return { lastModified: mt[fn], async text() { reads++; return files[fn]; } }; },
    async createWritable() {
      let buf = "";
      return { async write(d: string) { buf = d; }, async close() { files[fn] = buf; mt[fn] = ++clock; }, async abort() { buf = ""; } };
    }
  });
  const dir = {
    name,
    async *entries(): AsyncGenerator<[string, { kind: string }]> {
      for (const fn of Object.keys(files))
        yield fn.endsWith("/") ? [fn.slice(0, -1), { kind: "directory" }] : [fn, fileHandle(fn)];
    },
    async getFileHandle(fn: string, opts?: { create?: boolean }) {
      if (!(fn in files)) {
        if (!opts?.create) throw new Error("NotFound");
        files[fn] = ""; mt[fn] = ++clock;
      }
      return fileHandle(fn);
    },
    async removeEntry(fn: string) { if (!(fn in files)) { const e = new Error("NotFound"); e.name = "NotFoundError"; throw e; } delete files[fn]; },   // 名字对齐真 DOMException（folderRemove 按 name 判幂等）
    _touch(fn: string, content: string) { files[fn] = content; mt[fn] = ++clock; },
    _files: files,
    get _reads() { return reads; }
  };
  return dir as DirHandleLike & typeof dir;
}

describe("IndexedDB 图库", () => {
  it("create → list → getWorld 往返；入库即规范化", async () => {
    const lib = await freshLib();
    const e = await lib.create({ meta: { 名称: "甲图" }, nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }, { id: "e", type: "event", lon: 1, lat: 2 }],
      units: [{ id: "u", kind: "recon", track: [{ t: 2, lon: 0, lat: 0 }, { t: 1, lon: 1, lat: 1 }] }] });
    assert.match(e.id, /^m[a-z0-9]+$/);
    assert.strictEqual(e.name, "甲图");
    assert.deepStrictEqual(e.counts, { nodes: 1, events: 1, factions: 0 });
    const w = await lib.getWorld(e.id);
    assert.ok(Array.isArray(w!.factions), "入库前应过 normalizeWorld");
    assert.deepStrictEqual(w!.units[0].track.map(p => p.t), [1, 2]);
    const ls = await lib.list();
    assert.strictEqual(ls.length, 1);
    assert.strictEqual((await lib.getWorld("不存在")), null);
    lib.close();
  });
  it("列表按 updatedAt 倒序；over 可锁定 id/时间戳", async () => {
    const lib = await freshLib();
    await lib.create({ meta: { 名称: "旧" }, nodes: [] }, { id: "m1", updatedAt: 100 });
    await lib.create({ meta: { 名称: "新" }, nodes: [] }, { id: "m2", updatedAt: 300 });
    await lib.create({ meta: { 名称: "中" }, nodes: [] }, { id: "m3", updatedAt: 200 });
    assert.deepStrictEqual((await lib.list()).map(e => e.name), ["新", "中", "旧"]);
    lib.close();
  });
  it("save 覆写世界并同步 名称/统计/快照，推 updatedAt（可用 at 指定）", async () => {
    const lib = await freshLib();
    const e = await lib.create({ meta: { 名称: "原名" }, nodes: [] }, { updatedAt: 100 });
    await lib.save(e.id, { meta: { 名称: "改名" }, factions: [], nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }], edges: [], decor: [], terrainOverrides: [], units: [] },
      { view: { lon0: 5, lat0: 6, degPerPx: 0.1 }, year: 3100 }, 999);
    const e2 = (await lib.getEntry(e.id))!;
    assert.strictEqual(e2.name, "改名");
    assert.strictEqual(e2.counts.nodes, 1);
    assert.strictEqual(e2.updatedAt, 999);
    assert.deepStrictEqual(e2.view, { lon0: 5, lat0: 6, degPerPx: 0.1 });
    assert.strictEqual(e2.year, 3100);
    lib.close();
  });
  it("patchEntry：undefined 跳过（旧版 upsertEntry 语义）；bump 才推时间", async () => {
    const lib = await freshLib();
    const e = await lib.create({ meta: { 名称: "图" }, nodes: [] }, { updatedAt: 100 });
    await lib.patchEntry(e.id, { thumb: "data:1", year: undefined }, false);
    let e2 = (await lib.getEntry(e.id))!;
    assert.strictEqual(e2.thumb, "data:1");
    assert.ok(!("year" in e2) || e2.year === undefined);
    assert.strictEqual(e2.updatedAt, 100, "bump=false 不动 updatedAt");
    await lib.patchEntry(e.id, { year: 3200 }, true);
    e2 = (await lib.getEntry(e.id))!;
    assert.ok(e2.updatedAt > 100, "bump=true 推 updatedAt");
    await lib.patchEntry("不存在", { year: 1 }, true);   // 静默无事
    lib.close();
  });
  it("remove 同时清世界与条目，lastMap 指向它时一并清", async () => {
    const lib = await freshLib();
    const e = await lib.create({ meta: { 名称: "删我" }, nodes: [] });
    await lib.kvSet("lastMap", e.id);
    await lib.remove(e.id);
    assert.strictEqual(await lib.getWorld(e.id), null);
    assert.strictEqual(await lib.getEntry(e.id), null);
    assert.strictEqual(await lib.kvGet("lastMap"), undefined);
    lib.close();
  });
  it("kv 存取删（含结构化对象）", async () => {
    const lib = await freshLib();
    await lib.kvSet("foldercache", { 夹: { "a.json": { name: "甲" } } });
    assert.deepStrictEqual(await lib.kvGet("foldercache"), { 夹: { "a.json": { name: "甲" } } });
    await lib.kvDel("foldercache");
    assert.strictEqual(await lib.kvGet("foldercache"), undefined);
    lib.close();
  });
  it("newMapId 形如旧版 m 前缀 base36", () => {
    for (let i = 0; i < 20; i++) assert.match(newMapId(), /^m[a-z0-9]{6,}$/);
  });
});

describe("localStorage 旧档迁移", () => {
  const OLD_IDX = [
    { id: "lsA", name: "甲", createdAt: 10, updatedAt: 1000, thumb: "data:a", view: { lon0: 1, lat0: 2, degPerPx: 0.06 }, year: 3100 },
    { id: "lsB", name: "乙", createdAt: 20, updatedAt: 2000 }
  ];
  const WORLDS: Record<string, string> = {
    "yutu.maps.v1": JSON.stringify(OLD_IDX),
    "yutu.map.lsA": JSON.stringify({ meta: { 名称: "甲图" }, nodes: [{ id: "n", type: "city", lon: 1, lat: 2 }] }),
    "yutu.map.lsB": JSON.stringify({ meta: { 名称: "乙图" }, nodes: [] })
  };
  it("全新导入：条目保留旧时间线/缩略图/视角，世界规范化入库；重跑幂等", async () => {
    const lib = await freshLib();
    const r1 = await migrateFromLocalStorage(lib, mkLS(WORLDS));
    assert.deepStrictEqual(r1, { imported: 2, updated: 0, skipped: 0 });
    const es = await lib.list();
    assert.strictEqual(es.length, 2);
    const a = es.find(e => e.srcLS!.id === "lsA")!;
    assert.strictEqual(a.name, "甲图");             // 名称以世界 meta 为准
    assert.strictEqual(a.createdAt, 10);
    assert.strictEqual(a.updatedAt, 1000);
    assert.strictEqual(a.thumb, "data:a");
    assert.deepStrictEqual(a.view, { lon0: 1, lat0: 2, degPerPx: 0.06 });
    assert.strictEqual(a.year, 3100);
    assert.deepStrictEqual(a.srcLS, { id: "lsA", updatedAt: 1000, entryUpdatedAt: 1000 });
    assert.ok(Array.isArray((await lib.getWorld(a.id))!.factions));
    const r2 = await migrateFromLocalStorage(lib, mkLS(WORLDS));
    assert.deepStrictEqual(r2, { imported: 0, updated: 0, skipped: 2 });
    assert.strictEqual((await lib.list()).length, 2);
    lib.close();
  });
  it("旧版又改过且新库未动 → 增量覆入；新库动过 → 保守跳过", async () => {
    const lib = await freshLib();
    await migrateFromLocalStorage(lib, mkLS(WORLDS));
    const bumped = {
      ...WORLDS,
      "yutu.maps.v1": JSON.stringify([{ ...OLD_IDX[0], updatedAt: 5000 }, OLD_IDX[1]]),
      "yutu.map.lsA": JSON.stringify({ meta: { 名称: "甲图改" }, nodes: [] })
    };
    const r = await migrateFromLocalStorage(lib, mkLS(bumped));
    assert.deepStrictEqual(r, { imported: 0, updated: 1, skipped: 1 });
    const a = (await lib.list()).find(e => e.srcLS!.id === "lsA")!;
    assert.strictEqual(a.name, "甲图改");
    assert.strictEqual(a.updatedAt, 5000);
    assert.deepStrictEqual(a.srcLS, { id: "lsA", updatedAt: 5000, entryUpdatedAt: 5000 });
    // 新库侧编辑过（updatedAt 偏离 entryUpdatedAt）→ 即便旧版更新也不覆盖
    await lib.patchEntry(a.id, { name: "本地改名" }, true);
    const again = { ...bumped, "yutu.maps.v1": JSON.stringify([{ ...OLD_IDX[0], updatedAt: 9000 }, OLD_IDX[1]]) };
    const r2 = await migrateFromLocalStorage(lib, mkLS(again));
    assert.deepStrictEqual(r2, { imported: 0, updated: 0, skipped: 2 });
    assert.strictEqual(((await lib.getEntry(a.id))!).name, "本地改名");
    lib.close();
  });
  it("列表之后、写入之前新库被另一处保存：迁移按陈旧跳过，不把新库倒回旧来源", async () => {
    const lib = await freshLib();
    await migrateFromLocalStorage(lib, mkLS(WORLDS));
    const bumped = { ...WORLDS, "yutu.maps.v1": JSON.stringify([{ ...OLD_IDX[0], updatedAt: 5000 }, OLD_IDX[1]]) };
    let raced = false;
    const racing: typeof lib = { ...lib, async save(id, w, snap, at, base) {
      if (!raced) { raced = true; await lib.save(id, { meta: { 名称: "新库新改" }, nodes: [{ id: "new-user-edit", type: "city", lon: 0, lat: 0 }] } as never, {}, 30000, base); }
      return lib.save(id, w, snap, at, base);
    } };
    const r = await migrateFromLocalStorage(racing, mkLS(bumped));
    assert.deepStrictEqual(r, { imported: 0, updated: 0, skipped: 2 });
    const a = (await lib.list()).find(e => e.srcLS!.id === "lsA")!;
    assert.strictEqual(a.updatedAt, 30000, "版本不倒退");
    assert.deepStrictEqual((await lib.getWorld(a.id))!.nodes.map(n => n.id), ["new-user-edit"]);
    lib.close();
  });
  it("坏档跳过不炸；索引坏 JSON 视为无旧档", async () => {
    const lib = await freshLib();
    const r = await migrateFromLocalStorage(lib, mkLS({
      "yutu.maps.v1": JSON.stringify([{ id: "ok", updatedAt: 1 }, { id: "lost", updatedAt: 2 }, { id: "bad", updatedAt: 3 }]),
      "yutu.map.ok": JSON.stringify({ meta: {}, nodes: [] }),
      "yutu.map.bad": "{烂"
    }));
    assert.deepStrictEqual(r, { imported: 1, updated: 0, skipped: 2 });
    assert.deepStrictEqual(await migrateFromLocalStorage(lib, mkLS({ "yutu.maps.v1": "『非法" })), { imported: 0, updated: 0, skipped: 0 });
    lib.close();
  });
  it("带校验问题的旧档照收不拒（致命项也算）：只多一个计数与控制台一条，已迁过的不再念", async t => {
    const warn = t.mock.method(console, "warn", () => {});
    const ls = { "yutu.maps.v1": JSON.stringify([{ id: "a", updatedAt: 1 }, { id: "b", name: "乙", updatedAt: 1 }, { id: "c", updatedAt: 1 }]),
      "yutu.map.a": JSON.stringify({ meta: { 名称: "甲图" }, nodes: [{ id: "n", type: "city", lon: 1, lat: 2, since: 5, until: 3 }] }),
      "yutu.map.b": JSON.stringify({ meta: {}, nodes: [null, { id: "n", type: "city", lon: 1, lat: 2 }] }),
      "yutu.map.c": JSON.stringify({ meta: { 名称: "丙图" }, nodes: [] }) };
    const lib = await freshLib();
    assert.deepStrictEqual(await migrateFromLocalStorage(lib, mkLS(ls)), { imported: 3, updated: 0, skipped: 0, flagged: 2 });
    assert.deepStrictEqual(warn.mock.calls.map(c => c.arguments[0]), [
      "迁移「甲图」有 1 条提示：\nnodes[0]：起讫倒置（起 5 ≥ 讫 3），该项在任何时刻都不会出现",
      "迁移「乙」有 1 条提示：\nnodes[0]：成员不是对象"]);
    const es = await lib.list(), b = await lib.getWorld(es.find(e => e.srcLS!.id === "b")!.id), a = await lib.getWorld(es.find(e => e.srcLS!.id === "a")!.id);
    assert.deepStrictEqual(b!.nodes.map(n => n.id), ["n"], "同旧规：坏成员由规范化剔掉，图照收");
    assert.deepStrictEqual([a!.nodes[0].since, a!.nodes[0].until], [5, 3], "数据不替写手改");
    assert.deepStrictEqual(await migrateFromLocalStorage(lib, mkLS(ls)), { imported: 0, updated: 0, skipped: 3 });
    assert.strictEqual(warn.mock.callCount(), 2);
    lib.close();
  });
  it("更老的单槽自动存档：无索引时导入一次，幂等", async () => {
    const lib = await freshLib();
    const ls = mkLS({ "yutu.autosave.v1": JSON.stringify({ meta: { 名称: "单槽" }, nodes: [] }) });
    assert.deepStrictEqual(await migrateFromLocalStorage(lib, ls), { imported: 1, updated: 0, skipped: 0 });
    assert.deepStrictEqual(await migrateFromLocalStorage(lib, ls), { imported: 0, updated: 0, skipped: 0 });
    const es = await lib.list();
    assert.strictEqual(es.length, 1);
    assert.strictEqual(es[0].name, "单槽");
    lib.close();
  });
  it("旧文件夹句柄：旧库不存在 → no-op 且不隐式创建", async () => {
    const lib = await freshLib();
    assert.strictEqual(await migrateFolderHandle(lib), false);
    const dbs = await indexedDB.databases();
    assert.ok(!dbs.some(d => d.name === "yutu"), "不应把旧库 yutu 创建出来");
    lib.close();
  });
  it("旧文件夹句柄：存在则拷入新库 kv，已有则不重拷", async () => {
    const old = await openDB("yutu", 1, d => d.createObjectStore("kv"));
    const t = old.transaction("kv", "readwrite");
    t.objectStore("kv").put({ name: "我的地图夹", kind: "directory" }, "libDir");
    await txDone(t);
    old.close();
    const lib = await freshLib();
    assert.strictEqual(await migrateFolderHandle(lib), true);
    assert.deepStrictEqual(await lib.kvGet("libDir"), { name: "我的地图夹", kind: "directory" });
    assert.strictEqual(await migrateFolderHandle(lib), false);
    lib.close();
  });
});

describe("文件夹图库", () => {
  const W = (名称: string) => JSON.stringify({ meta: { 名称 }, nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] });
  it("folderList：只列 .json 文件；名称/统计读自文件并回写缓存；mtime 未变不重读", async () => {
    const dir = memDir("夹", { "甲.json": W("玄甲图"), "乙.json": W("乙图"), "备注.txt": "x", "子目录/": "" });
    const cache: Record<string, FolderCacheEntry> = {};
    const onCache = (fn: string, p: Partial<FolderCacheEntry>) => { fcachePatch({ 夹: cache }, "夹", fn, p); };
    let ls = (await folderList(dir, cache, onCache)).maps;
    assert.deepStrictEqual(ls.map(e => e.id).sort(), ["乙.json", "甲.json"]);
    assert.strictEqual(ls.find(e => e.id === "甲.json")!.name, "玄甲图");
    assert.strictEqual(ls.find(e => e.id === "甲.json")!.counts.nodes, 1);
    const readsAfterFirst = dir._reads;
    ls = (await folderList(dir, cache, onCache)).maps;
    assert.strictEqual(dir._reads, readsAfterFirst, "缓存命中不应再读文件");
    dir._touch("乙.json", W("乙图新"));
    ls = (await folderList(dir, cache, onCache)).maps;
    assert.strictEqual(dir._reads, readsAfterFirst + 1, "外部改过的文件读一次刷新");
    assert.strictEqual(ls[0].id, "乙.json", "按修改时间倒序");
    assert.strictEqual(ls[0].name, "乙图新");
  });
  it("列到一半文件夹失效：已列出的照给，连同出的错；列完了与空文件夹都没有错", async () => {
    const dir = memDir("夹", { "甲.json": W("甲图") });
    const gone = { ...dir, async *entries() { yield* dir.entries(); throw new Error("找不到文件夹"); } } as typeof dir;
    const r = await folderList(gone, {});
    assert.deepStrictEqual([r.maps.map(m => m.name), (r.err as Error).message], [["甲图"], "找不到文件夹"]);
    assert.deepStrictEqual([(await folderList(dir, {})).err, await folderList(memDir("空"), {})], [null, { maps: [], err: null }]);
  });
  it("坏 JSON 不炸：按文件名列出", async () => {
    const dir = memDir("夹", { "烂.json": "{x" });
    const ls = (await folderList(dir, {})).maps;
    assert.strictEqual(ls.length, 1);
    assert.strictEqual(ls[0].name, "烂");
  });
  it("读写往返：写入 1 空格缩进 JSON；非世界形状读回 null", async () => {
    const dir = memDir();
    const w = { meta: { 名称: "写" }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] };
    assert.strictEqual(await folderWriteWorld(dir, "写.json", w as never), await folderMtime(dir, "写.json"));
    assert.strictEqual(dir._files["写.json"], JSON.stringify(w, null, 1));
    assert.deepStrictEqual(await folderReadWorld(dir, "写.json"), w);
    assert.strictEqual(await folderReadWorld(dir, "没有.json"), null);
    dir._touch("怪.json", JSON.stringify({ foo: 1 }));
    assert.strictEqual(await folderReadWorld(dir, "怪.json"), null);
  });
  it("folderUniqueFilename：冲突追 -2/-3；folderCreate 规范化入盘并回写缓存", async () => {
    const dir = memDir("夹", { "新图.json": "{}" });
    assert.strictEqual(await folderUniqueFilename(dir, "新图"), "新图-2.json");
    const patches: [string, Partial<FolderCacheEntry>][] = [];
    const fn = await folderCreate(dir, { meta: { 名称: "新图" }, nodes: [] }, (f, p) => patches.push([f, p]));
    assert.strictEqual(fn, "新图-2.json");
    const stored = JSON.parse(dir._files[fn!]);
    assert.ok(Array.isArray(stored.factions), "落盘前应过 normalizeWorld");
    assert.strictEqual(patches[0][0], fn);
    assert.strictEqual(patches[0][1].name, "新图");
    const fn2 = await folderCreate(dir, { meta: { 名称: "新图" }, nodes: [] });
    assert.strictEqual(fn2, "新图-3.json");
  });
  it("folderCreate 记下的是文件真的修改时间：接着列目录不必再读一遍；没起名的图列表里不带 .json", async () => {
    const dir = memDir(), all: FolderCache = {}, patch = (f: string, p: Partial<FolderCacheEntry>): void => { fcachePatch(all, "夹", f, p); };
    await folderCreate(dir, { meta: {}, nodes: [] }, patch);
    const was = dir._reads, ls = (await folderList(dir, all["夹"], patch)).maps;
    assert.deepStrictEqual([ls.map(m => m.name), dir._reads - was], [["新地图"], 0]);
  });
  it("写到一半失败：抛的是原始错误，没写完的那份丢掉；新建也照抛", async () => {
    let aborted = 0;
    const dir = memDir(), full = Object.assign(new Error("磁盘满了"), { name: "QuotaExceededError" }), was = dir.getFileHandle;
    (dir as DirHandleLike).getFileHandle = async (fn, opts) => ({ ...await was(fn, opts), createWritable: async () => ({ write: async () => { throw full; }, close: async () => {}, abort: async () => { aborted++; throw new Error("已经断了"); } }) });
    await assert.rejects(() => folderWriteWorld(dir, "甲.json", { meta: { 名称: "甲" }, nodes: [] } as never), e => e === full);
    await assert.rejects(() => folderCreate(dir, { meta: { 名称: "乙" }, nodes: [] }), e => e === full);
    assert.strictEqual(aborted, 2);
  });
  it("folderRemove 幂等且报结果（真删/已不在=true，权限失败=false）；文件名净化防目录穿越", async () => {
    const dir = memDir("夹", { "删.json": "{}" });
    assert.strictEqual(await folderRemove(dir, "删.json"), true);
    assert.ok(!("删.json" in dir._files));
    assert.strictEqual(await folderRemove(dir, "删.json"), true, "再删不炸＝幂等达成目的");
    const locked = { ...dir, removeEntry: async () => { const e = new Error("denied"); e.name = "NotAllowedError"; throw e; } };
    assert.strictEqual(await folderRemove(locked as typeof dir, "x.json"), false, "权限失败必须报 false（假删除之防）");
    assert.strictEqual(await folderUniqueFilename(dir, "../越权"), "_越权.json");
  });
  it("fcachePatch/fcacheRemove：按文件夹名分区，undefined 跳过", () => {
    const all: FolderCache = {};
    fcachePatch(all, "夹A", "a.json", { name: "甲", thumb: undefined });
    fcachePatch(all, "夹B", "a.json", { name: "另一个甲" });
    assert.deepStrictEqual(all.夹A["a.json"], { name: "甲" });
    assert.strictEqual(all.夹B["a.json"].name, "另一个甲");
    fcacheRemove(all, "夹A", "a.json");
    assert.deepStrictEqual(all.夹A, {});
    fcacheRemove(all, "没有的夹", "x.json");                 // 不炸
  });
});

/* —— 自动保存调度：flush 须等在途写完（此前在途中 pending 已复位、flush 假性早退——
   切图前 flush 谎报「已落盘」）；慢速写（文件夹库）不并发写同一文件。 —— */
import { createAutosave } from "../src/data/autosave.ts";

describe("自动保存调度", () => {
  const tick = (ms: number) => new Promise(r => setTimeout(r, ms));
  it("flush 等待在途保存完成", async () => {
    let release!: () => void;
    let saves = 0;
    const as = createAutosave(() => new Promise<void>(r => { saves++; release = r; }), 1);
    as.touch();
    await tick(10);                       // 计时器已触发，save 在途且 pending 已复位
    assert.strictEqual(saves, 1);
    let flushed = false;
    const f = as.flush().then(() => { flushed = true; });
    await tick(10);
    assert.strictEqual(flushed, false, "在途未完，flush 不得早退");
    release();
    await f;
    assert.strictEqual(flushed, true);
    assert.strictEqual(as.pending, false);
  });
  it("save 期间的新 touch：flush 等完在途后再补一轮，落盘最终态", async () => {
    let release!: () => void;
    let saves = 0;
    const as = createAutosave(() => new Promise<void>(r => { saves++; release = r; }), 1);
    as.touch();
    await tick(10);                       // save#1 在途
    as.touch();                           // 在途期间又脏了
    const f = as.flush();
    release();                            // 放行 save#1 → flush 应再跑 save#2
    await tick(5);
    release();                            // 放行 save#2
    await f;
    assert.strictEqual(saves, 2);
    assert.strictEqual(as.pending, false);
  });
  it("慢速写不并发（计时器与 flush 串行排队）", async () => {
    let active = 0, maxActive = 0, total = 0;
    const as = createAutosave(async () => {
      active++; maxActive = Math.max(maxActive, active); total++;
      await tick(20);
      active--;
    }, 1);
    as.touch();
    await tick(8);                        // save#1 在途
    as.touch();                           // 新计时器将在 save#1 结束前触发 → 须排队
    await as.flush();
    assert.strictEqual(maxActive, 1, "同一时刻至多一个 save 在途");
    assert.strictEqual(total, 2);
    assert.strictEqual(as.pending, false);
  });
  it("写失败：pending 复位为 true、onError 上报，flush 不吞错", async () => {
    let fail = true;
    const errs: unknown[] = [];
    const as = createAutosave(() => { if (fail) throw new Error("磁盘炸了"); }, 1, e => errs.push(e));
    as.touch();
    await as.flush();
    assert.strictEqual(as.pending, true, "失败=仍脏");
    assert.strictEqual(errs.length, 1);
    fail = false;
    await as.flush();                     // 下次 flush 自然重试成功
    assert.strictEqual(as.pending, false);
  });
  it("onDirty：标脏即报、写到一半仍算脏、落盘才报干净；写失败一直算脏；只在变的时候报", async () => {
    let release!: () => void, fail = false;
    const seen: boolean[] = [];
    const as = createAutosave(() => fail ? Promise.reject(new Error("磁盘炸了")) : new Promise<void>(r => { release = r; }), 1, () => {}, d => seen.push(d));
    as.touch(); as.touch();
    assert.deepStrictEqual(seen, [true], "连着标脏只报一次");
    await tick(10);                       // save 在途、pending 已复位
    assert.strictEqual(as.pending, false);
    assert.deepStrictEqual(seen, [true], "写到一半：还没落盘，仍算脏");
    release();
    await as.flush();
    assert.deepStrictEqual(seen, [true, false], "落盘才报干净");
    fail = true;
    as.touch();
    await as.flush();
    assert.deepStrictEqual(seen, [true, false, true], "写失败：改动还在内存里，一直算脏");
    fail = false;
    const f = as.flush();
    await tick(5);
    release();
    await f;
    assert.deepStrictEqual(seen, [true, false, true, false], "重试成功才干净");
  });
  it("adopt：收下外面发出的写——防抖作废、改动算交出去，flush 等它，落盘才报干净", async () => {
    let saves = 0, release!: () => void;
    const seen: boolean[] = [];
    const as = createAutosave(() => { saves++; }, 20, () => {}, d => seen.push(d));
    as.touch();
    as.adopt(new Promise<void>(r => { release = r; }));
    assert.strictEqual(as.pending, false);
    let flushed = false;
    const f = as.flush().then(() => { flushed = true; });
    await tick(40);
    assert.deepStrictEqual([saves, flushed, seen], [0, false, [true]], "防抖不再触发 save；写没完 flush 不返回、仍算脏");
    release();
    await f;
    assert.deepStrictEqual(seen, [true, false]);
  });
  it("adopt：之前在途的那次也收尾了才算都落盘；新改动照常排在后面", async () => {
    const rel: (() => void)[] = [];
    let saves = 0;
    const as = createAutosave(() => new Promise<void>(r => { saves++; rel.push(r); }), 1);
    as.touch();
    await tick(10);                       // save#1 在途
    as.touch();
    let releaseW!: () => void;
    as.adopt(new Promise<void>(r => { releaseW = r; }));
    let flushed = false;
    const f = as.flush().then(() => { flushed = true; });
    releaseW();
    await tick(10);
    assert.strictEqual(flushed, false, "save#1 还没完");
    rel[0]();
    await f;
    assert.strictEqual(saves, 1, "adopt 收下的写已含全部改动，不再补一轮 save");
    as.touch();
    const f2 = as.flush();
    await tick(5);
    rel[1]();
    await f2;
    assert.deepStrictEqual([saves, as.pending], [2, false]);
  });
  it("adopt 的写失败同 save 失败：pending 复位为 true、onError 上报、一直算脏", async () => {
    const errs: unknown[] = [], seen: boolean[] = [];
    const as = createAutosave(() => {}, 1000, e => errs.push(e), d => seen.push(d));
    as.touch();
    as.adopt(Promise.reject(new Error("配额满了")));
    await tick(5);
    assert.deepStrictEqual([as.pending, errs.length, seen], [true, 1, [true]]);
    as.dispose();
  });
});

describe("多标签提醒（tabsync 协议）", () => {
  const mk = (tab: string) => {
    const posts: (TabMsg | TabHello)[] = [], warns: string[] = [];
    const s = createTabSync(tab, m => posts.push(m), t => warns.push(t));
    return { s, posts, warns };
  };
  it("开图即打招呼；换图重置「已提醒」，回图库(null)不打招呼", () => {
    const a = mk("A");
    a.s.setMap("browser:m1");
    assert.deepStrictEqual(a.posts, [{ t: "open", map: "browser:m1", tab: "A" }]);
    a.s.setMap("browser:m1");                     // 同图重复设置＝不重复广播
    assert.strictEqual(a.posts.length, 1);
    a.s.setMap(null);                             // 回图库：不广播
    assert.strictEqual(a.posts.length, 1);
    a.s.setMap("browser:m2");
    assert.deepStrictEqual(a.posts[1], { t: "open", map: "browser:m2", tab: "A" });
  });
  it("同图互认：open 得到 here 回应，两边各提醒一次", () => {
    const a = mk("A"), b = mk("B");
    a.s.setMap("browser:m1"); b.s.setMap("browser:m1");
    b.s.receive(a.posts[0]);                      // B 收到 A 的 open
    assert.deepStrictEqual(b.warns, [TAB_WARN_OPEN]);
    assert.deepStrictEqual(b.posts[1], { t: "here", map: "browser:m1", tab: "B" });
    a.s.receive(b.posts[1]);                      // A 收到 B 的 here
    assert.deepStrictEqual(a.warns, [TAB_WARN_OPEN]);
    a.s.receive(b.posts[1]);                      // 重复不再提醒
    assert.strictEqual(a.warns.length, 1);
  });
  it("对方保存＝本地显示已过期，提醒一次即止（自动保存每笔都广播，不去重会刷屏）", () => {
    const a = mk("A"), b = mk("B");
    a.s.setMap("browser:m1"); b.s.setMap("browser:m1");
    a.s.saved(); a.s.saved(); a.s.saved();
    const saves = a.posts.filter(m => m.t === "saved");
    assert.strictEqual(saves.length, 3, "本端每次落盘都广播");
    for (const m of saves) b.s.receive(m);
    assert.deepStrictEqual(b.warns, [TAB_WARN_SAVED], "对端只提醒一次");
  });
  it("savedElsewhere：收到别的标签存这张图才为真（离页的写据此不写），他图、自己、只是开着都不算，换图复位", () => {
    const a = mk("A");
    a.s.setMap("browser:m1");
    a.s.receive({ t: "saved", map: "browser:m9", tab: "B" });
    a.s.receive({ t: "saved", map: "browser:m1", tab: "A" });
    a.s.receive({ t: "open", map: "browser:m1", tab: "B" });
    assert.strictEqual(a.s.savedElsewhere(), false);
    a.s.receive({ t: "saved", map: "browser:m1", tab: "B" });
    assert.strictEqual(a.s.savedElsewhere(), true);
    a.s.setMap("browser:m2");
    assert.strictEqual(a.s.savedElsewhere(), false);
  });
  it("启动招呼：发一条不带图键的 boot；活着的标签收到不回应、不提醒（它只为逐出往返缓存里的旧页）", () => {
    const a = mk("A"), b = mk("B");
    b.s.setMap("browser:m1");
    a.s.hello();
    assert.deepStrictEqual(a.posts, [{ t: "boot", tab: "A" }]);
    b.s.receive(a.posts[0]);
    assert.deepStrictEqual(b.warns, []);
    assert.strictEqual(b.posts.length, 1, "只有 B 自己那条 open");
  });
  it("他图/自己/畸形消息一律忽略", () => {
    const a = mk("A");
    a.s.setMap("browser:m1");
    a.s.receive({ t: "open", map: "browser:m9", tab: "B" });        // 另一张图
    a.s.receive({ t: "saved", map: "folder:m1", tab: "B" });        // 同名不同来源
    a.s.receive({ t: "open", map: "browser:m1", tab: "A" });        // 自己（BroadcastChannel 本不回送，防万一）
    for (const bad of [null, 1, "x", {}, { t: "open" }, { t: "zz", map: "browser:m1", tab: "B" }]) a.s.receive(bad);
    assert.deepStrictEqual(a.warns, []);
    assert.strictEqual(a.posts.length, 1, "只有最初那条 open");
  });
  it("未开图时收到任何广播都不提醒", () => {
    const a = mk("A");
    a.s.receive({ t: "open", map: "browser:m1", tab: "B" });
    a.s.receive({ t: "saved", map: "browser:m1", tab: "B" });
    assert.deepStrictEqual(a.warns, []);
    assert.deepStrictEqual(a.posts, []);
  });
  it("tabMapKey：来源前缀区分两套图库；无图＝null", () => {
    assert.strictEqual(tabMapKey("browser", "m1"), "browser:m1");
    assert.strictEqual(tabMapKey("folder", "m1"), "folder:m1");
    assert.strictEqual(tabMapKey("browser", null), null);
  });
});

/* —— 陈旧写入守卫（多标签提醒之外的真闸门：对方标签已关闭时的覆盖也拦得住） —— */
describe("陈旧写入守卫（guard）", () => {
  const mkWorld = (名称: string) =>
    ({ meta: { 名称 }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] }) as never;

  it("判据：无基准或读不到当前版本一律放行，读到且不同才算陈旧", () => {
    assert.strictEqual(staleWrite(null, 5), false, "不知情不该拦");
    assert.strictEqual(staleWrite(undefined, 5), false);
    assert.strictEqual(staleWrite(5, null), false, "没有「别人写过」的证据就放行");
    assert.strictEqual(staleWrite(5, 5), false);
    assert.strictEqual(staleWrite(5, 6), true);
  });

  it("浏览器库：基准过期＝中止且一字不写（world 与条目都保持对方那一版）", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"));
    const base = e.updatedAt;
    const cur = await lib.save(e.id, mkWorld("乙"), {}, base + 1000);      // 另一处写入
    await assert.rejects(
      () => lib.save(e.id, mkWorld("丙"), {}, undefined, base),            // 本标签拿旧基准写
      (err: unknown) => isStaleError(err) && err.stale.base === base && err.stale.cur === cur);
    assert.strictEqual((await lib.getWorld(e.id))!.meta.名称, "乙", "world 不得被写");
    assert.strictEqual((await lib.getEntry(e.id))!.name, "乙", "条目不得被写");
  });

  it("浏览器库：save 返回的新版本可直接当基准，连续保存不会自己拦自己", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"));
    let v = e.updatedAt;
    for (let i = 0; i < 3; i++) v = await lib.save(e.id, mkWorld("甲" + i), {}, v + 10, v);
    assert.strictEqual((await lib.getEntry(e.id))!.updatedAt, v);
    assert.strictEqual((await lib.getEntry(e.id))!.name, "甲2");
  });

  it("浏览器库：条目已被删则连条目一并重建（原先只写 maps＝列表里看不见的孤儿）", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"));
    await lib.remove(e.id);
    const v = await lib.save(e.id, mkWorld("甲"), {}, undefined, e.updatedAt);   // 带基准也放行
    const ent = await lib.getEntry(e.id);
    assert.ok(ent, "条目须被重建");
    assert.strictEqual(ent!.name, "甲");
    assert.strictEqual(ent!.updatedAt, v);
    assert.strictEqual((await lib.list()).length, 1, "图须回到列表里");
  });

  it("文件夹库：mtime 变过即中止且不写盘；拿当前版本作基准即可写入", async () => {
    const dir = memDir();
    const base = await folderWriteWorld(dir, "甲.json", mkWorld("甲"));
    dir._touch("甲.json", JSON.stringify({ meta: { 名称: "别处写的" } }));       // 另一处写过
    await assert.rejects(() => folderWriteWorld(dir, "甲.json", mkWorld("丙"), base), isStaleError);
    assert.match(dir._files["甲.json"], /别处写的/, "一字不写");
    const cur = await folderMtime(dir, "甲.json");
    const r2 = await folderWriteWorld(dir, "甲.json", mkWorld("丙"), cur);
    assert.notStrictEqual(r2, cur, "落盘后须返回新版本，否则下次守卫拿旧值比新文件＝自己拦自己");
  });

  it("文件夹库：文件已不存在＝读不到版本→放行并写回（把内存里的图恢复回图库）", async () => {
    const dir = memDir();
    await folderWriteWorld(dir, "乙.json", mkWorld("乙"), 12345);
    assert.match(dir._files["乙.json"], /乙/);
  });

  /* 自动保存的错误分流全押在 isStaleError 上：判错一次，一次普通的存储故障就会被路由进一个
     不可关闭、且三个动作全都答非所问的弹层。实现稳但没测就没锁。 */
  it("isStaleError 负例：存储故障/普通异常/杂值一律不得当成守卫拦下", () => {
    for (const e of [new Error("QuotaExceededError"), null, undefined, "stale", 42, {},
                     { stale: null }, { stale: {} }, { stale: { base: 1 } }, { stale: { base: "1", cur: 2 } }])
      assert.strictEqual(isStaleError(e), false, JSON.stringify(e));
    assert.strictEqual(isStaleError(staleError({ base: 1, cur: 2 })), true);
  });

  it("文件夹库：写成功但版本读不回＝null（守卫自愿下岗，不能报成写失败）", async (t) => {
    const dir = memDir();
    const orig = dir.getFileHandle.bind(dir);
    let wrote = false;
    // 写入照常成功，写完之后的那次读 mtime 失败（权限在写后被收回是真会发生的一类）
    (dir as unknown as Record<string, unknown>).getFileHandle = async (fn: string, opts?: { create?: boolean }) => {
      if (wrote) throw new Error("NotAllowedError");
      const h = await orig(fn, opts);
      if (opts?.create) wrote = true;
      return h;
    };
    const warn = t.mock.method(console, "warn", () => {});
    const r = await folderWriteWorld(dir, "丁.json", mkWorld("丁"));
    assert.strictEqual(r, null, "版本未知须如实为 null，下次即不做守卫");
    assert.match(dir._files["丁.json"], /丁/);
    assert.strictEqual(warn.mock.callCount(), 1, "守卫下岗要响一声");
    assert.match(warn.mock.calls[0].arguments.join(""), /丁\.json.*读不回 mtime/);
  });

  it("浏览器库：守卫中止过一次后，同一个 lib 实例仍能正常读写（abort 不得毒化连接）", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"));
    await lib.save(e.id, mkWorld("乙"), {}, e.updatedAt + 1000);
    await assert.rejects(() => lib.save(e.id, mkWorld("丙"), {}, undefined, e.updatedAt), isStaleError);
    const cur = (await lib.getEntry(e.id))!.updatedAt;                       // 拦下后照样读得到
    const v = await lib.save(e.id, mkWorld("丁"), {}, cur + 1000, cur);      // 接受新基准后照样写得进
    assert.strictEqual((await lib.getWorld(e.id))!.meta.名称, "丁");
    assert.strictEqual((await lib.getEntry(e.id))!.updatedAt, v);
  });

  /* 离页那一刻的写：不读库、在调用栈里交出并提交。条目靠本实例见过的那份拼，没见过就不写 */
  it("浏览器库 saveNow：本实例没读过也没写过这张图的条目就不写、返回 null", async () => {
    const name = "test-db-" + (++seq);
    const a = await openLibrary(name), b = await openLibrary(name);
    const e = await a.create(mkWorld("甲"));
    assert.strictEqual(b.saveNow(e.id, mkWorld("乙")), null);
    assert.strictEqual((await a.getWorld(e.id))!.meta.名称, "甲");
    await b.getWorldAt(e.id);
    await b.saveNow(e.id, mkWorld("乙"));
    assert.strictEqual((await a.getWorld(e.id))!.meta.名称, "乙", "读过之后就能写");
    a.close(); b.close();
  });

  it("浏览器库 saveNow：名称、统计与快照同 save，本实例写下的缩略图与建图时间留着；返回的版本可当下一次 save 的基准", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"), { createdAt: 50, updatedAt: 100 });
    await lib.patchEntry(e.id, { thumb: "data:t" }, false);   // 之后不再读库：条目只能来自 create 与 patchEntry 记下的
    const w = { ...(mkWorld("乙") as object), nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] } as never;
    const v = await lib.saveNow(e.id, w, { view: { lon0: 5, lat0: 6, degPerPx: 0.1 }, year: 3100 })!;
    const ent = (await lib.getEntry(e.id))!;
    assert.deepStrictEqual([ent.name, ent.counts.nodes, ent.thumb, ent.createdAt, ent.updatedAt, ent.year], ["乙", 1, "data:t", 50, v, 3100]);
    assert.deepStrictEqual(ent.view, { lon0: 5, lat0: 6, degPerPx: 0.1 });
    assert.strictEqual((await lib.getWorld(e.id))!.meta.名称, "乙");
    const v2 = await lib.save(e.id, mkWorld("丙"), {}, v + 10, v);
    assert.strictEqual((await lib.getEntry(e.id))!.updatedAt, v2, "拿 saveNow 的版本当基准，不会自己拦自己");
    await lib.save(e.id, mkWorld("丙"), { year: 3200 }, undefined, v2);
    await lib.saveNow(e.id, mkWorld("丁"));
    assert.strictEqual((await lib.getEntry(e.id))!.year, 3200, "save 写下的快照不被倒回");
  });

  it("浏览器库 saveNow 不读版本号：别处写过也照写（写不写由调用方判）", async () => {
    const name = "test-db-" + (++seq);
    const a = await openLibrary(name), b = await openLibrary(name);
    const e = await a.create(mkWorld("甲"));
    const vb = (await b.getWorldAt(e.id)).entry!.updatedAt;
    await new Promise(r => setTimeout(r, 2));
    await a.saveNow(e.id, mkWorld("本标签"));
    await assert.rejects(() => b.save(e.id, mkWorld("别处"), {}, undefined, vb), isStaleError, "版本推过了：别处的守卫照样认得出这次写");
    await b.save(e.id, mkWorld("别处"), {}, e.updatedAt + 1000);
    await a.saveNow(e.id, mkWorld("本标签又改"));
    assert.strictEqual((await a.getWorld(e.id))!.meta.名称, "本标签又改");
    a.close(); b.close();
  });

  it("浏览器库 saveNow 排在之前发出的 save 后面落库：库里与最后一个返回的版本都是 saveNow 那份", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"));
    await lib.getWorldAt(e.id);
    const p1 = lib.save(e.id, mkWorld("在途"), {}, undefined, e.updatedAt);   // 还在读条目
    const p2 = lib.saveNow(e.id, mkWorld("最后"))!;
    const order: string[] = [];
    await Promise.all([p1.then(() => order.push("save")), p2.then(() => order.push("saveNow"))]);
    assert.deepStrictEqual(order, ["save", "saveNow"]);
    assert.strictEqual((await lib.getWorld(e.id))!.meta.名称, "最后");
    assert.strictEqual((await lib.getEntry(e.id))!.updatedAt, await p2);
  });

  it("浏览器库 saveNow：同步出的错走返回的 promise、不抛出调用栈，库里不动", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"));
    await lib.getWorldAt(e.id);
    let p: Promise<number> | null = null;
    assert.doesNotThrow(() => { p = lib.saveNow(e.id, { ...(mkWorld("坏") as object), f: () => 1 } as never); });
    await assert.rejects(p!);
    assert.strictEqual((await lib.getWorld(e.id))!.meta.名称, "甲");
    assert.strictEqual((await lib.getEntry(e.id))!.updatedAt, e.updatedAt);
  });

  it("浏览器库：getWorldAt 一趟读出世界与条目（守卫基准与内存快照同源）", async () => {
    const lib = await freshLib();
    const e = await lib.create(mkWorld("甲"));
    const got = await lib.getWorldAt(e.id);
    assert.strictEqual(got.world!.meta.名称, "甲");
    assert.strictEqual(got.entry!.updatedAt, e.updatedAt);
    const miss = await lib.getWorldAt("没这张");
    assert.deepStrictEqual([miss.world, miss.entry], [null, null], "缺图＝两样都 null＝基准落 null＝放行");
  });

  it("文件夹库：folderReadWorldAt 的内容与 mtime 出自同一个 File", async () => {
    const dir = memDir();
    const w1 = await folderWriteWorld(dir, "戊.json", mkWorld("戊"));
    const got = await folderReadWorldAt(dir, "戊.json");
    assert.strictEqual(got.world!.meta.名称, "戊");
    assert.strictEqual(got.mtime, w1);
    dir._touch("戊.json", JSON.stringify(mkWorld("别处写的")));
    const got2 = await folderReadWorldAt(dir, "戊.json");
    assert.strictEqual(got2.world!.meta.名称, "别处写的");
    assert.notStrictEqual(got2.mtime, got.mtime, "读到新内容就该读到新版本，绝不能配成旧版本");
    assert.deepStrictEqual(await folderReadWorldAt(dir, "没这个.json"), { world: null, mtime: null });
  });
});

/* —— 侵蚀场缓存（data/fieldcache）：内容寻址、LRU 封顶、换代清场 —— */
import { fieldCacheGet, fieldCachePut, FIELD_CACHE_CAP } from "../src/data/fieldcache.ts";
import { ERODE_VER } from "../src/core/erode.ts";
import type { ElevField } from "../src/core/elev.ts";

describe("侵蚀场缓存（data/fieldcache）", () => {
  const mkField = (tag: number): ElevField => ({
    bb: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 }, step: 0.25, cols: 16, rows: 16,
    data: new Float32Array(256).fill(tag), eroded: true
  });

  /* ⚠ 本测须最先触碰缓存模块（open 是模块级记忆化，换代清场只在首开时跑一次）：
     先用同名同版的裸 IDB 预埋一条旧代键与一条当代键，再经模块首开触发清场。 */
  it("换代清场：键前缀非当代的存货首开即清，当代键保留（清完才放行 get）", async () => {
    const raw = await openDB("yutu2-fieldcache", 1, d => {
      if (!d.objectStoreNames.contains("fields")) d.createObjectStore("fields", { keyPath: "key" }).createIndex("t", "t");
    });
    const f = mkField(7);
    const t = raw.transaction("fields", "readwrite");
    t.objectStore("fields").put({ key: "e旧代-xx-yy", t: 1, ...f });
    t.objectStore("fields").put({ key: ERODE_VER + "-keep-1", t: 2, ...f });
    await txDone(t);
    raw.close();
    const kept = await fieldCacheGet(ERODE_VER + "-keep-1");
    assert.ok(kept, "当代键必须活过清场");
    assert.strictEqual(await fieldCacheGet("e旧代-xx-yy"), null, "旧算法代的场绝不可再命中（观感还魂）");
  });

  it("存取往返：场逐位一致（数据/几何），读出的恒是侵蚀场；未命中＝null", async () => {
    const f = mkField(3);
    f.data[5] = 0.123;
    await fieldCachePut(ERODE_VER + "-rt", f);
    const got = await fieldCacheGet(ERODE_VER + "-rt");
    assert.ok(got);
    assert.deepStrictEqual(got!.data, f.data);
    assert.strictEqual(got!.eroded, true);
    assert.deepStrictEqual([got!.cols, got!.rows, got!.step, got!.bb], [f.cols, f.rows, f.step, f.bb]);
    assert.strictEqual(await fieldCacheGet(ERODE_VER + "-没存过"), null);
  });

  it("LRU 封顶：超 CAP 按 lastUsed 淘汰最旧、新条与近用条保留", async () => {
    const over = 3;
    for (let i = 0; i < FIELD_CACHE_CAP + over; i++)
      await fieldCachePut(ERODE_VER + "-lru-" + i, mkField(i), 10_000 + i);   // now 注入＝次序确定
    for (let i = 0; i < FIELD_CACHE_CAP + over; i++) {
      const got = await fieldCacheGet(ERODE_VER + "-lru-" + i);
      /* 前面「换代清场/往返」两测留下的当代条目更旧＝先被顶掉，故此处只断言相对次序：
         最旧的 over 批次里至少头一条已被淘汰、最新的恒在 */
      if (i === 0) assert.strictEqual(got, null, "最旧一条必被淘汰");
      if (i >= over + 2) assert.ok(got, `近用条不该被淘汰：lru-${i}`);
    }
  });

  /* 2026-08-31 审查：LRU 时间戳原先埋在场记录里，而 IDB 是整条覆盖——一次命中就把整份场
     （4K 精修档 ~79MB）重写一遍。断言的是**结构**：场记录里不许再有 t，刷新只落在 touch 表。
     ⚠ 必须排在 LRU 封顶测之后：本测留下的条目恒为全场最新，会挤掉那一测赖以计数的槽位。 */
  it("命中只刷新 touch 表，场记录里不留 LRU 时间戳（否则每次命中重写整份场）", async () => {
    // 哨兵时间戳取「未来」：本测之前每一次命中都已把存活条目背拍刷成 Date.now()，
    // 用过去时刻存进去会当场被淘汰；未来值既保证不被淘汰，又能凭「变了」证明命中真写了 touch。
    const key = ERODE_VER + "-touch", putT = Date.now() + 5_000;
    await fieldCachePut(key, mkField(4), putT);
    const raw = await openDB("yutu2-fieldcache", 2, () => {});
    const rec = await reqP<Record<string, unknown> | undefined>(
      raw.transaction("fields", "readonly").objectStore("fields").get(key));
    assert.ok(rec, "刚存的场应在");
    assert.strictEqual(rec!.t, undefined, "场记录不得携带 LRU 时间戳");
    assert.ok(await fieldCacheGet(key), "应命中");
    await new Promise(r => setTimeout(r, 30));   // touch 是背拍写
    const tk = await reqP<{ t: number } | undefined>(
      raw.transaction("touch", "readonly").objectStore("touch").get(key));
    assert.ok(tk && tk.t > 0 && tk.t !== putT, `命中应把 touch 时间戳刷成真实时钟，实得 ${JSON.stringify(tk)}`);
    raw.close();
  });
});

/* —— 中尺度稳态缓存（data/mesocache）：解逐位往返、换代清场、LRU 封顶 —— */
import { tileCacheGet, tileCachePut } from "../src/data/tilecache.ts";
import { TILE_VER } from "../src/core/tiles.ts";
import { mesoCacheGet, mesoCachePut, MESO_CACHE_CAP } from "../src/data/mesocache.ts";
import { MESO_VER } from "../src/core/gen2.ts";

describe("中尺度稳态缓存（data/mesocache）", () => {
  const live = (tag: string): string => "m" + MESO_VER + ":" + tag;
  const mkSg = (k: number) => ({ h: Float64Array.from({ length: 64 }, (_, i) => k + i / 3), rcv: Int32Array.from({ length: 64 }, (_, i) => (i * 7 + k) % 64) });
  /* ⚠ 本测须最先触碰缓存模块（同 fieldcache：换代清场只在首开时跑一次） */
  it("换代清场：中尺度代号不同的存货首开即清，当代键保留", async () => {
    const raw = await openDB("yutu2-mesocache", 1, d => {
      d.createObjectStore("sg", { keyPath: "key" });
      d.createObjectStore("touch", { keyPath: "key" }).createIndex("t", "t");
    });
    const t = raw.transaction(["sg", "touch"], "readwrite");
    t.objectStore("sg").put({ key: "m0:旧", ...mkSg(1) });
    t.objectStore("sg").put({ key: live("keep"), ...mkSg(2) });
    await txDone(t);
    raw.close();
    assert.ok(await mesoCacheGet(live("keep")), "当代键必须活过清场");
    assert.strictEqual(await mesoCacheGet("m0:旧"), null, "旧代的解不许还魂");
  });
  it("存取往返：高程（Float64）与流向逐位一致；未命中＝null", async () => {
    const sg = mkSg(5);
    await mesoCachePut(live("rt"), sg);
    const got = await mesoCacheGet(live("rt"));
    assert.ok(got);
    assert.ok(got!.h instanceof Float64Array, "降成 Float32 就与现算的解不再逐位同");
    assert.deepStrictEqual(got!.h, sg.h); assert.deepStrictEqual(got!.rcv, sg.rcv);
    assert.strictEqual(await mesoCacheGet(live("没存过")), null);
  });
  it("LRU 封顶：超 CAP 淘汰最旧，最新的留着", async () => {
    for (let i = 0; i < MESO_CACHE_CAP + 2; i++) await mesoCachePut(live("lru-" + i), mkSg(i), 10_000 + i);
    assert.strictEqual(await mesoCacheGet(live("lru-0")), null, "最旧一条必被淘汰");
    assert.ok(await mesoCacheGet(live("lru-" + (MESO_CACHE_CAP + 1))));
  });
});

describe("图库写遇配额满：先清缓存库再写一次", () => {
  const K = ERODE_VER + "-room", MK = "m" + MESO_VER + ":room", TK = ERODE_VER + "-room~t" + TILE_VER;
  const fill = async (): Promise<void> => {
    await fieldCachePut(K, { data: new Float32Array(4), eroded: true, cols: 2, rows: 2, step: 1, bb: { lonMin: 0, lonMax: 2, latMin: 0, latMax: 2 } });
    await mesoCachePut(MK, { h: new Float64Array(2), rcv: new Int32Array(2) });
    await tileCachePut(TK, new Float32Array(4));
  };
  const left = async (): Promise<boolean[]> => [!!await fieldCacheGet(K), !!await mesoCacheGet(MK), !!await tileCacheGet(TK)];
  /** 往 maps 表的前 n 次写按 err 失败 */
  const failing = async (n: number, err: () => Error, f: () => Promise<void>): Promise<void> => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<typeof put>) {
      if (this.name === "maps" && n-- > 0) throw err();
      return put.apply(this, a);
    };
    try { await f(); } finally { IDBObjectStore.prototype.put = put; }
  };
  const quota = () => new DOMException("", "QuotaExceededError");
  const W = (名称: string) => ({ meta: { 名称 }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] }) as never;

  it("新建与保存：三个缓存库清空，这一笔存得进去", async t => {
    t.mock.method(console, "warn", () => {});
    const lib = await freshLib();
    await fill();
    assert.deepStrictEqual(await left(), [true, true, true]);
    let id = "";
    await failing(1, quota, async () => { id = (await lib.create(W("甲"))).id; });
    assert.deepStrictEqual(await left(), [false, false, false]);
    assert.strictEqual((await lib.getWorld(id))!.meta.名称, "甲");
    await fill();
    await failing(1, quota, async () => { await lib.save(id, W("乙")); });
    assert.deepStrictEqual(await left(), [false, false, false]);
    assert.strictEqual((await lib.getWorld(id))!.meta.名称, "乙");
    assert.strictEqual((await lib.list()).length, 1);
    lib.close();
  });
  it("清了还是满：照旧报配额错，只再试一次", async t => {
    t.mock.method(console, "warn", () => {});
    const lib = await freshLib();
    await failing(2, quota, async () => { await assert.rejects(lib.create(W("甲")), { name: "QuotaExceededError" }); });
    assert.deepStrictEqual(await lib.list(), []);
    lib.close();
  });
  it("别的写失败不动缓存", async () => {
    const lib = await freshLib();
    await fill();
    await failing(1, () => new Error("坏了"), async () => { await assert.rejects(lib.create(W("甲")), /坏了/); });
    assert.deepStrictEqual(await left(), [true, true, true]);
    lib.close();
  });
});

describe("历法模板库 data/calstore（2026-08-19：图库页存模具，建图时整份拷进 meta）", () => {
  it("pickCalendarCfg 只留认得的键，坏值当没给（模板是本机自由数据）", () => {
    assert.deepStrictEqual(pickCalendarCfg({ months: 10, dpm: 36, era: " 启 ", junk: 1, __proto__: { x: 1 } } as never),
      { months: 10, dpm: 36, era: "启" });
    assert.deepStrictEqual(pickCalendarCfg({ monthLens: ["x", 31, 0, 28] } as never), { monthLens: [31, 28] });
    assert.deepStrictEqual(pickCalendarCfg({ hoursPerDay: 10, minutesPerHour: 100 } as never),
      { hoursPerDay: 10, minutesPerHour: 100 });
    assert.deepStrictEqual(pickCalendarCfg({ hoursPerDay: 24, minutesPerHour: 60, eras: [{ name: "开元", from: 100 }] } as never),
      {}, "与缺省同值不落盘；已退役的旧键（年号/时段）一并当没给");
    assert.deepStrictEqual(pickCalendarCfg({ kind: "earth", months: 10 } as never), { kind: "earth" }, "earth 不读其余键，同 calOf");
    assert.deepStrictEqual(pickCalendarCfg("坏" as never), {});
  });
  it("calendarOf：下拉选中的一项折成历法；内置默认、空模板与找不到的模板都不落盘；拿到的是拷贝", () => {
    const list: CalTemplate[] = [{ id: "a", 名称: "启元", cfg: { era: "启", monthLens: [31, 28] } }, { id: "b", 名称: "空", cfg: {} }];
    assert.deepStrictEqual(calendarOf("earth", list), { kind: "earth" });
    const c = calendarOf("a", list)!;
    assert.deepStrictEqual(c, { era: "启", monthLens: [31, 28] });
    c.monthLens!.push(9);
    assert.deepStrictEqual(list[0].cfg.monthLens, [31, 28]);
    for (const s of ["default", "b", "没有"]) assert.strictEqual(calendarOf(s, list), undefined, s);
  });

  it("parseTemplates：缺 id/名称的跳过、cfg 过筛、非数组返空", () => {
    const l = parseTemplates([{ id: "a", 名称: "纪元历", cfg: { months: 10, junk: 2 } }, { 名称: "无 id" }, { id: "b" }, 7]);
    assert.deepStrictEqual(l, [{ id: "a", 名称: "纪元历", cfg: { months: 10 } }]);
    assert.deepStrictEqual(parseTemplates(null), []);
    assert.deepStrictEqual(parseTemplates({ 0: { id: "a", 名称: "x" } }), [], "对象不是数组＝没有模板");
  });

  it("upsert 就地替换保次序、remove 按 id", () => {
    const a: CalTemplate = { id: "a", 名称: "甲", cfg: {} }, b: CalTemplate = { id: "b", 名称: "乙", cfg: {} };
    const l = upsertTemplate(upsertTemplate([], a), b);
    assert.deepStrictEqual(l.map(t => t.id), ["a", "b"]);
    const l2 = upsertTemplate(l, { id: "a", 名称: "甲改", cfg: { era: "启" } });
    assert.deepStrictEqual(l2.map(t => t.名称), ["甲改", "乙"], "改名不该把它挪到末尾");
    assert.deepStrictEqual(removeTemplate(l2, "a").map(t => t.id), ["b"]);
    assert.deepStrictEqual(l.map(t => t.名称), ["甲", "乙"], "纯函数：原数组不动");
  });
});
