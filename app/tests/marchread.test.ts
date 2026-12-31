/* 行军读数的文案（ui/marchread）与图上选中部队的航迹标色（render/units）。算账本身在 marchledger.test */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { costNote, dayNote, hasFault, isForced, issueCount, legAlerts, legText, marchKmh, pointName, routeText, shiftText } from "../src/ui/marchread.ts";
import { FORCED_COLOR, drawUnits } from "../src/render/units.ts";
import { layoutUnits } from "../src/render/unitlayout.ts";
import { MARCH_STAMP, marchLegs, unitLegs, type Leg } from "../src/core/units.ts";
import { computeMarch, computeRoute } from "../src/core/route.ts";
import { fmtDur, type MarchIssue, marchOf, tierNeed } from "../src/core/march.ts";
import type { Camera } from "../src/core/projection.ts";
import type { Grid } from "../src/core/grid.ts";
import type { Meta, Unit, World } from "../src/core/types.ts";

/* 平面、每度 100 km、格边 0.01°＝1 km：图上一格恰一公里 */
const M: Meta = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 100, terrain: "plain" };
const gridOf = (cols: number, rows: number, at: (r: number, c: number) => string = () => "plain"): Grid =>
  ({ bb: { lonMin: 0, lonMax: cols / 100, latMin: 0, latMax: rows / 100 }, step: 0.01, cols, rows, cells: Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => at(r, c))) });
const PLAIN = gridOf(120, 20), road = (row: number): Set<string> => new Set(Array.from({ length: 120 }, (_, c) => `${row},${c}`));
/** 日行程 24 km，自 (1.5, 5.5) 起向东；hops＝[时刻（时）, 里程] */
const U = (hops: [number, number][], over: object = {}): Unit => ({ id: "u", 名称: "甲", kind: "army", speed: 24, track: hops.map(([h, x]) => ({ t: h / 24, lon: 0.015 + x / 100, lat: 0.055 })), ...over }) as unknown as Unit;

describe("检查器顶上那几句", () => {
  it("两个航点同一时刻不算超速，分开说；都没有就一句不说；只读的图不教怎么改", () => {
    const legs = (hops: [number, number][], stamp = false): Leg[] => (stamp ? marchLegs : unitLegs)({ ...M, ...(stamp && { marchVer: MARCH_STAMP }) }, PLAIN, undefined, U(hops));
    for (const stamp of [false, true]) {
      assert.deepEqual(legAlerts(legs([[0, 0], [0, 10], [24, 20], [26, 80]], stamp), false), ["1 段行程超出速度上限（图上标红）", "1 段行程的两个航点在同一时刻，中间没有时间走"]);
      assert.deepEqual(legAlerts(legs([[0, 0], [0, 10]], stamp), true), ["1 段行程的两个航点在同一时刻，中间没有时间走：把其中一个的时刻改开"]);
      assert.deepEqual(legAlerts(legs([[0, 0], [24, 10]], stamp), true), []);
    }
  });
});

describe("动向里一段行程的那句话", () => {
  const say = (km: number, h: number, g = PLAIN, roads?: Set<string>, over: object = {}): string => legText(marchLegs(M, g, roads, U([[0, 0], [h, km]], over))[0], (over as { kind?: string }).kind === "navy" ? "water" : "land", 24);
  it("赶得到：里程、给了多久、要多久；强行军与超速写成一句，超速带 ⚠", () => {
    assert.equal(say(24, 24), "24 km/1日·需8时");
    assert.equal(say(24.1, 24), "强行军：24 km，每天要走 8.03时才到，平日走满 8时就歇");
    assert.equal(say(30, 12), "强行军：30 km，当天要走 10时才到，平日走满 8时就歇");
    assert.equal(say(24, 4), "⚠ 超速：24 km，不歇也要 8时，只有 4时");
  });
  it("直线恰好压着官道：折合比里程小，说出原因；沿路、绕行与折合更大的不说", () => {
    assert.equal(say(24, 24, PLAIN, road(5)), "24 km（折合 12 km）/1日·需4时 · 直线压着官道");
    assert.equal(say(24, 3.5, PLAIN, road(5)), "⚠ 超速：24 km（折合 12 km），不歇也要 4时，只有 3.5时 · 直线压着官道");
    assert.match(say(24, 24, PLAIN, road(7)), /^沿路 2\d km（折合 1\d km）\/1日·需[\d.]+时$/);
    assert.equal(say(10, 24, gridOf(120, 20, () => "hill")), "10 km（折合 16 km）/1日·需5.3时");
  });
  it("走不通按直线记；两个航点同一时刻只说这一句", () => {
    assert.equal(say(24, 24, PLAIN, undefined, { kind: "fleet" }), "24 km/1日·需8时 · 走不通，按直线记");
    assert.equal(say(5, 0), "⚠ 两个航点在同一时刻，中间没有时间走");
  });
  it("旧口径的账逐字照旧", () => {
    const old = (km: number, days: number, need: number, ok: boolean, route = true): string => legText({ i: 1, a: { t: 0, lon: 0, lat: 0 }, b: { t: days, lon: 0, lat: 0 }, km, days, need, ok, route }, "land", 24);
    assert.equal(old(23.6, 1, 23.6 / 72, true), "24km/1日·需7.9时");
    assert.equal(old(30.2, 0.5, 30.2 / 24, false), "30km/12时·需1.3日 ⚠");
    assert.equal(old(0.4, 1, 0.4 / 72, true, false), "0km（直线）/1日·需0.1时");
    assert.equal(old(5, 0, 5 / 72, false), "5km/0时·需1.7时 ⚠");
  });
  it("强行军只认新口径的那一档", () => {
    const pace = (h: number): [boolean, boolean] => { const u = U([[0, 0], [h, 30]]); return [isForced(marchLegs(M, PLAIN, undefined, u)[0]), isForced(unitLegs(M, PLAIN, undefined, u)[0])]; };
    assert.deepEqual([48, 12, 5].map(pace), [[false, false], [true, false], [false, false]]);
  });
});

