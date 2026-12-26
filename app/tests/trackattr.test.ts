/* 随航点变的部队属性（上级、阵营、正面与纵深、火力 / 视野 / 雷达半径）：读端回溯、明写成没有、写端落键、
   清洗与校验，以及它们在摆位与视域成单里按当刻取值。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Camera } from "../src/core/projection.ts";
import { trackDeclAt, unitFactionAt, unitFireKmAt, unitFootKmAt, unitInheritedAt, unitInheritedText, unitOrgAt, unitRadarKmAt, unitVantageM, unitVisionKmAt } from "../src/core/units.ts";
import { applyUnitForm, removeFaction, setUnitRing, setUnitWaypointNum, setUnitWaypointText, type UnitFormValues } from "../src/app/editops.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { objectIssues, validateWorld } from "../src/core/validate.ts";
import { layoutUnits, pickUnit, unitSpots } from "../src/render/unitlayout.ts";
import { pickRangeHandle } from "../src/render/units.ts";
import { drawOverlay } from "../src/render/overlay.ts";
import { legendItems } from "../src/render/legend.ts";
import { sightReqs, visObservers } from "../src/shell/viewshed.ts";
import { VANTAGE_M } from "../src/core/constants.ts";
import type { Meta, TrackPt, Unit, World } from "../src/core/types.ts";
import type { SightRes } from "../src/worker/routeProto.ts";

const META: Meta = { terrain: "plain", gridN: 48, mapKind: "tactical", period: "modern", markPx: 20, kmPerDeg: 111.19, worldModel: "flat",
  bbox: { lonMin: 99, lonMax: 101, latMin: 29, latMax: 31 } };
const mk = (units: Unit[]): World => ({ meta: META, factions: [{ id: "a", 名称: "甲", color: "#2255aa" }, { id: "b", 名称: "乙", color: "#aa2222" }],
  nodes: [], edges: [], decor: [], terrainOverrides: [], units });
/** 一支带基线的部队：t=0、10、20 三个航点，原地不动 */
const base = (over: Partial<Unit> = {}): Unit => ({ id: "u", 名称: "某部", kind: "mart", arm: "land", faction: "a", org: "第 1 军",
  frontKm: 2, depthKm: 0.5, range: 12, vision: 6, radar: 30,
  track: [{ t: 0, lon: 100, lat: 30 }, { t: 10, lon: 100, lat: 30 }, { t: 20, lon: 100, lat: 30 }], ...over });

