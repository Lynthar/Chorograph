/* 图库 IO（shell/library）的入口口径：外来数据进图之前那道闸在每条入口上说什么、按什么次序说、拦不拦。
   库用 fake-indexeddb，文件夹句柄、DOM 与弹框用替身；只看用户收到的话与图开没开，不看画面。 */
import "fake-indexeddb/auto";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLibraryIO, type LibraryIO } from "../src/shell/library.ts";
import { parseHash } from "../src/shell/deeplink.ts";
import type { FolderHandle, ShellCtx } from "../src/shell/ctx.ts";
import type { Host } from "../src/shell/host.ts";
import { canUndoSig, geoImportSig, libActionsSig, loadStageSig, readOnlySig, setWorldState, toastSig, undoWorld, worldSig } from "../src/app/state.ts";
import { guessMapping } from "../src/core/geojson.ts";
import { normalizeWorld } from "../src/core/world.ts";
import type { World } from "../src/core/types.ts";

/** 用户这一路上听见的话，按次序：弹框 / 控制台警告 / 轻提示 */
const said: string[] = [];
const g = globalThis as Record<string, unknown>;
let sharedText = "", served: Record<string, unknown> = {};
g.BroadcastChannel = undefined;
g.alert = (m: string) => { said.push("弹框 " + m); };
g.confirm = () => true;
g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
g.addEventListener = () => {}; g.removeEventListener = () => {};
g.localStorage = { getItem: () => null };
g.document = { visibilityState: "visible", addEventListener: () => {},
  getElementById: (id: string) => id === "sharedWorld" && sharedText ? { textContent: sharedText } : null };
g.fetch = async (u: string) => ({ ok: u.slice(3) in served, json: async () => structuredClone(served[u.slice(3)]) });
console.warn = (m: string) => { said.push("控制台 " + m); };
toastSig.subscribe(t => { if (t) said.push(`${t.err ? "红字" : "提示"} ${t.text}`); });

