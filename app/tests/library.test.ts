/* 图库 IO（shell/library）的入口口径：外来数据进图之前那道闸在每条入口上说什么、按什么次序说、拦不拦。
   库用 fake-indexeddb，文件夹句柄、DOM 与弹框用替身；只看用户收到的话与图开没开，不看画面。 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLibraryIO, type LibraryIO } from "../src/shell/library.ts";
import { parseHash } from "../src/shell/deeplink.ts";
import type { FolderHandle, ShellCtx } from "../src/shell/ctx.ts";
import type { Host } from "../src/shell/host.ts";
import { canUndoSig, detectSig, editSubSig, geoImportSig, gridVerSig, landedRuleField, libActionsSig, libViewSig, loadStageSig, modeSig, railToolOf, readOnlySig, ruleFieldSig, selSig, setGrain, settingsSig, setWorldState, spotTableSig, subDaySig, toastDone, toastSig, undoWorld, visFailSig, visMaskSig, worldSig, yearSig } from "../src/app/state.ts";
import { GEO_NEW, guessMapping, type GeoNewMap } from "../src/core/geojson.ts";
import { errText } from "../src/core/util.ts";
import { distKm } from "../src/core/geo.ts";
import { calOf, fmtYear } from "../src/core/calendar.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { blankTacticalWorld, tacCarried } from "../src/core/tactical.ts";
import { templateTerrain } from "../src/core/battlefield.ts";
import { gridGeom } from "../src/core/grid.ts";
import type { World } from "../src/core/types.ts";

/** 用户这一路上听见的话，按次序：弹框 / 控制台警告 / 轻提示 */
const said: string[] = [];
/** 底栏光标读数那一格 */
const foot = { textContent: "" };
const g = globalThis as Record<string, unknown>;
let sharedText = "", served: Record<string, unknown> = {};
g.BroadcastChannel = undefined;
g.alert = (m: string) => { said.push("弹框 " + m); };
g.confirm = () => true;
g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
g.addEventListener = () => {}; g.removeEventListener = () => {};
g.localStorage = { getItem: () => null };
g.document = { visibilityState: "visible", addEventListener: () => {},
  getElementById: (id: string) => id === "sharedWorld" && sharedText ? { textContent: sharedText } : id === "ftCoord" ? foot : null };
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
/** 一条数据提示、一个对象在图幅外 */
const far = (名称: string) => ({ meta: { 名称, bbox: { lonMin: 100, lonMax: 110, latMin: 30, latMax: 40 } }, nodes: [{ id: "a", type: "怪", lon: 130, lat: 35 }] });
const OUT = "提示 1 个对象在图幅外，被图廓外的纸盖住、也点不到";
/** 让排在后面的回执有机会说出来 */
const soon = () => new Promise(r => setTimeout(r, 30));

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
    assert.deepStrictEqual(said, ["控制台 导入「甲.json」有 1 条提示：\n" + ODD, "弹框 「坏.json」无法导入：\n" + FATAL,
      "提示 已导入 1 张地图，1 个文件没有导入，打开的是「导入甲」　⚠ 1 条数据提示"]);
    assert.strictEqual(worldSig.peek()!.meta.名称, "导入甲");
    assert.strictEqual((await ctx.lib!.list()).length, before + 1);
    said.length = 0;
    toastSig.peek()!.action!.run();
    assert.deepStrictEqual(said, ["弹框 「甲.json」\n" + ODD], "「查看」逐条列出，不用开控制台");
    said.length = 0;
    await act().importFiles([file("乙.json", odd("导入乙"))]);
    assert.deepStrictEqual(said, ["控制台 导入「乙.json」有 1 条提示：\n" + ODD, "提示 「乙.json」有 1 条数据提示"]);
    said.length = 0;
    toastSig.peek()!.action!.run();
    assert.deepStrictEqual(said, ["弹框 「乙.json」\n" + ODD]);
  });
  it("既有数据提示、又有对象在图幅外：两条回执排先后，两个动作钮都点得到；换了图就不再说上一张的", async () => {
    const { io } = mk(), gone = async () => { await soon(); toastDone(toastSig.peek()!); };
    await io.boot();
    await act().importFiles([file("甲.json", far("远甲"))]);
    assert.deepStrictEqual([said[1], toastSig.peek()!.action!.label], ["提示 「甲.json」有 1 条数据提示", "查看"], "图开好了，头一条还在屏上");
    await gone();
    assert.deepStrictEqual([said.at(-1), toastSig.peek()!.action!.label], [OUT, "移到图廓边上"]);
    toastSig.peek()!.action!.run();
    assert.strictEqual(worldSig.peek()!.nodes[0].lon, 110);
    await gone();
    assert.strictEqual(said.filter(t => t === OUT).length, 1, "说过就完");
    said.length = 0; toastSig.value = null;
    await act().importFiles([file("乙.json", far("远乙")), file("丙.json", far("远丙"))]);
    assert.deepStrictEqual([toastSig.peek()!.action!.label, said.at(-1)], ["查看", "提示 已导入 2 张地图，打开的是「远丙」　⚠ 2 条数据提示"]);
    await gone();
    assert.strictEqual(said.at(-1), OUT);
    said.length = 0; toastSig.value = null;
    await act().importFiles([file("丁.json", far("远丁"))]);
    await act().importFiles([file("戊.json", odd("戊"))]);
    await gone();
    assert.strictEqual(said.includes(OUT), false);
  });
  describe("首次开图要算很久", () => {
    /** 轻提示逐条，后面标上说的时候加载页还盖没盖着 */
    const told: string[] = [];
    let ready = (): void => {}, off = (): void => {};
    const settled = hostStub.settled;
    beforeEach(() => {
      told.length = 0;
      hostStub.settled = () => new Promise(r => { ready = r; });
      off = toastSig.subscribe(t => { if (t) told.push("提示 " + t.text + (loadStageSig.peek() ? "（盖着加载页）" : "")); });
    });
    afterEach(() => { off(); hostStub.settled = settled; });
    const landed = (名称: string) => until(() => worldSig.peek()?.meta.名称 === 名称 && !!loadStageSig.peek()?.back, "图载入、在等地形");
    const gone = async () => { await soon(); toastDone(toastSig.peek()!); };
    const BOTH = "提示 已导入 2 张地图，打开的是「慢乙」　⚠ 2 条数据提示";
    it("一次两张、单张、从图库点开：回执都等加载页撤掉才说，图幅外那条排在后面", async () => {
      const { ctx, io } = mk();
      await io.boot();
      const two = act().importFiles([file("甲.json", far("慢甲")), file("乙.json", far("慢乙"))]);
      await landed("慢乙"); await soon();
      assert.deepStrictEqual(told, []);
      ready(); await two;
      assert.deepStrictEqual(told, [BOTH]);
      await gone();
      assert.deepStrictEqual(told, [BOTH, OUT]);
      await gone(); told.length = 0;
      const one = act().importFiles([file("丙.json", far("慢丙"))]);
      await landed("慢丙"); await soon();
      assert.deepStrictEqual(told, []);
      ready(); await one; await gone();
      assert.deepStrictEqual(told, ["提示 「丙.json」有 1 条数据提示", OUT]);
      await gone(); told.length = 0;
      act().open((await ctx.lib!.list()).find(e => e.name === "慢甲")!.id);
      await landed("慢甲"); await soon();
      assert.deepStrictEqual(told, []);
      ready(); await until(() => told.length > 0, "回执");
      assert.deepStrictEqual(told, [OUT]);
    });
    it("等的时候点了返回图库：汇总照说，图幅外那条等回到图上再说；没回去就换了图的不再说", async () => {
      const { ctx, io } = mk();
      await io.boot();
      const leave = async (名称: string): Promise<void> => { const p = act().importFiles([file("甲.json", far("慢甲")), file("乙.json", far(名称))]); await landed(名称); loadStageSig.peek()!.back!(); await p; };
      await leave("慢乙"); await gone(); await soon();
      assert.deepStrictEqual([told, ctx.libOpen], [[BOTH], true]);
      act().toggle(); await landed("慢乙"); await soon();
      assert.deepStrictEqual(told, [BOTH], "又盖上了加载页");
      ready(); await until(() => told.length > 1, "回执");
      assert.deepStrictEqual(told, [BOTH, OUT]);
      await gone();
      await leave("慢丁"); await gone(); told.length = 0;
      const p = act().importFiles([file("净.json", { meta: { 名称: "净" }, nodes: [] })]);
      await landed("净"); ready(); await p; await soon();
      assert.deepStrictEqual(told, []);
    });
  });
  it("一次导入多张：都入库，只开最后一张，回执报张数", async () => {
    const { ctx, io } = mk();
    await io.boot();
    const before = (await ctx.lib!.list()).length, opened: string[] = [], at = ctx.lib!.getWorldAt;
    ctx.lib!.getWorldAt = async id => { const r = await at(id); opened.push(r.entry!.name); return r; };
    await act().importFiles(["甲", "乙", "丙"].map(n => file(n + ".json", { meta: { 名称: n }, nodes: [] })));
    assert.deepStrictEqual(opened, ["丙"]);
    assert.strictEqual((await ctx.lib!.list()).length, before + 3);
    assert.deepStrictEqual(said, ["提示 已导入 3 张地图，打开的是「丙」"]);
  });
  it("不是 JSON 的只报那一个，其余照导；入了库而打不开，说的是打不开", async () => {
    const { ctx, io } = mk();
    await io.boot();
    const bad = { name: "烂.json", text: async () => "{x" } as unknown as File;
    await act().importFiles([bad, file("好.json", { meta: { 名称: "好" }, nodes: [] })]);
    assert.match(said[0], /^弹框 「烂\.json」不是有效 JSON：/);
    assert.deepStrictEqual(said.slice(1), ["提示 已导入 1 张地图，1 个文件没有导入，打开的是「好」"]);
    said.length = 0;
    ctx.lib!.getWorldAt = async () => { throw new Error("读坏了"); };
    await act().importFiles([file("好.json", { meta: { 名称: "好" }, nodes: [] })]);
    assert.deepStrictEqual(said, ["弹框 「好.json」已经存进图库，但打开失败：读坏了\n可以在图库页再打开它。"]);
  });
  it("存入我的图库：回执在副本开好之后说，数据提示并在这一条里", async () => {
    const { ctx, io } = mk();
    await io.boot();
    g.location = new URL("https://x.example/a.html"); g.history = { replaceState() {} };
    try {
      setWorldState(normalizeWorld(odd("分享"))); ctx.meta = worldSig.peek()!.meta; readOnlySig.value = true;
      await act().adoptShared();
    } finally { delete g.location; delete g.history; }
    assert.deepStrictEqual(said, ["控制台 导入「分享」有 1 条提示：\n" + ODD, "提示 已存入图库「分享」　现在可以编辑了　⚠ 1 条数据提示"]);
    assert.deepStrictEqual([toastSig.peek()!.action!.label, readOnlySig.peek(), !!ctx.mapId], ["查看", false, true]);
  });
  it("替换当前图：数据提示的条数并在回执里、能点开看，在图幅外的随后说；致命就弹框、一字不改；没开着图先说这一句", async () => {
    mk();
    act().replaceCurrent(odd("替换"), "甲.json");
    assert.deepStrictEqual(said, ["弹框 当前没有打开的地图。"]);
    said.length = 0;
    setWorldState(normalizeWorld({ meta: { 名称: "原图" }, nodes: [] }));
    act().replaceCurrent(BROKEN, "坏.json");
    assert.deepStrictEqual(said, ["弹框 「坏.json」无法导入：\n" + FATAL]);
    assert.strictEqual((worldSig.peek() as World).meta.名称, "原图");
    said.length = 0;
    act().replaceCurrent(far("替换"), "甲.json");
    const got = toastSig.peek()!;
    assert.deepStrictEqual([said, got.undo, got.action!.label], [["控制台 导入「甲.json」有 1 条提示：\n" + ODD, "提示 已导入「甲.json」替换当前图，有 1 条数据提示"], true, "查看"]);
    assert.strictEqual((worldSig.peek() as World).meta.名称, "替换");
    await soon(); toastDone(got);
    assert.deepStrictEqual([said.at(-1), toastSig.peek()!.action!.label], [OUT, "移到图廓边上"]);
    act().replaceCurrent({ meta: { 名称: "干净" }, nodes: [] }, "乙.json");
    assert.deepStrictEqual([said.at(-1), toastSig.peek()!.action], ["提示 已导入「乙.json」替换当前图", undefined]);
  });
  it("旧档迁移：有问题的照收，底栏报几张、控制台逐条", async () => {
    const ls: Record<string, string> = { "yutu.maps.v1": JSON.stringify([{ id: "x", updatedAt: 1 }, { id: "y", updatedAt: 2 }]),
      "yutu.map.x": JSON.stringify(odd("旧甲")), "yutu.map.y": JSON.stringify({ meta: { 名称: "旧乙" }, nodes: [] }) };
    g.localStorage = { getItem: (k: string) => ls[k] ?? null };
    try {
      const { ctx, io } = mk();
      await io.boot();
      assert.strictEqual(ctx.bootNote, "已从旧版迁移 2 张、更新 0 张，其中 1 张的数据有不合规的地方，打开时请核对");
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

describe("图库打不开", () => {
  /** 开库就抛的浏览器里启动 */
  const booted = async (f: (ctx: ShellCtx) => Promise<void>): Promise<void> => {
    const idb = g.indexedDB;
    g.indexedDB = { open() { throw new Error("被别的标签占着"); } };
    try { const { ctx, io } = mk(); await io.boot(); await f(ctx); } finally { g.indexedDB = idb; }
  };
  it("进开始页，页上带着打不开的原因", () => booted(async () => {
    const v = libViewSig.peek();
    assert.deepStrictEqual([v.open, v.error, v.entries], [true, "被别的标签占着", []]);
  }));
  it("新建与导入：都说图库打不开和原因，不说成存储已满", () => booted(async () => {
    const down = "弹框 图库打不开，新建和导入都存不进去：被别的标签占着";
    said.length = 0;
    const w = normalizeWorld({ meta: { 名称: "新" }, nodes: [] });
    settingsSig.value = null;   // 点「创建」时面板已经关了
    act().createWorld(w);
    await until(() => said.length > 0, "弹框");
    assert.deepStrictEqual(said, [down]);
    await until(() => !!settingsSig.peek(), "新建面板重新打开");
    assert.deepStrictEqual([settingsSig.peek()!.mode, settingsSig.peek()!.from], ["create", w.meta], "带着刚填的参数");
    settingsSig.value = null;
    said.length = 0;
    await act().importFiles([file("甲.json", odd("甲")), file("乙.json", odd("乙"))]);
    assert.deepStrictEqual(said, [down]);
  }));
  it("打得开、存不进去：一样带着刚填的参数重开新建面板", async () => {
    const { ctx, io } = mk();
    await io.boot();
    ctx.lib!.create = async () => { throw new Error("满了"); };
    const w = normalizeWorld({ meta: { 名称: "新" }, nodes: [] });
    settingsSig.value = null; said.length = 0;
    act().createWorld(w);
    await until(() => !!settingsSig.peek(), "新建面板重新打开");
    assert.match(said.join(), /^弹框 「新」入库失败：满了/);
    assert.strictEqual(settingsSig.peek()!.from, w.meta);
    settingsSig.value = null;
  });
  it("打得开时没有这句", async () => {
    libViewSig.value = { ...libViewSig.peek(), open: false };
    await mk().io.boot();
    await until(() => libViewSig.peek().open, "开始页");
    assert.strictEqual(libViewSig.peek().error, null);
  });
});

it("文件夹图库失效：图库页带着读不到的原因，不当成空文件夹；切回浏览器图库就没有了", async () => {
  const { ctx, io } = mk();
  await io.boot();
  ctx.source = "folder";
  ctx.folderDir = { ...folder({}), async *entries() { throw new Error("找不到文件夹"); } } as unknown as FolderHandle;
  await io.refreshLib();
  assert.deepStrictEqual([libViewSig.peek().error, libViewSig.peek().entries], ["找不到文件夹", []]);
  ctx.source = "browser"; ctx.folderDir = null;
  await io.refreshLib();
  assert.strictEqual(libViewSig.peek().error, null);
});

describe("新建", () => {
  it("建图时图幅被收过：图开好之后的回执带上那句说明；没收过就不另出回执", async () => {
    const { io } = mk();
    await io.boot();
    act().createWorld(normalizeWorld({ meta: { 名称: "新甲" }, nodes: [] }), "经度只收 -180 ~ 180；经度改成 100 ~ 180");
    await until(() => said.length > 0, "回执");
    assert.deepStrictEqual([worldSig.peek()!.meta.名称, said], ["新甲", ["提示 已创建「新甲」　⚠ 经度只收 -180 ~ 180；经度改成 100 ~ 180"]]);
    said.length = 0;
    act().createWorld(normalizeWorld({ meta: { 名称: "新乙" }, nodes: [] }), "");
    await until(() => worldSig.peek()!.meta.名称 === "新乙" && !loadStageSig.peek(), "开图");
    assert.deepStrictEqual(said, []);
  });
  it("战场模板：地形没生成出来就不入库、不打开，带着刚填的参数重开新建面板；生成出来了，底稿与河一起存进去", async () => {
    const { ctx, io } = mk(), river = [{ type: "river", from: "", to: "", pts: [[100.1, 30.1], [100.2, 30.2]] }];
    let made: unknown = null;
    Object.assign(ctx.routeClient, { template: async () => made });
    await io.boot();
    const names = async (): Promise<string[]> => (await ctx.lib!.list()).map(e => e.name).filter(n => n.startsWith("模板")), w = blankTacticalWorld({ 名称: "模板图", lon: 100, lat: 30, diaKm: 20, battleYear: 0, tpl: "valley", tplSeed: 7 }, "2000-01-01");
    settingsSig.value = null; said.length = 0;
    act().createWorld(w);
    await until(() => !!settingsSig.peek(), "新建面板重新打开");
    assert.match(said.join(), /^弹框 按模板生成地形没有成功，这张图没有创建/);
    assert.deepStrictEqual([await names(), worldSig.peek(), loadStageSig.peek(), settingsSig.peek()!.from], [[], null, null, w.meta]);
    settingsSig.value = null; made = { snap: templateTerrain(w.meta, gridGeom(w.meta))!.snap, edges: river };
    act().createWorld(w);
    await until(() => worldSig.peek()?.meta.名称 === "模板图" && !loadStageSig.peek(), "开图");
    assert.deepStrictEqual([await names(), worldSig.peek()!.edges.length, settingsSig.peek()], [["模板图"], 1, null]);
    assert.ok(worldSig.peek()!.terrainSnap, "带着底稿");
  });
});

describe("离开页面", () => {
  it("还没存的改动在离开那一刻写下去，同一刻就告诉别的标签，不等写完——页面可能活不到那时候", async () => {
    const posts: { t: string; map?: string }[] = [], on = new Map<string, (e: unknown) => void>(), add = g.addEventListener;
    g.BroadcastChannel = class { postMessage(m: { t: string }): void { posts.push(m); } };
    g.addEventListener = (k: string, f: (e: unknown) => void) => { on.set(k, f); };
    try {
      const { ctx, io } = mk();
      await io.boot();
      await act().importFiles([file("甲.json", { meta: { 名称: "甲" }, nodes: [] })]);
      io.autosave.touch();
      posts.length = 0;
      on.get("beforeunload")!({ preventDefault() {} });
      assert.deepStrictEqual(posts.map(m => [m.t, m.map]), [["saved", "browser:" + ctx.mapId]]);
      await io.autosave.flush();
      assert.ok(ctx.savedAt && posts.length === 1, "写完不再说第二遍");
    } finally { g.BroadcastChannel = undefined; g.addEventListener = add; }
  });
});

describe("换图", () => {
  it("没存过视角的图按初始取景（装得下就居中）；存过的照存的停；深链给的照给的停", async () => {
    const got: unknown[][] = [], was = hostStub.setView; hostStub.setView = (...a) => { got.push(a); };
    const W0 = (名称: string) => ({ meta: { 名称, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 }, view: { lon0: 101, lat0: 31, degPerPx0: 0.01 } }, nodes: [] });
    try {
      const { ctx, io } = mk();
      await io.boot();
      const e = await ctx.lib!.create(W0("没存过") as never), open = async (): Promise<void> => { const n = got.length; act().open(e.id); await until(() => got.length > n && !loadStageSig.peek(), "开图"); };
      await open();
      assert.deepStrictEqual(got.at(-1), [{ lon0: 101, lat0: 31, degPerPx: 0.01 }, "center"]);
      await ctx.lib!.patchEntry(e.id, { view: { lon0: 103.5, lat0: 33, degPerPx: 0.02 } }, false);
      ctx.mapId = null;   // 离开时别把相机的替身值回写进快照
      await open();
      assert.deepStrictEqual(got.at(-1), [{ lon0: 103.5, lat0: 33, degPerPx: 0.02 }, "fit"]);
      served = { "v.json": W0("深链") };
      await mk("#sample=v.json&lon=103&lat=30.5&z=0.005").io.boot();
      assert.deepStrictEqual(got.at(-1)!.slice(1), ["fit"]);
      assert.deepStrictEqual([(got.at(-1)![0] as { lon0: number }).lon0, (got.at(-1)![0] as { lat0: number }).lat0], [103, 30.5]);
    } finally { hostStub.setView = was; }
  });
  it("只读演示一张本机图：回图库与切走都不改它存着的视角", async () => {
    const { ctx, io } = mk(), view = { lon0: 103.5, lat0: 33, degPerPx: 0.02 };
    await io.boot();
    const e = await ctx.lib!.create({ meta: { 名称: "演示" }, nodes: [] } as never), seen = async () => (await ctx.lib!.getWorldAt(e.id)).entry!.view;
    await ctx.lib!.patchEntry(e.id, { view }, false);
    const go = async (): Promise<void> => { act().open(e.id); await until(() => ctx.mapId === e.id && !loadStageSig.peek(), "开图"); ctx.view.lon0 = 1; await io.goHome(); await soon(); };
    readOnlySig.value = true; await go();
    assert.deepStrictEqual(await seen(), view);
    readOnlySig.value = false; await go();
    assert.strictEqual((await seen())!.lon0, 1, "平常开着的照存");
  });
  it("文件夹写不进去：弹框带着原因", async () => {
    const { ctx, io } = mk();
    await io.boot();
    ctx.source = "folder"; ctx.folderDir = { ...folder({}), getFileHandle: async () => { throw new Error("授权收回了"); } } as unknown as FolderHandle;
    await act().importFiles([file("甲.json", { meta: { 名称: "甲" }, nodes: [] })]);
    assert.ok(said.some(s => /^弹框 写入文件夹失败：授权收回了/.test(s)), said.join("\n"));
  });
  it("上一张图的保存时刻与保存失败不带到新图上", async () => {
    const { ctx, io } = mk();
    await io.boot();
    await act().importFiles([file("甲.json", { meta: { 名称: "甲" }, nodes: [] })]);
    io.autosave.touch(); await io.autosave.flush();
    ctx.lib!.save = async () => { throw new Error("满了"); };
    io.autosave.touch(); await io.autosave.flush();
    assert.deepStrictEqual([!!ctx.savedAt, errText(ctx.saveErr), io.autosave.pending], [true, "满了", true], "前提：甲存过一次、后来存不进去");
    await act().importFiles([file("乙.json", { meta: { 名称: "乙" }, nodes: [] })]);   // 确认框恒答「离开并丢弃」
    assert.strictEqual(worldSig.peek()!.meta.名称, "乙");
    assert.deepStrictEqual([ctx.savedAt, ctx.saveErr, io.autosave.pending], [null, null, false]);
  });
});

describe("没算完的图与重复建图", () => {
  /** 能卡住「地形算完」的外壳 */
  const held = (): { io: LibraryIO; ctx: ShellCtx; done: () => void } => {
    let waiters: (() => void)[] = [];
    const settled0 = hostStub.settled;
    (hostStub as { settled: () => Promise<void> }).settled = () => new Promise<void>(r => { waiters.push(r); });
    const { ctx, io } = mk();
    return { ctx, io, done: () => { (hostStub as { settled: () => Promise<void> }).settled = settled0; const ws = waiters; waiters = []; ws.forEach(r => r()); } };
  };
  it("加载页点了返回图库、地形还没算完：再回到图上要重新盖上加载页，算完才撤", async () => {
    const { ctx, io, done } = held();
    try {
      await io.boot();
      const opening = act().importFiles([file("甲.json", { meta: { 名称: "大图" }, nodes: [] })]);
      await until(() => !!loadStageSig.peek()?.back, "加载页出返回钮");
      loadStageSig.peek()!.back!();
      await opening;
      assert.deepStrictEqual([ctx.libOpen, loadStageSig.peek()], [true, null]);
      act().toggle();
      assert.deepStrictEqual([ctx.libOpen, loadStageSig.peek()?.name], [false, "大图"], "「返回当前地图」");
      loadStageSig.peek()!.back!();
      await until(() => ctx.libOpen && !loadStageSig.peek(), "回图库");
      io.hideHome();
      assert.strictEqual(loadStageSig.peek()?.name, "大图", "Esc 同此");
      done();
      await until(() => !loadStageSig.peek(), "算完撤掉");
      act().toggle(); act().toggle();
      assert.deepStrictEqual([ctx.libOpen, loadStageSig.peek()], [false, null], "算完之后来回不再盖");
    } finally { done(); }
  });
  it("示例连点两下只建一张", async () => {
    const { ctx, io } = mk();
    await io.boot();
    const n = (await ctx.lib!.list()).length;
    await Promise.all([act().newFromSample("mono"), act().newFromSample("mono")]);
    assert.strictEqual((await ctx.lib!.list()).length, n + 1);
    await act().newFromSample("mono");
    assert.strictEqual((await ctx.lib!.list()).length, n + 2, "建完一张之后还能再建");
  });
  it("换图：底栏的光标读数清掉，不留上一张图的经纬度与高程", async () => {
    const { io } = mk();
    await io.boot();
    foot.textContent = "经纬度 121.00°, 31.00° ｜ 高程 45m";
    await act().importFiles([file("甲.json", { meta: { 名称: "甲" }, nodes: [] })]);
    assert.strictEqual(foot.textContent, "经纬度 —");
  });
});

describe("生成战术图之后", () => {
  it("带过来几样就说几样，数得出来的给数，没有的不提", () => {
    const w = (o: object): World => ({ meta: {}, nodes: [], edges: [], factions: [], decor: [], units: [], ...o }) as unknown as World;
    assert.strictEqual(tacCarried(w({})), "当年的地形");
    assert.strictEqual(tacCarried(w({ nodes: [{ type: "city" }, { type: "label" }, { type: "fort" }], edges: [{}], factions: [{}, {}], decor: [{}, {}, {}] })),
      "当年的地形、2 个地点、1 条标注、1 条连线、2 个派系、3 处布景");
  });
  it("回执说清带了什么、下一步去哪", async () => {
    const { ctx, io } = mk();
    (ctx as unknown as { grid: unknown }).grid = null;
    (hostStub as unknown as { snapSource: () => Promise<null> }).snapSource = async () => null;
    await io.boot();
    await act().importFiles([file("母.json", { meta: { 名称: "母图", terrain: "plain", bbox: { lonMin: 100, lonMax: 110, latMin: 30, latMax: 36 } }, nodes: [{ id: "e", type: "event", 名称: "某役", year: 5, lon: 105, lat: 33 }] })]);
    said.length = 0;
    assert.strictEqual(await io.genTactical(worldSig.peek()!.nodes[0], 60, "none"), true);
    assert.strictEqual(worldSig.peek()!.meta.mapKind, "tactical");
    assert.match(toastSig.peek()!.text, /^已生成「.*某役.*」，带过来：当年的地形。部队要自己摆$/, "战场里一个地点、一条连线都没有");
    toastSig.peek()!.action!.run();
    assert.strictEqual(railToolOf(modeSig.peek(), editSubSig.peek()), "units");
  });
});

describe("导入 JSON 替换当前图", () => {
  const snap = (h: string) => ({ bb: { lonMin: 0, lonMax: 1, latMin: 0, latMax: 1 }, step: 1, cols: 1, rows: 1, names: ["plain"], sea: -1, runs: [0, 1], hstep: 1, hcols: 1, hrows: 1, h });
  const img = (名称: string, h: string) => ({ meta: { 名称, terrain: "snapshot", bbox: { lonMin: 0, lonMax: 1, latMin: 0, latMax: 1 } }, nodes: [], terrainSnap: snap(h) });
  it("只读态：世界一字不动，只说改不了，不说已导入", () => {
    mk();
    setWorldState(normalizeWorld({ meta: { 名称: "原图" }, nodes: [] }));
    const w0 = worldSig.peek(), text = JSON.stringify(w0);
    readOnlySig.value = true;
    act().replaceCurrent({ meta: { 名称: "替换" }, nodes: [] }, "甲.json");
    assert.strictEqual(worldSig.peek(), w0);
    assert.strictEqual(JSON.stringify(w0), text);
    assert.strictEqual(canUndoSig.peek(), false);
    assert.strictEqual(said.length, 1);
    assert.match(said[0], /只读分享的地图，未作改动/);
  });
  it("上一份的高点、规则场与时间轴粗细档不留给新的；手动切过的档也不算数", () => {
    mk();
    const day = { meta: { 名称: "一日", mapKind: "tactical", tacSpan: [3, 5], phases: [{ t: 3.5, 名称: "午" }] }, nodes: [] };
    setWorldState(normalizeWorld(structuredClone(day)), "m1"); setGrain(true);
    ruleFieldSig.value = { data: new Float32Array(4) } as never; landedRuleField();
    spotTableSig.value = { f: ruleFieldSig.peek()!, t: { idx: new Int32Array(0), prom: new Float32Array(0) } };
    act().replaceCurrent({ meta: { 名称: "战略" }, nodes: [{ id: "a", type: "city", lon: 1, lat: 2, since: 100, until: 200 }] }, "甲.json");
    const now = () => [subDaySig.peek(), spotTableSig.peek(), ruleFieldSig.peek(), landedRuleField()];
    assert.deepStrictEqual(now(), [false, null, null, null]);
    setWorldState(worldSig.peek()!, "m1");
    assert.strictEqual(subDaySig.peek(), false, "再开这张图也按新内容定");
  });
  it("上一份的选中与视域结果一并清掉，年份钳进新档的范围；撤销回到原图", () => {
    mk();
    setWorldState(normalizeWorld({ meta: { 名称: "原图" }, nodes: [{ id: "a", type: "city", lon: 1, lat: 2 }] }));
    selSig.value = { kind: "node", id: "a" };
    visMaskSig.value = { unit: new Map([["u", []]]), node: new Map() } as never;
    detectSig.value = new Map([["u", []]]); visFailSig.value = true; yearSig.value = 99999;
    act().replaceCurrent({ meta: { 名称: "替换" }, nodes: [{ id: "e", type: "event", evtype: "battle", lon: 1, lat: 2, year: 3100 }] }, "甲.json");
    assert.deepStrictEqual([selSig.peek(), visMaskSig.peek().unit.size, detectSig.peek().size, visFailSig.peek(), yearSig.peek()], [null, 0, 0, false, 3100]);
    undoWorld();
    assert.deepStrictEqual([worldSig.peek()!.meta.名称, canUndoSig.peek()], ["原图", false]);
  });
  it("两份只有地形底稿不同：替换与撤销都让地形重建", () => {
    mk();
    setWorldState(normalizeWorld(img("图", btoa("\0\0\0\0"))));
    const s0 = worldSig.peek()!.terrainSnap, v0 = gridVerSig.peek();
    act().replaceCurrent(img("图", btoa("\0\0\x80?")), "甲.json");
    assert.strictEqual(gridVerSig.peek(), v0 + 1);
    undoWorld();
    assert.strictEqual(worldSig.peek()!.terrainSnap, s0);
    assert.strictEqual(gridVerSig.peek(), v0 + 2);
  });
});

describe("复制只读链接", () => {
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  let copied: string[] = [];
  const at = async (href: string, 说明 = ""): Promise<void> => {
    copied = [];
    mk();
    setWorldState(normalizeWorld({ meta: { 名称: "图", ...(说明 && { 说明 }) }, nodes: [] }));
    g.location = new URL(href);
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (t: string) => { copied.push(t); } } } });
    try { await act().copyShareLink(); }
    finally { delete g.location; Object.defineProperty(globalThis, "navigator", nav); }
  };
  it("在线版：复制的是当前网址加数据", async () => {
    await at("https://example.org/a/#map=x");
    assert.deepStrictEqual(said, ["提示 已复制只读链接"]);
    assert.match(copied[0], /^https:\/\/example\.org\/a\/#ro=1&/);
  });
  it("图太大：链接长到浏览器打不开就不复制，说清改发只读网页", async () => {
    let r = 1; const noise = Array.from({ length: 400_000 }, () => (r = r * 48271 % 2147483647).toString(36)).join("");   // 压不动的内容
    await at("https://example.org/a/", noise);
    assert.deepStrictEqual(copied, []);
    assert.strictEqual(said.length, 1);
    assert.match(said[0], /这张图太大，链接要 [\d.]+ MB.*没有复制.*只读网页/);
    await at("https://example.org/a/", "平".repeat(4_000_000));   // 原文十几兆、压得动的照发
    assert.strictEqual(copied.length, 1);
  });
  it("离线单文件：网址是本机路径，别人打不开——不复制，说清能怎么分享", async () => {
    await at("file:///C:/%E5%9B%BE/Chorograph.html");
    assert.deepStrictEqual(copied, []);
    assert.strictEqual(said.length, 1);
    assert.match(said[0], /^弹框 .*没有复制[^]*在线版[^]*导出 JSON/);
  });
});