describe("随航点变的属性：读端", () => {
  it("没声明＝沿用基线；声明了自那一航点起生效，后面没再声明的照旧沿用它", () => {
    const u = base();
    u.track[1] = { ...u.track[1], org: "第 2 军", faction: "b", frontKm: 4, range: 20, vision: 3, radar: 50 };
    for (const T of [0, 9.9]) {
      assert.equal(unitOrgAt(u, T), "第 1 军"); assert.equal(unitFactionAt(u, T), "a");
      assert.deepEqual(unitFootKmAt(u, T), { front: 2, depth: 0.5 });
      assert.deepEqual([unitFireKmAt(u, T), unitVisionKmAt(u, T), unitRadarKmAt(u, T)], [12, 6, 30]);
    }
    for (const T of [10, 15, 20, 99]) {
      assert.equal(unitOrgAt(u, T), "第 2 军"); assert.equal(unitFactionAt(u, T), "b");
      assert.deepEqual(unitFootKmAt(u, T), { front: 4, depth: 0.5 }, "纵深没声明，照旧是基线那份");
      assert.deepEqual([unitFireKmAt(u, T), unitVisionKmAt(u, T), unitRadarKmAt(u, T)], [20, 3, 50]);
    }
  });
  it("明写成没有：数值 0、文本空串，都算声明，不落回基线；之后再声明又有了", () => {
    const u = base();
    u.track[1] = { ...u.track[1], org: "", faction: "", frontKm: 0, range: 0, vision: 0, radar: 0 };
    u.track[2] = { ...u.track[2], range: 8, org: "第 3 军" };
    assert.equal(unitOrgAt(u, 12), ""); assert.equal(unitFactionAt(u, 12), "");
    assert.equal(unitFootKmAt(u, 12), null, "正面 0＝收起阵形");
    assert.equal(unitVantageM(u, 12), VANTAGE_M, "没有阵形＝驻地按缺省");
    assert.ok(unitVantageM(u, 5) > VANTAGE_M, "有阵形时按长边的一半");
    assert.deepEqual([unitFireKmAt(u, 12), unitVisionKmAt(u, 12), unitRadarKmAt(u, 12)], [0, 0, 0]);
    assert.equal(unitFireKmAt(u, 20), 8); assert.equal(unitOrgAt(u, 20), "第 3 军");
    assert.equal(unitVisionKmAt(u, 20), 0, "视野没再声明：还是没有");
  });
  it("未入场读基线；航点上的 null、负数、非文本不算声明；没有远程投射能力的兵种火力恒 0", () => {
    const u = base();
    u.track[0] = { ...u.track[0], org: "入场时", range: 5 };
    assert.equal(unitOrgAt(u, -1), "第 1 军"); assert.equal(unitFireKmAt(u, -1), 12);
    u.track[1] = { ...u.track[1], range: null as unknown as number, vision: -3, org: 7 as unknown as string };
    assert.equal(unitFireKmAt(u, 10), 5, "null 不是声明"); assert.equal(unitVisionKmAt(u, 10), 6, "负数不是声明"); assert.equal(unitOrgAt(u, 10), "入场时");
    const inf = base({ kind: "linf" }); inf.track[1] = { ...inf.track[1], range: 9 };
    assert.equal(unitFireKmAt(inf, 15), 0);
  });
  it("纵深声明成 0＝按正面折算；占位符给的是「不声明时沿用什么」", () => {
    const u = base(); u.track[1] = { ...u.track[1], frontKm: 6, depthKm: 0, org: "第 2 军", faction: "b" };
    assert.deepEqual(unitFootKmAt(u, 10), { front: 6, depth: 1 });
    assert.equal(unitInheritedAt(u, 1, "frontKm"), 2); assert.equal(unitInheritedAt(u, 2, "frontKm"), 6);
    assert.equal(unitInheritedAt(u, 0, "radar"), 30); assert.equal(unitInheritedAt(base({ radar: undefined }), 0, "radar"), null);
    assert.equal(unitInheritedText(u, 1, "org"), "第 1 军"); assert.equal(unitInheritedText(u, 2, "org"), "第 2 军");
    assert.equal(unitInheritedText(u, 2, "faction"), "b"); assert.equal(unitInheritedText(base({ faction: null }), 0, "faction"), "");
  });
});