describe("核对结果与换口径的计数", () => {
  const q = (...kinds: string[]): MarchIssue => ({ uid: "u", i: 1, t0: 0, t1: 1, faults: kinds.map(kind => ({ kind, text: "" })) }) as MarchIssue;
  it("强行军不算有问题，另报；一段里还压着水的两边都算", () => {
    assert.equal(issueCount([q("slow"), q("cross")]), "2 段行程有问题");
    assert.equal(issueCount([q("forced"), q("forced")]), "2 段要强行军");
    assert.equal(issueCount([q("slow"), q("forced"), q("forced", "cross")]), "2 段行程有问题，2 段要强行军");
    assert.deepEqual([q("forced"), q("forced", "cross"), q("same")].map(hasFault), [false, true, true]);
  });
  it("换口径会怎样：没有的不写，一段都没有另说", () => {
    assert.equal(shiftText({ toOk: 86, toForced: 0, toOver: 0 }), "会有 86 段不再超速");
    assert.equal(shiftText({ toOk: 5, toForced: 2, toOver: 1 }), "会有 5 段不再超速、2 段变成强行军、1 段新判超速");
    assert.equal(shiftText({ toOk: 0, toForced: 0, toOver: 0 }), "没有一段会变色");
  });
});

describe("速度旁边折成的时速", () => {
  it("一天按三分之一日行军：24 时制写 8 小时，别的历法不写死", () => {
    assert.deepEqual([marchKmh(24, 24), dayNote(24)], ["≈ 3 km/时", "一天按行军 8 小时计"]);
    assert.deepEqual([marchKmh(25, 24), marchKmh(24, 10), dayNote(10)], ["≈ 3.1 km/时", "≈ 7.2 km/时", "一天按行军三分之一日计"]);
  });
});

describe("量距面板的行军", () => {
  const A = { lon: 0.015, lat: 0.055 }, B = { lon: 0.255, lat: 0.055 }, w = { nodes: [] };
  const fresh = (arm: "land" | "water" | "air", g = PLAIN, roads?: Set<string>, b = B) => computeMarch(M, g, roads, w, 0, A, b, arm);
  const old = (arm: "land" | "water" | "air", roads?: Set<string>, b = B) => computeRoute(M, PLAIN, roads, w, 0, A, b, arm);
  it("新口径：里程写明走的哪条路，另有折合里程；耗时与动向同一个数", () => {
    const line = fresh("land", PLAIN, road(5)), via = fresh("land", PLAIN, road(7));
    assert.equal(routeText(line), "24 km · 直线"); assert.equal(marchOf(line)!.eff.toFixed(2), "12.00");
    assert.match(routeText(via), /^2\d km · 沿路 迂回 ×1\.\d\d$/);
    assert.equal(routeText(fresh("air")), "24 km · 直飞");
    const L = marchLegs(M, PLAIN, road(7), U([[0, 0], [24, 24]]))[0];
    assert.equal(tierNeed(via, 24), L.need);
    assert.deepEqual([20, 24].map(v => fmtDur(tierNeed(fresh("land"), v), 24)), ["1.1日", "8时"]);
  });
  it("旧口径：里程与倍数照旧，耗时同旧的行程账，不再进到整日", () => {
    const r = old("land"), L = unitLegs(M, PLAIN, undefined, U([[0, 0], [24, 24]]))[0];
    assert.equal(marchOf(r), null);
    assert.equal(routeText(r), "24 km · 迂回 ×1.00");
    assert.equal(tierNeed(r, 24), L.need);
    assert.deepEqual([20, 30, 45].map(v => fmtDur(tierNeed(r, v), 24)), ["1.2日", "6.4时", "4.3时"]);
    assert.equal(tierNeed(old("air"), 20), 1.2);
  });
  it("短的写到米，长的不带小数；两点重合不报倍数", () => {
    assert.equal(routeText(old("land", undefined, { lon: 0.0193, lat: 0.055 })), "430 m · 迂回 ×1.00");
    assert.equal(routeText(old("land", undefined, { lon: 0.069, lat: 0.055 })), "5.4 km · 迂回 ×1.00");
    assert.deepEqual([routeText(old("land", undefined, A)), routeText(fresh("land", PLAIN, undefined, A))], ["0 m", "0 m · 直线"]);
  });
  it("耗时拿什么算的：官道只在有路的图上提，水行与飞行不出", () => {
    assert.deepEqual([costNote(fresh("land"), true), costNote(fresh("land"), false)], ["耗时按折合里程算：难走的地多记，官道减半", "耗时按折合里程算：难走的地多记"]);
    assert.deepEqual([costNote(old("land"), true), costNote(old("land"), false)], ["耗时只按里程算，地形与官道只影响选路", "耗时只按里程算，地形只影响选路"]);
    assert.deepEqual([costNote(fresh("air"), true), costNote(old("air"), true), costNote(fresh("water", gridOf(120, 20, () => "water")), true)], ["", "", ""]);
  });
});

