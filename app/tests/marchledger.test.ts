/* 新口径的行程账：折合里程（core/route）、陆行三档与强行军（core/units）、核对行军的条目与切换前的计数（core/march）、版本章。
   旧口径由 parity / worker / march 三份测试钉着，这里只在要对照时用它。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { astar, cellCost, computeMarch, effortRoute, lonlatToCell, pathEffort, type EffortRoute, type LL } from "../src/core/route.ts";
import { MARCH_STAMP, forcedDayH, marchDayH, marchLegs, marchNeed, marchStamped, unitLegs, type MarchLeg } from "../src/core/units.ts";
import { RIVER_FREE, fmtMarchKm, marchIssues, marchShift, paceText } from "../src/core/march.ts";
import { distKm } from "../src/core/geo.ts";
import { terrainProps } from "../src/core/constants.ts";
import { blankWorld, normalizeWorld, sampleWorld } from "../src/core/world.ts";
import { blankTacticalWorld, createTacticalWorld } from "../src/core/tactical.ts";
import { demBlankWorld } from "../src/core/demimport.ts";
import { validateWorld } from "../src/core/validate.ts";
import { terrKey } from "../src/app/history.ts";
import { roadCellSet, type Grid } from "../src/core/grid.ts";
import type { Arm, Meta, TrackPt, Unit, World } from "../src/core/types.ts";

/* 平面、每度 100 km、格边 0.01°＝1 km：图上一格恰一公里 */
const M: Meta = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 100 };
const gridOf = (cols: number, rows: number, at: (r: number, c: number) => string = () => "plain"): Grid =>
  ({ bb: { lonMin: 0, lonMax: cols / 100, latMin: 0, latMax: rows / 100 }, step: 0.01, cols, rows, cells: Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => at(r, c))) });