describe("随航点变的属性：写端", () => {
  it("数值格：空＝删键回到沿用，0 留着（明写成没有），负数按删键", () => {
    const w = mk([base()]), u = w.units[0];
    setUnitWaypointNum(w, "u", 1, "range", "0"); assert.equal(u.track[1].range, 0);
    setUnitWaypointNum(w, "u", 1, "frontKm", "3.5"); assert.equal(u.track[1].frontKm, 3.5);
    setUnitWaypointNum(w, "u", 1, "range", ""); assert.ok(!("range" in u.track[1]));
    setUnitWaypointNum(w, "u", 1, "frontKm", "-1"); assert.ok(!("frontKm" in u.track[1]));
  });
  it("上级与阵营：null＝删键，空串＝明写成没有；阵营只收本图有的派系", () => {
    const w = mk([base()]), u = w.units[0];
    setUnitWaypointText(w, "u", 1, "org", " 第 9 军 "); assert.equal(u.track[1].org, "第 9 军");
    setUnitWaypointText(w, "u", 1, "org", ""); assert.equal(u.track[1].org, "");
    setUnitWaypointText(w, "u", 1, "org", null); assert.ok(!("org" in u.track[1]));
    setUnitWaypointText(w, "u", 1, "faction", "b"); assert.equal(u.track[1].faction, "b");
    setUnitWaypointText(w, "u", 1, "faction", "没有这个派系"); assert.ok(!("faction" in u.track[1]));
    setUnitWaypointText(w, "u", 1, "faction", ""); assert.equal(u.track[1].faction, "");
    assert.equal(setUnitWaypointText(w, "u", 9, "org", "x"), false);
  });
  it("拖圈手柄改的是当刻生效的那一处：出自航点就改那个航点，出自基线就改基线", () => {
    const w = mk([base()]), u = w.units[0];
    u.track[1] = { ...u.track[1], range: 20 };
    assert.equal(trackDeclAt(u, 5, "range"), -1); assert.equal(trackDeclAt(u, 15, "range"), 1); assert.equal(trackDeclAt(u, 25, "range"), 1);
    setUnitRing(w, "u", "range", 14.26, 5);
    assert.equal(u.range, 14.3, "头一段出自基线"); assert.equal(u.track[1].range, 20);
    setUnitRing(w, "u", "range", 31.44, 25);
    assert.equal(u.track[1].range, 31.4, "后面沿用的是第 2 个航点的声明"); assert.equal(u.range, 14.3);
    assert.equal(unitFireKmAt(u, 25), 31.4, "拖完读到的就是刚写的");
    setUnitRing(w, "u", "range", 0.01, 25);
    assert.equal(u.track[1].range, 0, "航点上拖到近零＝明写成没有，不删键（删了会落回基线那一圈）"); assert.equal(unitFireKmAt(u, 25), 0);
  });
  it("删派系：基线清空，航点上改属到它的那一处变成无所属，不倒回上一个阵营", () => {
    const w = mk([base()]), u = w.units[0];
    u.track[1] = { ...u.track[1], faction: "b" };
    removeFaction(w, "b");
    assert.equal(u.faction, "a"); assert.equal(u.track[1].faction, ""); assert.equal(unitFactionAt(u, 15), "");
  });
});

describe("随航点变的属性：清洗与校验", () => {
  it("航点上的上级与阵营只收文本：去两头空白，空串留着，别的删键", () => {
    const raw = mk([base()]);
    raw.units[0].track[1] = { ...raw.units[0].track[1], org: "  第 2 军 ", faction: "" };
    raw.units[0].track[2] = { ...raw.units[0].track[2], org: 3 as unknown as string, faction: {} as unknown as string };
    const u = normalizeWorld(JSON.parse(JSON.stringify(raw))).units[0];
    assert.equal(u.track[1].org, "第 2 军"); assert.equal(u.track[1].faction, "");
    assert.ok(!("org" in u.track[2]) && !("faction" in u.track[2]));
  });
  it("校验：航点上改属到不存在的派系要报；空串与本图的派系不报；非文本要报", () => {
    const w = mk([base()]);
    w.units[0].track[1] = { ...w.units[0].track[1], faction: "幽灵", org: 5 as unknown as string };
    w.units[0].track[2] = { ...w.units[0].track[2], faction: "" };
    const ws = validateWorld(w).warnings.filter(x => x.path.startsWith("units[0].track"));
    assert.deepEqual(ws.map(x => x.path).sort(), ["units[0].track[1].faction", "units[0].track[1].org"]);
    w.units[0].track[1] = { ...w.units[0].track[1], faction: "b", org: "第 2 军" };
    assert.deepEqual(validateWorld(w).warnings.filter(x => x.path.startsWith("units[0]")), []);
  });
});

describe("部队的检查与别的对象同一组", () => {
  it("航点上的存量不是合法的数、部队起讫倒置：打开时提示，逐个对象查也是同一句", () => {
    const w = mk([base({ since: 9, until: 3 })]);
    w.units[0].track[1] = { ...w.units[0].track[1], strength: 0, range: -4, vision: 3 };
    const ws = validateWorld(w).warnings.filter(x => x.path.startsWith("units[0]"));
    assert.deepEqual(ws.map(x => x.path), ["units[0].track[1].strength", "units[0].track[1].range", "units[0]"]);
    assert.match(ws[0].msg, /兵力不是合法的数（现为 0）/); assert.match(ws[1].msg, /火力半径不是合法的数/); assert.match(ws[2].msg, /起讫倒置/);
    assert.deepEqual(objectIssues(w, "unit", w.units[0], String), ws.map(x => x.msg));
    assert.deepEqual(objectIssues(mk([base()]), "unit", base(), String), []);
  });
  it("兵力与满编不足一人：当没填，不存成 0（存成 0 读端不认，格子里却显示 0）", () => {
    const w = mk([base({ strength: 500, full: 800 })]), u = w.units[0];
    setUnitWaypointNum(w, "u", 1, "strength", "0.4"); assert.ok(!("strength" in u.track[1]));
    setUnitWaypointNum(w, "u", 1, "strength", "0.6"); assert.equal(u.track[1].strength, 1);
    applyUnitForm(u, { 名称: "某部", faction: "a", kind: "mart", strength: "0.4", full: "0.3", speed: "" } as UnitFormValues);
    assert.ok(!("strength" in u) && !("full" in u));
  });
});