describe("导入 GeoJSON：起讫相同的进回执、没建成不报已导入", () => {
  const feat = (geometry: unknown, properties: object) => ({ type: "Feature", geometry, properties });
  const GEO = { type: "FeatureCollection", features: [
    feat({ type: "Point", coordinates: [100, 40] }, { name: "甲", beg: 221, end: 221 }),
    feat({ type: "Point", coordinates: [101, 41] }, { name: "乙", beg: 221, end: 280 }),
    feat({ type: "Polygon", coordinates: [[[100, 40], [102, 40], [102, 42], [100, 40]]] }, { name: "丙", beg: 230, end: 221 })] };
  const run = async (data: unknown, target: "merge" | GeoNewMap): Promise<void> => {
    act().importGeoFile(file("县治.geojson", data), "lib");
    await until(() => !!geoImportSig.peek(), "映射弹层");
    const req = geoImportSig.peek()!;
    geoImportSig.value = null; said.length = 0;
    req.onApply(guessMapping(req.scan), target);
  };
  const span = (path: string, a: number, b: number) => `${path}：起讫倒置（起 ${a} ≥ 讫 ${b}），该项在任何时刻都不会出现`;
  const DONE = "提示 已导入 2 个地点、1 层涂域　⚠ 其中 2 项起讫相同或倒置，任何时刻都不会出现　共 2 条提示";

  it("新建一张图：逐条进控制台，回执最后说", async () => {
    await mk().io.boot();
    await run(GEO, GEO_NEW);
    await until(() => said.some(t => t.includes("已导入")), "回执");
    const list = span("factions[0].paint[0]", 230, 221) + "\n" + span("nodes[0]", 221, 221);
    assert.deepStrictEqual(said, ["控制台 导入「县治.geojson」有 2 条提示：\n" + list, DONE]);
    said.length = 0;
    toastSig.peek()!.action!.run();
    assert.deepStrictEqual(said, ["弹框 「县治.geojson」\n" + list]);
    assert.deepStrictEqual(worldSig.peek()!.nodes.map(n => [n.名称, n.since, n.until]), [["甲", 221, 221], ["乙", 221, 280]], "数据照原样进来");
  });
  it("新建一张图：缺省按地球半径与公元历建，量距对得上真实里程", async () => {
    await mk().io.boot();
    await run({ ...GEO, features: [
      feat({ type: "Point", coordinates: [108.94, 34.26] }, { name: "长安", beg: "公元前202年", end: 9 }),
      feat({ type: "Point", coordinates: [112.45, 34.62] }, { name: "洛阳", beg: 25, end: 220 })] }, GEO_NEW);
    await until(() => said.some(t => t.includes("已导入")), "回执");
    const w = worldSig.peek()!, [a, b] = w.nodes;
    assert.ok(Math.abs(distKm(w.meta, a.lon, a.lat, b.lon, b.lat) - 324) < 2, String(distKm(w.meta, a.lon, a.lat, b.lon, b.lat)));
    assert.strictEqual(fmtYear(calOf(w.meta.calendar), a.since!), "公元前202");
  });
  it("新建一张图：半径与历法照面板上定的来", async () => {
    await mk().io.boot();
    await run(GEO, { radiusKm: 3390 });
    await until(() => said.some(t => t.includes("已导入")), "回执");
    const m = worldSig.peek()!.meta;
    assert.deepStrictEqual([m.planetRadiusKm, m.calendar], [3390, undefined]);
  });
  it("新建一张图：文件里的坐标越过 ±180° 就不建，说清范围与怎么改；只是四周的余量越过照建", async () => {
    const { ctx, io } = mk(), pt = (lon: number) => feat({ type: "Point", coordinates: [lon, 40] }, { name: "p" + lon });
    await io.boot();
    const count = async () => (await ctx.lib!.list()).length, before = await count();
    await run({ ...GEO, features: [pt(170), pt(195.5)] }, GEO_NEW);
    await until(() => said.length > 0, "弹框");
    assert.match(said[0], /^弹框 「县治\.geojson」没有导入：文件里的经度是 170 ~ 195\.5，球面图只收 -180 ~ 180/);
    assert.strictEqual(await count(), before);
    await run({ ...GEO, features: [pt(150), pt(179.9)] }, GEO_NEW);
    await until(() => said.some(t => t.includes("已导入")), "回执");
    assert.deepStrictEqual([worldSig.peek()!.nodes.length, worldSig.peek()!.meta.bbox!.lonMax], [2, 180]);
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
  it("起讫相同的多过清单的五十条上限：回执的条数照实报", async () => {
    mk();
    setWorldState(normalizeWorld({ meta: { 名称: "原图" }, nodes: [] }));
    await run({ ...GEO, features: Array.from({ length: 60 }, () => GEO.features[0]) }, "merge");
    await until(() => said.length > 1, "回执");
    assert.strictEqual(said[1], "提示 已导入 60 个地点　⚠ 其中 60 项起讫相同或倒置，任何时刻都不会出现　共 60 条提示");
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
    await run(GEO, GEO_NEW);
    await until(() => said.some(t => t.startsWith("弹框")), "弹框");
    await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual(said.slice(-1), ["弹框 「县治.geojson」入库失败：满了\n（浏览器存储可能已满——可先删掉几张地图，或改用「📁 链接文件夹」）"]);
    assert.strictEqual(said.some(t => t.includes("已导入")), false);
  });
});