describe("图上选中部队的航迹", () => {
  /** 画一遍，记下每次描线的颜色与写出的字 */
  const draw = (legs: Leg[] | undefined, u: Unit): { lines: string[]; texts: string[] } => {
    const cam: Camera = { lon0: 0.3, lat0: 0.05, degPerPx: 0.001, w: 800, h: 600, flat: true, lonShift: 0 }, w = { meta: M, factions: [], nodes: [], edges: [], decor: [], units: [u] } as unknown as World;
    const lines: string[] = [], texts: string[] = [];
    const g = new Proxy({ strokeStyle: "" } as Record<string, unknown>, { set: (o, k, v) => { o[k as string] = v; return true; },
      get: (o, k) => k === "stroke" ? () => { lines.push(String(o.strokeStyle)); } : k === "fillText" ? (s: string) => { texts.push(s); } : k in o ? o[k as string] : k === "measureText" ? () => ({ width: 10 }) : () => {} });
    drawUnits(g as unknown as CanvasRenderingContext2D, cam, M, w, 0, layoutUnits(cam, M, w, 0, new Set(["u"])), { sel: new Set(["u"]), legs: legs && new Map([["u", legs]]) });
    return { lines, texts };
  };
  /* 依次：从容、强行军、超速 */
  const u = U([[0, 0], [24, 10], [36, 40], [40, 70]]), RED = "#c0392b";
  const n = (xs: string[], c: string): number => xs.filter(x => x === c).length;
  it("新口径：强行军标黄不加 ⚠，超速标红加 ⚠，从容的不标", () => {
    const legs = marchLegs({ ...M, marchVer: MARCH_STAMP }, PLAIN, undefined, u);
    assert.deepEqual(legs.map(L => L.pace), ["ok", "forced", "over"]);
    const d = draw(legs, u);
    assert.deepEqual([n(d.lines, FORCED_COLOR), n(d.lines, RED), n(d.texts, "⚠")], [1, 1, 1]);
  });
  it("旧口径的账：只有超速标红，没有黄", () => {
    const d = draw(unitLegs(M, PLAIN, undefined, u), u);
    assert.deepEqual([n(d.lines, FORCED_COLOR), n(d.lines, RED)], [0, 2]);
    assert.deepEqual([n(draw(undefined, u).lines, RED), n(draw(undefined, u).lines, FORCED_COLOR)], [0, 0]);
  });
});

describe("量测点的名字", () => {
  const at = (meta: Meta, lon: number, node?: { 名称: string }): string => pointName(meta, { lon, lat: 12.5, node } as unknown as Parameters<typeof pointName>[1]);
  it("地点写名字；空地写经纬度，整球图上越过 180° 的折回来，图内的一位不改", () => {
    const S: Meta = { worldModel: "sphere" };
    assert.equal(at(S, 100, { 名称: "某城" }), "某城");
    assert.equal(at(S, -197.4345), "162.5655°,12.5°");
    assert.equal(at(S, -189), "171°,12.5°");
    assert.equal(at(S, 121.4737), "121.4737°,12.5°");
  });
  it("平面图不折；经度压过的战术图写真实经度", () => {
    assert.equal(at({ worldModel: "flat" }, 250.5), "250.5°,12.5°");
    assert.equal(at({ mapKind: "tactical", worldModel: "flat", lonRef: { lon: 100, k: 0.5 } }, 101), "102°,12.5°");
  });
});