describe("随航点变的属性：摆位与视域按当刻取值", () => {
  const cam: Camera = { lon0: 100, lat0: 30, degPerPx: 0.0002, w: 800, h: 600, flat: true, lonShift: 0 };
  it("阵形收起之后不再有前沿线；改隶之后不再与原上级并成一个军级记号", () => {
    const u = base(); u.track[1] = { ...u.track[1], frontKm: 0 };
    assert.ok(unitSpots(cam, META, mk([u]), 5)[0].foot, "前一段有前沿线");
    assert.equal(unitSpots(cam, META, mk([u]), 15)[0].foot, null);
    const far: Camera = { ...cam, degPerPx: 0.01 };
    const mkU = (id: string, dy: number): Unit => ({ id, 名称: id, kind: "linf", faction: "a", org: "第 1 军", strength: 1000,
      track: [{ t: 0, lon: 100, lat: 30 + dy * 0.01 }, { t: 10, lon: 100, lat: 30 + dy * 0.01 }] });
    const p = mkU("p", 0), q = mkU("q", 40);
    q.track[1] = { ...q.track[1], org: "第 2 军" };
    assert.equal(layoutUnits(far, META, mk([p, q]), 5).stacks.length, 1, "同上级、64 px 以内：并成军级记号");
    assert.equal(layoutUnits(far, META, mk([p, q]), 15).stacks.length, 0, "改隶之后各画各的（相距 40 px，不够并摞）");
    q.track[1] = { ...q.track[1], org: "第 1 军", faction: "b" };
    assert.equal(layoutUnits(far, META, mk([p, q]), 15).stacks.length, 0, "换了阵营也不并");
  });
  it("视域成单：各圈半径与驻地按当刻的值进单；没有了的圈不成单", () => {
    const u = base(); u.track[1] = { ...u.track[1], vision: 3, range: 0, radar: 50, frontKm: 0 };
    const L = { vision: true, ranges: true, radar: true };
    const at = (T: number) => Object.fromEntries(visObservers(mk([u]), T, L, META).map(o => [o.ring, o]));
    const a = at(5), b = at(15);
    assert.deepEqual([a.vision.km, a.fire.km, a.radar.km], [6, 12, 30]);
    assert.equal(b.vision.km, 3); assert.equal(b.radar.km, 50); assert.equal(b.fire, undefined, "火力声明成 0：不成单");
    assert.ok(a.vision.vantageM! > VANTAGE_M); assert.equal(b.vision.vantageM, VANTAGE_M);
  });
  it("谁看见谁按当刻的阵营判：倒戈之后原来的同派成了他派", () => {
    const eye = base({ id: "eye" });
    const air: Unit = { id: "air", 名称: "飞机", kind: "mfight", arm: "air", faction: "a", altM: 3000,
      track: [{ t: 0, lon: 100.02, lat: 30 }, { t: 10, lon: 100.02, lat: 30, faction: "b" }, { t: 20, lon: 100.02, lat: 30 }] };
    const w = mk([eye, air]), L = { vision: true, ranges: false, radar: false };
    assert.equal(sightReqs(w, 5, visObservers(w, 5, L, META)).length, 0, "同派不判");
    assert.ok(sightReqs(w, 15, visObservers(w, 15, L, META)).length > 0, "倒戈之后要判");
  });
});