/** 图上公里坐标 → 经纬 */
const at = (x: number, y: number): LL => [x / 100, y / 100];
const near = (a: number, b: number, msg?: string, tol = 1e-9): void => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ""} 期望 ${b}，实得 ${a}`);
/** 可复现的随机数 */
const rng = (s: number) => (): number => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const KINDS = ["plain", "plain", "coast", "hill", "forest", "desert", "marsh", "mountain", "alpine", "water", "hill/forest"];
/** 一张随机地形、一片随机官道与两个随机点（含图幅边上的） */
const randomCase = (seed: number, n = 14) => {
  const rnd = rng(seed), g = gridOf(n, n, () => KINDS[Math.floor(rnd() * KINDS.length)]), roads = new Set<string>();
  for (let i = 0; i < 2 * n; i++) roads.add(Math.floor(rnd() * n) + "," + Math.floor(rnd() * n));
  const p = (): LL => at(Math.round(rnd() * n * 7) / 7, rnd() * n);
  return { rnd, g, roads, a: p(), b: p() };
};
const land = (g: Grid, roads: Set<string> | undefined, a: LL, b: LL): EffortRoute => effortRoute(M, g, roads, a, b, "land");

describe("折合里程：选路与耗时是同一个量", () => {
  it("寻路折线的折合里程就是寻路代价的最小值（逐格松弛到不动点比对）", () => {
    for (let s = 1; s <= 25; s++) {
      const { g, roads, a, b } = randomCase(s), n = g.cols, best = new Float64Array(n * n).fill(Infinity);
      const [sr, sc] = lonlatToCell(g, a[0], a[1]), [gr, gc] = lonlatToCell(g, b[0], b[1]);
      best[sr * n + sc] = 0;
      for (let moved = true; moved;) {
        moved = false;
        for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
          const r2 = r + dr, c2 = c + dc;
          if ((!dr && !dc) || r2 < 0 || c2 < 0 || r2 >= n || c2 >= n) continue;
          const v = best[r * n + c] + Math.hypot(dr, dc) * (cellCost(g, roads, r, c, "land") + cellCost(g, roads, r2, c2, "land")) / 2;
          if (v < best[r2 * n + c2] - 1e-12) { best[r2 * n + c2] = v; moved = true; }
        }
      }
      near(pathEffort(M, g, roads, astar(M, g, roads, a, b, "land")!.path, "land"), best[gr * n + gc], `种子 ${s}`);
    }
  });
  it("多修官道，折合里程只会不变或变小", () => {
    let fell = 0;
    for (let s = 1; s <= 60; s++) {
      const { rnd, g, roads, a, b } = randomCase(s), before = land(g, roads, a, b).eff;
      for (let i = 0; i < 20; i++) roads.add(Math.floor(rnd() * g.rows) + "," + Math.floor(rnd() * g.cols));
      const after = land(g, roads, a, b).eff;
      assert.ok(after <= before + 1e-9, `种子 ${s}：${before} → ${after}`);
      if (after < before - 1e-9) fell++;
    }
    assert.ok(fell > 20, `六十张图里只有 ${fell} 张变小，夹具没起作用`);
  });
  it("哪一格变难走，同一条折线与取中的那条路线都不会更快", () => {
    for (let s = 1; s <= 60; s++) {
      const { rnd, g, roads, a, b } = randomCase(s), one = land(g, roads, a, b), path = astar(M, g, roads, a, b, "land")!.path, was = pathEffort(M, g, roads, path, "land");
      const r = Math.floor(rnd() * g.rows), c = Math.floor(rnd() * g.cols);
      if (terrainProps(g.cells[r][c]).land > 5) continue;
      g.cells[r][c] = "water";
      assert.ok(pathEffort(M, g, roads, path, "land") >= was - 1e-9, `种子 ${s}：折线`);
      assert.ok(land(g, roads, a, b).eff >= one.eff - 1e-9, `种子 ${s}：取中的路线`);
    }
  });
  it("同一格里不同的两点：里程不是零，按那一格的代价折", () => {
    const g = gridOf(5, 5, () => "forest"), r = land(g, undefined, at(2.1, 2.1), at(2.4, 2.5));
    near(r.dist, 0.5); near(r.eff, 0.9);
    assert.strictEqual(r.via, "line");
  });
  it("里程与折合里程恒有限、非负：球面与平面、各种星球半径、图幅外的航点", () => {
    for (const m of [M, { mapKind: "tactical", worldModel: "sphere" }, { mapKind: "tactical", worldModel: "sphere", planetRadiusKm: 0.5 }, { mapKind: "tactical", worldModel: "flat", kmPerDeg: 1e6 }] as Meta[])
      for (const arm of ["land", "water", "air"] as Arm[]) for (let s = 1; s <= 30; s++) {
        const { rnd, g, roads, a } = randomCase(s), b = at(rnd() * 60 - 20, rnd() * 60 - 20);
        const r = effortRoute(m, g, roads, a, b, arm);
        for (const v of [r.dist, r.eff]) assert.ok(isFinite(v) && v >= 0, `${JSON.stringify(m)} ${arm} 种子 ${s}：${v}`);
      }
  });
});

describe("图上那条直线：逐格按落在格里的长度折", () => {
  const band = gridOf(20, 20, (_r, c) => c >= 8 && c < 10 ? "forest" : "plain");   // 南北向一道两公里宽的林子
  it("横穿与斜穿：只有落在林子里的那一截乘林子的代价", () => {
    const flat = land(band, undefined, at(3.3, 5.5), at(13.3, 5.5));
    near(flat.dist, 10); near(flat.eff, 8 + 2 * 1.8); assert.strictEqual(flat.via, "line");
    const len = Math.hypot(10, 7), slant = land(band, undefined, at(3.3, 5.5), at(13.3, 12.5));
    near(slant.dist, len); near(slant.eff, len * (0.8 + 0.2 * 1.8));
    near(land(band, undefined, at(13.3, 12.5), at(3.3, 5.5)).eff, slant.eff, "掉个头一样");
  });
  it("只压到半格也算半格", () => near(land(band, undefined, at(3.5, 5.5), at(8.5, 5.5)).eff, 4.5 + 0.5 * 1.8));
  it("平地上账面里程就是图上量得到的那一段，航点恰在格心、格线上、图廓边上也一样", () => {
    const g = gridOf(20, 20);
    for (const [a, b] of [[at(2.5, 2.5), at(17.5, 9.5)], [at(2.5, 2.5), at(17.5, 2.5)], [at(3, 4), at(3, 16)], [at(20, 1), at(20, 19)], [at(0, 0), at(20, 20)], [at(0, 20), at(7, 20)]]) {
      const r = land(g, undefined, a, b), km = distKm(M, a[0], a[1], b[0], b[1]);
      assert.deepStrictEqual([r.via, r.dist], ["line", km], JSON.stringify([a, b]));
      near(r.eff, km, JSON.stringify([a, b]));
    }
  });
  it("平地上寻路折线恰与直线重合（格心到格心，正东、正北、正斜）：算平手，不记成绕行", () => {
    const g = gridOf(40, 40);
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1]]) for (let i = 0; i < 6; i++) for (let n = 1; n < 34; n++)
      assert.strictEqual(land(g, undefined, at(i + 0.5, i + 0.5), at(i + 0.5 + dx * n, i + 0.5 + dy * n)).via, "line", `${dx},${dy} 自 ${i} 走 ${n} 格`);
  });
  it("船的直线恰从陆地的格角擦过：不算挡路", () => {
    for (let k = 4; k <= 16; k++) {
      const g = gridOf(20, 20, (r, c) => r === k - 1 && c === k || r === k && c === k - 1 ? "plain" : "water");   // 格角 (k, k) 两侧各一格陆
      for (let p = 1; p <= 3; p++) for (let q = 1; q <= 3; q++) {
        const a = at(k - p * 0.9, k - q * 0.9), b = at(k + p, k + q), r = effortRoute(M, g, undefined, a, b, "water");
        assert.strictEqual(r.via, "line", `格角 ${k}、斜率 ${q}/${p}`); near(r.eff, 1.9 * Math.hypot(p, q));
      }
    }
  });
  it("伸出图幅的那一截按出图幅处的格折", () => near(land(band, undefined, at(-5, 5.5), at(5, 5.5)).eff, 10));
});

describe("两条候选取小的", () => {
  it("有官道借路、省在减半上＝沿路；要绕开水面＝绕行；窄水直接涉过去＝直线", () => {
    const roads = new Set<string>(); for (let c = 0; c < 30; c++) roads.add("6," + c);
    const g = gridOf(30, 30), r = land(g, roads, at(2.5, 5.5), at(27.5, 5.5));
    assert.strictEqual(r.via, "road");
    assert.ok(r.dist > 25 && r.eff < 15, `里程 ${r.dist}、折合 ${r.eff}`);
    const lake = gridOf(30, 30, (row, c) => c >= 12 && c < 18 && row > 3 ? "water" : "plain"), d = land(lake, undefined, at(8.5, 8.5), at(21.5, 8.5));
    assert.strictEqual(d.via, "detour");
    assert.ok(d.dist > 13 * 1.09 && d.eff < 7 + 6 * 9, `里程 ${d.dist}、折合 ${d.eff}`);
    const ford = gridOf(30, 30, (_r, c) => c === 15 ? "water" : "plain"), w = land(ford, undefined, at(8.5, 8.5), at(21.5, 8.5));
    assert.strictEqual(w.via, "line"); near(w.eff, 12 + 9);
  });
  it("绕湖的路上碰巧压过一格官道：仍是绕行", () => {
    const lake = gridOf(30, 30, (row, c) => c >= 12 && c < 18 && row > 3 ? "water" : "plain");
    assert.strictEqual(land(lake, new Set(["3,15"]), at(8.5, 8.5), at(21.5, 8.5)).via, "detour");
  });
  it("取直线也好、取寻路折线也好，两头都是航点本身", () => {
    const wide = gridOf(30, 20, (r, c) => c >= 10 && c < 14 && r > 9 ? "water" : "plain"), a = at(3.2, 11.7), b = at(20.9, 12.1);
    for (const [g, via] of [[wide, "detour"], [gridOf(30, 20), "line"]] as const) {
      const r = land(g, undefined, a, b);
      assert.deepStrictEqual([r.via, r.path[0], r.path[r.path.length - 1]], [via, a, b]);
    }
  });
  it("船到不了＝走不通，按直线里程记；停在陆上不动不算走不通；飞行不看地形", () => {
    const g = gridOf(20, 20, (_r, c) => c < 5 ? "water" : "mountain");
    const none = effortRoute(M, g, undefined, at(1, 5), at(11, 5), "water");
    assert.deepStrictEqual([none.via, none.dist, none.eff], ["none", none.dist, none.dist]); near(none.dist, 10);
    assert.strictEqual(effortRoute(M, g, undefined, at(11, 5), at(11, 5), "water").via, "line");
    assert.deepStrictEqual(effortRoute(M, g, undefined, at(1, 5), at(11, 5), "air"), { ...none, via: "line" });
  });
});

const PLAIN = gridOf(120, 20);
/** 平原上向东走 km 公里、给 h 小时（hpd 时制）的一段 */
const leg = (km: number, h: number, extra: object = {}, m: Meta = M, hpd = 24): MarchLeg =>
  marchLegs(m, PLAIN, undefined, { id: "u", kind: "army", speed: 24, track: [{ t: 0, lon: 0.015, lat: 0.055 }, { t: h / hpd, lon: 0.015 + km / 100, lat: 0.055 }], ...extra } as unknown as Unit)[0];

/** 一段有速度的行程要用的两个数 */
const nd = (L: { need: number | null }): number => L.need!;
const fd = (L: MarchLeg, hpd: number): number => forcedDayH({ rush: L.rush!, days: L.days }, hpd);

describe("陆行三档：走满 8 小时就歇赶得到 · 当天多走几小时 · 不歇也到不了", () => {
  it("日行程 24 km：24.0 km 与 24.1 km 给同样的 11.5 小时，从正常到强行军、要走的钟点只多两分钟；旧口径在这里从 8 小时跳到 24 小时", () => {
    const a = leg(24, 11.5), b = leg(24.1, 11.5);
    assert.deepStrictEqual([a.pace, b.pace], ["ok", "forced"]);
    near(nd(a) * 24, 8); near(fd(b, 24), 24.1 / 3); near(b.rush! * 24, 24.1 / 3);
    const old = (L: MarchLeg): number => unitLegs(M, PLAIN, undefined, { id: "u", kind: "army", speed: 24, track: [L.a, L.b] } as unknown as Unit)[0].need! * 24;
    near(old(a), 8, "旧"); assert.ok(old(b) > 24, "旧");
  });
  it("边界：恰 8 小时正常；不歇恰好到是强行军；再少就超速。强行军不算超速，旧读端的 ok 照旧可用", () => {
    assert.deepStrictEqual([[24, 8], [24, 7.9], [30, 10], [30, 9.9], [72, 24], [72.5, 24]].map(([km, h]) => { const L = leg(km, h); return [L.pace, L.ok]; }),
      [["ok", true], ["over", false], ["forced", true], ["over", false], ["forced", true], ["over", false]]);
  });
  it("几天的行程：最后一天走多少算多少，强行军报每天要走几小时", () => {
    near(marchNeed(60, 24, "land"), 2 + 4 / 24, "两个整天加四小时");
    near(marchNeed(0.1 + 0.2, 0.1, "land"), 2 + 8 / 24, "恰三个日行程，浮点零头不多算一夜");
    assert.strictEqual(leg(60, 52).pace, "ok");
    const L = leg(60, 48);   // 二十小时的路给两天
    assert.strictEqual(L.pace, "forced"); near(fd(L, 24), 10);
    const M2 = leg(45, 30);  // 十五小时的路给一天零六小时：第二天只剩六小时，头一天要走九小时
    assert.strictEqual(M2.pace, "forced"); near(fd(M2, 24), 9);
  });
  it("不到一天的行程，不歇恰好到：要走的钟点就是给的那几个小时，差着浮点零头也不报成整天", () => {
    for (const days of [0.25, 0.1 + 0.2, 0.7]) assert.ok(Math.abs(forcedDayH({ days, rush: days + 5e-10 }, 24) - days * 24) < 1e-6, `${days} 日`);
  });
  it("三档与「每天走几小时」是同一回事：正常＝不超过 8，强行军＝8 到整天，超速＝整天也不够", () => {
    const rnd = rng(7), seen = { ok: 0, forced: 0, over: 0 };
    for (let i = 0; i < 400; i++) {
      const L = leg(1 + rnd() * 110, 1 + rnd() * 60), h = L.eff / 3, n = Math.floor(L.days), rest = (L.days - n) * 24;
      const walk = (day: number): number => n * day + Math.min(day, rest);   // 每天走 day 小时，这么多时间里总共走几小时
      seen[L.pace]++;
      assert.strictEqual(L.pace, walk(8) >= h ? "ok" : walk(24) >= h ? "forced" : "over", JSON.stringify(L));
      if (L.pace === "forced") near(walk(fd(L, 24)), h, "走完正好");
    }
    assert.ok(Math.min(seen.ok, seen.forced, seen.over) > 40, JSON.stringify(seen));
  });
  it("要多久随折合里程只增不减，走得多不会更早到", () => {
    for (let km = 0.5, last = 0; km < 100; km += 0.5) { const d = marchNeed(km, 24, "land"); assert.ok(d > last, `${km}`); last = d; }
  });
  for (const hpd of [10, 7, 6]) it(`一日分成 ${hpd} 时的历法：一天行军仍是三分之一日，三档都在，判定与 24 时制逐段相同`, () => {
    const m: Meta = { ...M, calendar: { hoursPerDay: hpd } }, third = hpd / 3;
    near(marchDayH(hpd), third);
    const judge = (km: number, days: number): MarchLeg => {
      const L = leg(km, days * hpd, {}, m, hpd);
      assert.strictEqual(L.pace, leg(km, days * 24).pace, `${km} km 给 ${days} 日`);
      return L;
    };
    /* 日行程 24 km：恰三分之一日走得完一天的路；多给一点时间、多走一点路＝强行军；不歇恰好到仍是强行军，再远就超速 */
    assert.deepStrictEqual([[24, 1 / 3], [24, 0.33], [24, 0.4], [24.1, 0.4], [36, 0.5], [36.2, 0.5], [72, 1], [72.5, 1]].map(([km, d]) => judge(km, d).pace),
      ["ok", "over", "ok", "forced", "forced", "over", "forced", "over"]);
    near(fd(judge(30, 0.5), hpd), 1.25 * third, "路多四分之一，钟点也多四分之一");
    near(fd(judge(72, 1), hpd), hpd, "不歇恰好到＝整天都在走");
  });
  it("强行军的文案按本历法的时写，三分之一日除不尽时写一位小数", () => {
    const text = (hpd: number): string => paceText(leg(30, 0.5 * hpd, {}, { ...M, calendar: { hoursPerDay: hpd } }, hpd), "land", hpd);
    assert.deepStrictEqual([24, 10, 6].map(text), ["强行军：30 km，当天要走 10时才到，平日走满 8时就歇", "强行军：30 km，当天要走 4.2时才到，平日走满 3.3时就歇", "强行军：30 km，当天要走 2.5时才到，平日走满 2时就歇"]);
  });
  it("速度取出发航点当时生效的值，折合里程进耗时", () => {
    const g = gridOf(60, 20, (_r, c) => c >= 20 ? "hill" : "plain"), tr: TrackPt[] = [{ t: 0, lon: 0, lat: 0.05 }, { t: 1, lon: 0.2, lat: 0.05, speed: 48 }, { t: 2, lon: 0.4, lat: 0.05 }];
    const [p, q] = marchLegs(M, g, undefined, { id: "u", kind: "army", speed: 24, track: tr } as unknown as Unit);
    near(nd(p) * 24, 20 / 3); near(q.eff, 32); near(nd(q) * 24, 32 / 6);
    assert.deepStrictEqual([q.i, q.a, q.b], [2, tr[1], tr[2]]);
  });
  it("同一时刻的两个航点恒赶不到；原地不动给了时间就对得上", () => {
    assert.deepStrictEqual([leg(5, 0).pace, leg(0, 0).pace, leg(0, 3).pace], ["over", "over", "ok"]);
  });
});

describe("水行与飞行照现行的判法", () => {
  it("航段逐项与旧账相同，没有强行军一档", () => {
    const sea = gridOf(120, 20, () => "water"), rnd = rng(3), seen = new Set<string>();
    for (const [kind, g] of [["fleet", sea], ["airforce", PLAIN]] as const) for (let i = 0; i < 80; i++) {
      const x = 1 + Math.floor(rnd() * 100), u = { id: "u", kind, speed: 40, track: [{ t: 0, lon: 0.015, lat: 0.055 }, { t: rnd() * 3, lon: 0.015 + x / 100, lat: 0.055 }] } as unknown as Unit;
      const [L] = marchLegs(M, g, undefined, u), [O] = unitLegs(M, g, undefined, u);
      near(L.km, O.km); near(nd(L), nd(O)); assert.deepStrictEqual([L.ok, L.route], [O.ok, true]);
      seen.add(L.pace);
    }
    assert.deepStrictEqual([...seen].sort(), ["ok", "over"]);
  });
});

describe("核对行军：新口径的条目与文案", () => {
  const issues = (g: Grid, u: object, roads?: Set<string>): string[] => {
    const unit = { id: "u", kind: "army", speed: 24, ...u } as unknown as Unit;
    return marchIssues(M, g, unit, marchLegs(M, g, roads, unit), 24).flatMap(q => q.faults.map(f => `${f.kind}：${f.text}`));
  };
  const go = (km: number, h: number): TrackPt[] => [{ t: 0, lon: 0.01, lat: 0.055 }, { t: h / 24, lon: 0.01 + km / 100, lat: 0.055 }];
  it("对得上不报；强行军写当天要走几时；超速写不歇也要多久", () => {
    assert.deepStrictEqual(issues(PLAIN, { track: go(24, 11.5) }), []);
    assert.deepStrictEqual(issues(PLAIN, { track: go(30, 11.5) }), ["forced：强行军：30 km，当天要走 10时才到，平日走满 8时就歇"]);
    assert.deepStrictEqual(issues(PLAIN, { track: go(24.1, 11.5) }), ["forced：强行军：24 km，当天要走 8.03时才到，平日走满 8时就歇"], "一位小数看不出差别时多写一位");
    assert.deepStrictEqual(issues(PLAIN, { track: go(60, 48) }), ["forced：强行军：60 km，每天要走 10时才到，平日走满 8时就歇"]);
    assert.deepStrictEqual(issues(PLAIN, { track: go(24, 4) }), ["slow：超速：24 km，不歇也要 8时，只有 4时"]);
    assert.deepStrictEqual(issues(PLAIN, { kind: "airforce", track: go(24, 4) }), ["slow：超速：24 km，要 8时，只有 4时"], "飞行没有「不歇」一说");
    assert.deepStrictEqual(issues(PLAIN, { track: go(5, 0) }), ["same：两个航点在同一时刻，中间没有时间走"]);
  });
  it("折合里程与里程不同时写在括号里，沿路与绕行写明", () => {
    const hill = gridOf(120, 20, () => "hill"), roads = new Set<string>(); for (let c = 0; c < 120; c++) roads.add("6," + c);
    assert.deepStrictEqual(issues(hill, { track: go(20, 9) }), ["slow：超速：20 km（折合 32 km），不歇也要 10.7时，只有 9时"]);
    const L = marchLegs(M, hill, roads, { id: "u", kind: "army", speed: 24, track: go(20, 9) } as unknown as Unit)[0];
    assert.match(fmtMarchKm(L), /^沿路 2\d km（折合 1\d km）$/);
    assert.strictEqual(paceText(L, "land", 24), "");
  });
  it("直线压着水面：绕开的写绕行里程，涉水省时间的写按涉水算；船走不通照旧报", () => {
    const lake = gridOf(120, 20, (r, c) => c >= 12 && c < 18 && r > 3 ? "water" : "plain"), ford = gridOf(120, 20, (_r, c) => c === 9 || c === 10 ? "water" : "plain");
    const [a] = issues(lake, { track: go(24, 48) });
    assert.match(a, /^cross：直线有 6\.0 km 在水面上，图上看着是直穿，账是按绕行 2\d km 算的$/);
    assert.deepStrictEqual(issues(ford, { track: go(24, 48) }), ["cross：直线有 2.0 km 在水面上，账就按涉水直穿算，水面 1 km 折合 9 km"]);
    assert.deepStrictEqual(issues(ford, { kind: "fleet", track: go(24, 48) }), ["noroute：水行走不通，按直线 24 km 记账", "cross：直线有 22 km 在水行走不了的格上；沿河走的船也会这样报，河不在地形格里"]);
  });
  it("「都对得上」要带的那句前提说清河不算障碍", () => assert.match(RIVER_FREE, /河不算障碍/));
});

describe("绕弯的路拉直（章 3 起）", () => {
  const M3: Meta = { ...M, marchVer: MARCH_STAMP }, M2: Meta = { ...M, marchVer: 2 };
  const len = (p: LL[]): number => p.slice(1).reduce((s, q, i) => s + distKm(M, p[i][0], p[i][1], q[0], q[1]), 0);
  it("真长算得出来的三种路，里程与它差不到 1%；章 2 的图照旧偏长", () => {
    const lake = gridOf(200, 200, (r, c) => (Math.hypot(c + 0.5 - 100, r + 0.5 - 100) < 40 ? "water" : "plain"));
    const [a, b] = [at(20.4, 92), at(182, 114)], tan = (p: LL): [number, number, number] => { const x = p[0] * 100 - 100, y = p[1] * 100 - 100, d = Math.hypot(x, y); return [Math.sqrt(d * d - 1600), Math.acos(40 / d), Math.atan2(y, x)]; };
    const [A, B] = [tan(a), tan(b)], turn = Math.abs(A[2] - B[2]), round = A[0] + B[0] + 40 * (Math.min(turn, 2 * Math.PI - turn) - A[1] - B[1]);
    const wall = gridOf(200, 200, (r, c) => (r >= 80 && r < 120 && c !== 144 ? "alpine" : "plain")), gap: LL[] = [at(22, 26), at(144, 80), at(144, 120), at(64, 178)];
    const bend: LL[] = [at(10, 12), at(60, 42), at(82, 104), at(146, 118), at(184, 186)], open = gridOf(200, 200);
    const cases: [string, Grid, Set<string> | undefined, LL, LL, number][] = [["绕湖", lake, undefined, a, b, round], ["过山口", wall, undefined, gap[0], gap[3], len(gap)],
      ["沿折来折去的官道", open, roadCellSet([], [{ type: "road", pts: bend }], 0, open), bend[0], bend[4], len(bend)]];
    for (const [name, g, roads, p, q, truth] of cases) {
      const now = effortRoute(M3, g, roads, p, q, "land"), was = effortRoute(M2, g, roads, p, q, "land");
      assert.ok(Math.abs(now.dist / truth - 1) < 0.01, `${name}：真长 ${truth.toFixed(1)}，实得 ${now.dist.toFixed(1)}`);
      assert.ok(was.dist / truth > 1.04, `${name}：章 2 实得 ${was.dist.toFixed(1)}`);
    }
  });
  it("随机地形上：折合里程不比没拉直的多，折线首尾是航点、里程与折合里程对得上折线本身", () => {
    for (let s = 1; s <= 60; s++) for (const arm of ["land", "water"] as Arm[]) {
      const { g, roads, a, b } = randomCase(s), now = effortRoute(M3, g, roads, a, b, arm), was = effortRoute(M2, g, roads, a, b, arm);
      assert.strictEqual(now.via === "none", was.via === "none", `种子 ${s} ${arm}`);
      assert.ok(now.eff <= was.eff * (1 + 1e-9), `种子 ${s} ${arm}：${was.eff} → ${now.eff}`);
      if (now.via === "none") continue;
      assert.deepStrictEqual([now.path[0], now.path[now.path.length - 1]], [a, b]);
      near(len(now.path), now.dist, `种子 ${s} ${arm} 里程`, 1e-6);
      let eff = 0;
      for (let i = 1; i < now.path.length; i++) {
        const [p, q] = [now.path[i - 1], now.path[i]], [r, c] = lonlatToCell(g, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
        eff += distKm(M, p[0], p[1], q[0], q[1]) * cellCost(g, roads, r, c, arm);   // 船压上陆地这里就是 ∞
      }
      near(eff, now.eff, `种子 ${s} ${arm} 折合`, 1e-6);
    }
  });
  it("没盖章的参数与章 2 同一个结果；行程账、量距都跟着图上的章走", () => {
    const { g, roads, a, b } = randomCase(7), u = { id: "u", kind: "army", speed: 24, track: [{ t: 0, lon: a[0], lat: a[1] }, { t: 1, lon: b[0], lat: b[1] }] } as unknown as Unit;
    assert.deepStrictEqual(effortRoute(M, g, roads, a, b, "land"), effortRoute(M2, g, roads, a, b, "land"));
    const e = effortRoute(M3, g, roads, a, b, "land"), P = (p: LL) => ({ lon: p[0], lat: p[1] });
    assert.deepStrictEqual([marchLegs(M3, g, roads, u)[0].eff, computeMarch(M3, g, roads, { nodes: [] }, 0, P(a), P(b), "land").eff], [e.eff, e.eff]);
  });
});

describe("旧图切到新口径之前报会有几段变状态", () => {
  it("不再超速、变成强行军、新判超速各数各的；没变的不数", () => {
    const g = gridOf(120, 20, (r, c) => r >= 10 ? c < 40 ? "hill" : "mountain" : "plain"), road = new Set<string>(); for (let c = 0; c < 30; c++) road.add("4," + c);
    const day = (h: number, x: number, y: number): TrackPt => ({ t: h / 24, lon: x / 100, lat: y / 100 });
    const u = { id: "u", kind: "army", speed: 24, track: [
      day(0, 2.5, 4.5), day(7, 26.5, 4.5),      // 沿官道 24 km 给 7 时：旧账超速，新账折合 12 km 从容
      day(1000, 62.5, 7.5), day(1011.5, 86.6, 7.5), // 平地 24.1 km 给 11.5 时：旧账超速，新账强行军
      day(2000, 2.5, 15.5), day(2009, 22.5, 15.5), // 丘陵 20 km 给 9 时：旧账对得上，新账不歇也到不了
      day(2500, 2.5, 15.5), day(2509, 18.5, 15.5), // 丘陵 16 km 给 9 时：旧账对得上，新账强行军
      day(3000, 62.5, 7.5), day(3001, 92.5, 7.5),  // 平地 30 km 给 1 时：两边都超速
      day(4000, 62.5, 7.5), day(4009, 74.5, 7.5)   // 平地 12 km 给 9 时：两边都对得上
    ] } as unknown as Unit;
    const old = unitLegs(M, g, road, u), next = marchLegs(M, g, road, u), moved = [1, 3, 5, 7, 9, 11].map(i => next[i - 1]);
    assert.deepStrictEqual(moved.map(L => L.pace), ["ok", "forced", "over", "forced", "over", "ok"]);
    assert.deepStrictEqual(marchShift(old, next), { toOk: 1, toForced: 2, toOver: 1 });
    assert.deepStrictEqual(marchShift([], []), { toOk: 0, toForced: 0, toOver: 0 });
    assert.deepStrictEqual(marchShift(next, next), { toOk: 0, toForced: 0, toOver: 0 }, "章 2 的旧账自己就有强行军，没变的不数");
  });
});

describe("量距面板的行军：与行程账同一条路线", () => {
  const nodes = [{ id: "n", type: "city", lon: 0.1, lat: 0.055 }, { id: "far", type: "city", lon: 0.1, lat: 0.15 }] as World["nodes"];
  it("里程与折合里程同账，沿途地形铺满全程，途经只列路过的", () => {
    const g = gridOf(30, 20, (_r, c) => c >= 5 && c < 9 ? "forest" : "plain"), A = { lon: 0.02, lat: 0.055 }, B = { lon: 0.2, lat: 0.055 };
    const r = computeMarch(M, g, undefined, { nodes }, 0, A, B, "land"), e = land(g, undefined, [A.lon, A.lat], [B.lon, B.lat]);
    assert.deepStrictEqual([r.via, r.dist, r.eff, r.straight], [e.via, e.dist, e.eff, e.dist]);
    near(r.report!.terr.forest, 4); near(r.report!.terr.plain, 14);
    assert.deepStrictEqual(r.report!.via.map(n => n.id), ["n"]);
    assert.deepStrictEqual([r.path![0], r.path![r.path!.length - 1]], [[A.lon, A.lat], [B.lon, B.lat]]);
  });
  it("飞行与走不通的形状同旧版：没有折线，走不通带 fail", () => {
    const g = gridOf(30, 20), A = { lon: 0.02, lat: 0.055 }, B = { lon: 0.2, lat: 0.055 };
    const air = computeMarch(M, g, undefined, { nodes }, 0, A, B, "air"), ship = computeMarch(M, g, undefined, { nodes }, 0, A, B, "water");
    assert.deepStrictEqual([air.path, air.dist, air.fail], [null, air.straight, undefined]);
    assert.deepStrictEqual([ship.path, ship.dist, ship.fail, ship.via], [null, null, true, "none"]);
  });
});

describe("行程账的版本章", () => {
  it("每个出生点都盖章：空白战略图、空白战场、内置示例、导入高程、从战略图生成的战术图（母图没有章也盖）", () => {
    const src = blankWorld({ 名称: "母", worldModel: "sphere", planetRadiusKm: 10000, terrain: "plain", bbox: { lonMin: 100, lonMax: 110, latMin: 25, latMax: 35 } }, "2026-01-01");
    const tac = blankTacticalWorld({ lon: 100, lat: 30, diaKm: 20, battleYear: 1 }, "2026-01-01"), dem = { lonMin: 10, lonMax: 10.5, latMin: 40, latMax: 40.4 };
    for (const [name, w] of Object.entries({ src, tac, 示例: sampleWorld("mono", "2026-01-01"), 高程战术: demBlankWorld(dem, "tactical", "a", "", 6371, 0.001), 高程战略: demBlankWorld(dem, "strategic", "a", "", 6371, 0.001) }))
      assert.ok(marchStamped(w.meta), name);
    delete src.meta.marchVer;
    assert.ok(marchStamped(createTacticalWorld(src, { id: "e", type: "event", lon: 105, lat: 30, year: 1 }, 20, {}).meta), "子图是新图");
    assert.strictEqual(src.meta.marchVer, undefined, "母图不动");
  });
  it("规范化与校验：不认得的章删键、按没盖章处理并报一条；没有章的旧图不补", () => {
    const W = (v?: unknown): World => ({ meta: v === undefined ? {} : { marchVer: v }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [] }) as unknown as World;
    const hits = (w: World): string[] => validateWorld(w).warnings.filter(x => x.path === "meta.marchVer").map(x => x.msg);
    assert.deepStrictEqual([hits(W()), hits(W(MARCH_STAMP))], [[], []]);
    for (const bad of [1, 99, "2", NaN, {}, "toString"]) {
      assert.strictEqual(hits(W(bad)).length, 1, JSON.stringify(bad));
      const m = normalizeWorld(W(bad)).meta;
      assert.ok(!("marchVer" in m) && !marchStamped(m), JSON.stringify(bad));
    }
    for (const v of [2, MARCH_STAMP]) {
      assert.deepStrictEqual(hits(W(v)), []);
      assert.deepStrictEqual([normalizeWorld(W(v)).meta.marchVer, marchStamped(normalizeWorld(W(v)).meta)], [v, true], "章 2 不升成 3：那时建的图读数不变");
    }
    assert.ok(!("marchVer" in normalizeWorld(W()).meta) && !marchStamped(undefined));
  });
  it("章不进地形键，也不改旧口径的账", () => {
    const w = (extra: Partial<Meta>): World => ({ meta: { ...M, ...extra }, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [] }) as unknown as World;
    assert.strictEqual(terrKey(w({})), terrKey(w({ marchVer: MARCH_STAMP })));
    const u = { id: "u", kind: "army", speed: 24, track: [{ t: 0, lon: 0.01, lat: 0.05 }, { t: 0.4, lon: 0.3, lat: 0.1 }] } as unknown as Unit;
    assert.deepStrictEqual(unitLegs({ ...M, marchVer: MARCH_STAMP }, PLAIN, undefined, u), unitLegs(M, PLAIN, undefined, u));
  });
});