const until = async (cond: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) { if (cond()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail("等不到：" + what);
};
const hostStub = { setView() {}, rebuild() {}, rebuildIfNeeded() {}, settled: async () => {}, cssSize: () => [100, 100], pxSize: () => [0, 0] } as unknown as Host;
function mk(hash = ""): { ctx: ShellCtx; io: LibraryIO } {
  const ctx = { canvas: {}, ov: {}, routeClient: {}, DPR: 1, meta: {}, view: { lon0: 0, lat0: 0, degPerPx: 0.06 }, grid: null, R: null, builtFor: null, repaint: null, onReframe: null,
    lib: null, mapId: null, baseVer: null, source: "browser", folderDir: null, fcache: {}, bootNote: "", savedAt: null, saveErr: null, libOpen: false } as unknown as ShellCtx;
  const io = createLibraryIO(ctx, parseHash(hash), hostStub);
  io.bindLib();
  return { ctx, io };
}
/** 一个只有给定文件的文件夹 */
const folder = (files: Record<string, unknown>): FolderHandle => {
  const h = (fn: string) => ({ kind: "file", getFile: async () => ({ lastModified: 5, text: async () => JSON.stringify(files[fn]) }) });
  return { name: "夹", async *entries() { for (const fn of Object.keys(files)) yield [fn, h(fn)]; }, getFileHandle: async (fn: string) => h(fn) } as unknown as FolderHandle;
};
const file = (name: string, data: unknown): File => ({ name, text: async () => JSON.stringify(data) }) as unknown as File;
const act = () => libActionsSig.peek()!;

const odd = (名称: string, n = 1) => ({ meta: { 名称 }, nodes: Array.from({ length: n }, (_, i) => ({ id: "n" + i, type: "怪", lon: 100, lat: 40 })) });
const ODD = "nodes[0].type：未知地点类型「怪」";
const BROKEN = { meta: { 名称: "坏" }, nodes: [null] };
const FATAL = "nodes[0]：成员不是对象";

beforeEach(() => {
  said.length = 0; sharedText = ""; served = {};
  readOnlySig.value = false; loadStageSig.value = null; toastSig.value = null; worldSig.value = null;
});

describe("外来数据进图前的闸：五条入口各说什么", () => {
  it("只读分享：有提示照开、只进控制台；致命就弹框、照常进图库", async () => {
    sharedText = JSON.stringify(odd("分享"));
    await mk().io.boot();
    assert.deepStrictEqual(said, ["控制台 只读分享有 1 条数据提示：\n" + ODD]);
    assert.strictEqual(worldSig.peek()!.meta.名称, "分享");
    assert.strictEqual(readOnlySig.peek(), true);
    said.length = 0; readOnlySig.value = false; worldSig.value = null;
    sharedText = JSON.stringify(BROKEN);
    const { ctx, io } = mk();
    await io.boot();
    assert.deepStrictEqual(said, ["弹框 这份只读分享的数据无法载入：\n" + FATAL]);
    assert.strictEqual(worldSig.peek(), null);
    assert.strictEqual(ctx.libOpen, true, "照常进图库");
  });
  it("#sample=：有提示照开、只进控制台；致命就弹框、照常进图库", async () => {
    served = { "a.json": odd("示例甲", 2), "b.json": BROKEN };
    await mk("#sample=a.json").io.boot();
    assert.deepStrictEqual(said, ["控制台 载入「a.json」有 2 条提示：\n" + ODD + "\nnodes[1].type：未知地点类型「怪」"]);
    assert.strictEqual(worldSig.peek()!.meta.名称, "示例甲");
    said.length = 0; worldSig.value = null;
    await mk("#sample=b.json").io.boot();
    assert.deepStrictEqual(said, ["弹框 「b.json」无法载入：\n" + FATAL]);
    assert.strictEqual(worldSig.peek(), null);
  });
  it("#sample= 在图库打不开时：过同一道闸、说同样的话", async () => {
    served = { "a.json": odd("示例甲"), "b.json": BROKEN };
    const idb = g.indexedDB;
    g.indexedDB = { open() { throw new Error("不给开"); } };
    try {
      await mk("#sample=a.json").io.boot();
      assert.deepStrictEqual(said, ["控制台 图库打不开，退回直读示例：", "控制台 载入「a.json」有 1 条提示：\n" + ODD]);
      assert.strictEqual(worldSig.peek()!.meta.名称, "示例甲");
      said.length = 0; worldSig.value = null;
      await mk("#sample=b.json").io.boot();
      assert.deepStrictEqual(said, ["控制台 图库打不开，退回直读示例：", "弹框 「b.json」无法载入：\n" + FATAL]);
      assert.strictEqual(worldSig.peek(), null);
    } finally { g.indexedDB = idb; }
  });
  it("文件夹开图：有提示照开、只进控制台；致命就弹框、当前图留着", async () => {
    const { ctx, io } = mk();
    await io.boot();
    ctx.source = "folder"; ctx.folderDir = folder({ "甲.json": odd("夹图"), "坏.json": BROKEN });
    act().open("甲.json");
    await until(() => worldSig.peek()?.meta.名称 === "夹图" && !loadStageSig.peek(), "开图");
    assert.deepStrictEqual(said, ["控制台 打开「甲.json」有 1 条提示：\n" + ODD]);
    said.length = 0;
    act().open("坏.json");
    await until(() => said.length > 0 && !loadStageSig.peek(), "弹框");
    assert.deepStrictEqual(said, ["弹框 「坏.json」无法打开：\n" + FATAL]);
    assert.strictEqual(worldSig.peek()!.meta.名称, "夹图");
  });
  it("导入：有提示照入库，控制台一条、轻提示一条；致命就弹框、不入库", async () => {
    const { ctx, io } = mk();
    await io.boot();
    const before = (await ctx.lib!.list()).length;
    await act().importFiles([file("甲.json", odd("导入甲")), file("坏.json", BROKEN)]);
    assert.deepStrictEqual(said, ["控制台 导入「甲.json」有 1 条提示：\n" + ODD, "提示 「甲.json」有 1 条数据提示　详情见浏览器控制台", "弹框 「坏.json」无法导入：\n" + FATAL]);
    assert.strictEqual(worldSig.peek()!.meta.名称, "导入甲");
    assert.strictEqual((await ctx.lib!.list()).length, before + 1);
  });
  it("替换当前图：有提示只进控制台、不另出轻提示；致命就弹框、一字不改；没开着图先说这一句", async () => {
    mk();
    act().replaceCurrent(odd("替换"), "甲.json");
    assert.deepStrictEqual(said, ["弹框 当前没有打开的地图。"]);
    said.length = 0;
    setWorldState(normalizeWorld({ meta: { 名称: "原图" }, nodes: [] }));
    act().replaceCurrent(BROKEN, "坏.json");
    assert.deepStrictEqual(said, ["弹框 「坏.json」无法导入：\n" + FATAL]);
    assert.strictEqual((worldSig.peek() as World).meta.名称, "原图");
    said.length = 0;
    act().replaceCurrent(odd("替换"), "甲.json");
    assert.deepStrictEqual(said, ["控制台 导入「甲.json」有 1 条提示：\n" + ODD, "提示 已导入「甲.json」替换当前图"]);
    assert.strictEqual((worldSig.peek() as World).meta.名称, "替换");
  });
  it("旧档迁移：有问题的照收，底栏报几张、控制台逐条", async () => {
    const ls: Record<string, string> = { "yutu.maps.v1": JSON.stringify([{ id: "x", updatedAt: 1 }, { id: "y", updatedAt: 2 }]),
      "yutu.map.x": JSON.stringify(odd("旧甲")), "yutu.map.y": JSON.stringify({ meta: { 名称: "旧乙" }, nodes: [] }) };
    g.localStorage = { getItem: (k: string) => ls[k] ?? null };
    try {
      const { ctx, io } = mk();
      await io.boot();
      assert.strictEqual(ctx.bootNote, "已从旧版存档迁移 2 张、更新 0 张，其中 1 张有数据提示（详情见浏览器控制台）");
      assert.deepStrictEqual(said, ["控制台 迁移「旧甲」有 1 条提示：\n" + ODD]);
    } finally { g.localStorage = { getItem: () => null }; }
  });
  it("没有问题的档一声不吭", async () => {
    const { io } = mk();
    await io.boot();
    await act().importFiles([file("净.json", { meta: { 名称: "净" }, nodes: [] })]);
    assert.deepStrictEqual(said, []);
  });
});

describe("导入 GeoJSON：起讫相同的进回执、没建成不报已导入", () => {
  const feat = (geometry: unknown, properties: object) => ({ type: "Feature", geometry, properties });
  const GEO = { type: "FeatureCollection", features: [
    feat({ type: "Point", coordinates: [100, 40] }, { name: "甲", beg: 221, end: 221 }),
    feat({ type: "Point", coordinates: [101, 41] }, { name: "乙", beg: 221, end: 280 }),
    feat({ type: "Polygon", coordinates: [[[100, 40], [102, 40], [102, 42], [100, 40]]] }, { name: "丙", beg: 230, end: 221 })] };
  const run = async (data: unknown, target: "new" | "merge"): Promise<void> => {
    act().importGeoFile(file("县治.geojson", data), "lib");
    await until(() => !!geoImportSig.peek(), "映射弹层");
    const req = geoImportSig.peek()!;
    geoImportSig.value = null; said.length = 0;
    req.onApply(guessMapping(req.scan), target);
  };
  const span = (path: string, a: number, b: number) => `${path}：起讫倒置（起 ${a} ≥ 讫 ${b}），该项在任何时刻都不会出现`;
  const DONE = "提示 已导入 2 个地点、1 层涂域　⚠ 其中 2 项起讫相同或倒置，任何时刻都不会出现　2 条提示见控制台";

  it("新建一张图：逐条进控制台，回执最后说", async () => {
    await mk().io.boot();
    await run(GEO, "new");
    await until(() => said.some(t => t.includes("已导入")), "回执");
    assert.deepStrictEqual(said, ["控制台 导入「县治.geojson」有 2 条提示：\n" + span("factions[0].paint[0]", 230, 221) + "\n" + span("nodes[0]", 221, 221),
      "提示 「县治.geojson」有 2 条数据提示　详情见浏览器控制台", DONE]);
    assert.deepStrictEqual(worldSig.peek()!.nodes.map(n => [n.名称, n.since, n.until]), [["甲", 221, 221], ["乙", 221, 280]], "数据照原样进来");
  });
  it("并入当前图：同样的回执，只说带进来的、不念当前图原有的，仍是一步撤销", async () => {
    mk();
    setWorldState(normalizeWorld({ meta: { 名称: "原图" }, nodes: [{ id: "old", type: "怪", lon: 100, lat: 40, since: 9, until: 3 }], factions: [{ id: "f", 名称: "导入的疆域", since: 8, until: 2 }] }));
    await run(GEO, "merge");
    await until(() => said.length >= 2, "回执");
    assert.deepStrictEqual(said, ["控制台 并入「县治.geojson」有 2 条提示：\n" + span("factions[0].paint[0]", 230, 221) + "\n" + span("nodes[0]", 221, 221), DONE]);
    const w = worldSig.peek()!;
    assert.deepStrictEqual([w.nodes.length, w.factions.length, w.factions[0].paint!.length], [3, 1, 1], "同名派系复用，涂域并进它");
    undoWorld();
    assert.deepStrictEqual([worldSig.peek()!.nodes.length, canUndoSig.peek()], [1, false]);
  });
  it("没有这种要素：回执与原来一字不差", async () => {
    mk();
    setWorldState(normalizeWorld({ meta: { 名称: "原图" }, nodes: [] }));
    await run({ ...GEO, features: [GEO.features[1]] }, "merge");
    await until(() => said.length > 0, "回执");
    assert.deepStrictEqual(said, ["提示 已导入 1 个地点"]);
  });
  it("新建时入库失败：只有失败那一句，不再报已导入", async () => {
    const { ctx, io } = mk();
    await io.boot();
    ctx.lib!.create = async () => { throw new Error("满了"); };
    await run(GEO, "new");
    await until(() => said.some(t => t.startsWith("弹框")), "弹框");
    await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual(said.slice(-1), ["弹框 「县治.geojson」入库失败：满了\n（浏览器存储可能已满——可先删掉几张地图，或改用「📁 链接文件夹」）"]);
    assert.strictEqual(said.some(t => t.includes("已导入")), false);
  });
});