/* 声明在当刻航点上的值，与从来就写在基线里的同一个值，读的人看到的必须一样：哪一处读了基线，两张图就在那里分家 */
describe("随航点变的属性：画图、图例、视域与点选读的都是当刻的值", () => {
  const T = 15, cam: Camera = { lon0: 100, lat0: 30, degPerPx: 0.0006, w: 800, h: 600, flat: true, lonShift: 0 };
  const L = { units: true, labels: true, ranges: true, vision: true, radar: true, spots: false, contour: false };
  /** 每一样改成别的值、改成没有 */
  const NEW = { org: ["第 2 军", ""], faction: ["b", ""], frontKm: [8, 0], depthKm: [1.5, 0], range: [20, 0], vision: [3, 0], radar: [50, 0] };
  /** 两支同上级的挨着，另有一架同阵营的飞机。正面 2 km 画不出防区，两支并成一个记号；5 km 画得出，圈成一组。
      over 进基线、at 进当刻的航点；both＝两支都改，不然只改头一支 */
  const scene = (front: number, both: boolean, over: Partial<Unit>, at: Partial<TrackPt> = {}): World => mk([
    ...[true, both].map((mine, k) => base({ id: "uv"[k], frontKm: front, ...(mine ? over : {}), track: base().track.map((q, i) => ({ ...q, lon: 100 + 0.02 * k, lat: 30 + 0.01 * k, ...(mine && i === 1 ? at : {}) })) })),
    { id: "j", 名称: "飞机", kind: "mftr", arm: "air", faction: "a", altM: 3000, track: [{ t: 0, lon: 100.05, lat: 30.05 }] }]);
  /** 画布上的每一笔：方法与参数、换过的样式 */
  const tape = (w: World, sel: string | null): string[] => {
    const log: string[] = [], own: Record<string, unknown> = { canvas: { width: 800, height: 600 }, measureText: (s: string) => ({ width: s.length * 10 }) };
    const ctx = new Proxy(own, { get: (o, k) => k in o ? o[k as string] : (...a: unknown[]) => { log.push(String(k) + JSON.stringify(a)); }, set: (_, k, v) => { log.push(`${String(k)}=${v}`); return true; } });
    const seen = [{ owner: "unit", id: "u", ring: "radar", idx: 0, tgt: "j", hit: { inRange: true, seen: true } }] as SightRes[];
    drawOverlay(ctx as unknown as CanvasRenderingContext2D, cam, META, w, T, 1, { layers: L, editing: true, unitSelId: sel, detect: new Map([["j", seen]]) });
    return log;
  };
  const span = (n: number, step: number): number[] => Array.from({ length: n }, (_, i) => i * step);
  const READERS: Record<string, (w: World) => unknown> = {
    "叠加层，没选中": w => tape(w, null),
    "叠加层，选中着": w => tape(w, "u"),
    图例: w => legendItems(w, T, L, META),
    视域成单: w => visObservers(w, T, L, META),
    谁看见谁: w => sightReqs(w, T, visObservers(w, T, L, META)),
    圈的手柄: w => span(270, 3).map(x => pickRangeHandle(cam, META, w, T, x, 300, "u", null, { fire: true, vision: true })?.ring ?? "").join(),
    点部队: w => span(40, 5).map(y => span(50, 5).map(x => { const h = pickUnit(cam, META, w, T, 275 + x, 200 + y); return h ? h.u.id + (h.stack ? h.stack.length : "") : ""; }).join()).join("\n")
  };
  for (const [名, read] of Object.entries(READERS)) it(名, () => {
    const told = new Set<string>();
    for (const [key, vs] of Object.entries(NEW)) for (const v of vs) for (const front of [2, 5]) for (const both of [false, true]) {
      const see = (over: Partial<Unit>, at?: Partial<TrackPt>): string => JSON.stringify(read(scene(front, both, over, at))), late = see({}, { [key]: v });
      assert.ok(late === see({ [key]: v }), `${key} 改成 ${JSON.stringify(v)}：读的不是当刻的值`);
      if (late !== see({})) told.add(key);
    }
    assert.ok(told.size >= (名.startsWith("叠加层") ? Object.keys(NEW).length : 1), `前提：这里只看得出 ${[...told].join("、") || "零样"} 变了`);
  });
});
