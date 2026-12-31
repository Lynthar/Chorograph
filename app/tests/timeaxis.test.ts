/* 时间轴的规则（core/time）：时刻落在哪些格上、范围从哪来、缺省开哪一档、粗档下哪一格里面还有东西。
   后半是 app/state 照它走的信号与动作：播放、步进、粗细两档、改起止、相位。界面本身走查。 */
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { activeAt, dragTo, evCurrentAt, fineInCell, fineTimesOf, fmtPeriod, slotFloor, startsFine, stepTo, yearRangeOf, type TimeSlots } from "../src/core/time.ts";
import { calOf, fmtYear, fmtYearForm, parseYearForm, tacT, yearMonthT, yearSpanT } from "../src/core/calendar.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { validateWorld } from "../src/core/validate.ts";
import { addPhaseHere, canUndoSig, dropPhase, namePhase, playingSig, rangeSig, readOnlySig, setGrain, setSpan, setWorldState, stepTime, stopPlay, subDaySig,
  toastSig, togglePlay, undoWorld, worldSig, yearSig } from "../src/app/state.ts";
import type { World } from "../src/core/types.ts";

const E = calOf({ kind: "earth" }), C = calOf(undefined);
const WIDE = { min: -1e9, max: 1e9 };
const S = (tac: boolean, fine: boolean, cal = E): TimeSlots => ({ cal, tac, fine });

describe("时间轴的格子", () => {
  it("按月走满一年恰好落在整年上：哪种历法、哪一年起都一样", () => {
    for (const cal of [E, C, calOf({ months: 10, dpm: 36 }), calOf({ months: 13, dpm: 28 })])
      for (const y0 of [-260, -1, 0, 1, 1040, 1840, 3000]) {
        const s = S(false, true, cal);
        let t = y0;
        for (let k = 1; k <= 30 * cal.months; k++) {
          t = stepTo(s, t, 1, WIDE);
          assert.strictEqual(t, yearMonthT(cal, y0 + Math.floor(k / cal.months), k % cal.months + 1), `自 ${y0} 年第 ${k} 步`);
        }
      }
  });
  it("粗档从所在的那一格数起：下半年、下午都不跳格", () => {
    const oct = yearMonthT(E, 3107, 10), pm = tacT(E, 1815, 6, 18) + 14.5 / 24;
    assert.strictEqual(slotFloor(S(false, false), oct), 3107);
    assert.strictEqual(stepTo(S(false, false), oct, 1, WIDE), 3108);
    assert.strictEqual(stepTo(S(false, false), oct, -1, WIDE), 3106);
    assert.strictEqual(stepTo(S(true, false), pm, 1, WIDE), tacT(E, 1815, 6, 19));
    assert.strictEqual(stepTo(S(true, true), pm, 1, WIDE), tacT(E, 1815, 6, 18) + 15 / 24, "时档 14:30 往前是 15:00");
    assert.strictEqual(stepTo(S(false, false), -214.5, 1, WIDE), -214, "公元前同规");
  });
  it("拖动落到最近的一格", () => {
    assert.strictEqual(dragTo(S(false, false), 3106.6, WIDE), 3107);
    assert.strictEqual(dragTo(S(false, false), 3106.4, WIDE), 3106);
    assert.strictEqual(dragTo(S(false, true), 3107.1, WIDE), yearMonthT(E, 3107, 2));
    assert.strictEqual(dragTo(S(true, true, C), 4.03, WIDE), Math.round(4.03 * 24) / 24);
    assert.strictEqual(dragTo(S(true, true, calOf({ hoursPerDay: 10 })), 4.33, WIDE), 4.3);
  });
  it("细档的一格由历法给：战术图看一日几时，战略图看一年几月", () => {
    const X = calOf({ months: 10, dpm: 36, hoursPerDay: 10 });
    assert.deepStrictEqual([stepTo(S(true, true, X), 4, 1, WIDE), stepTo(S(false, true, X), 4, 1, WIDE)], [4 + 1 / 10, 4 + 1 / 10]);
    assert.deepStrictEqual([stepTo(S(true, true), 4, 1, WIDE), stepTo(S(false, true), 4, 1, WIDE)], [4 + 1 / 24, 4 + 1 / 12], "地球历恒 24 时 12 月");
  });
  it("钳在范围两头；范围的头不在格上时照样停得到", () => {
    const r = { min: 9.4, max: 14.5 };
    assert.strictEqual(dragTo(S(true, false, C), 9999, r), 14.5);
    assert.strictEqual(stepTo(S(true, false, C), 14, 1, r), 14.5);
    assert.strictEqual(stepTo(S(true, false, C), 10, -1, r), 9.4);
    assert.strictEqual(stepTo(S(true, false, C), 9.4, 1, r), 10);
  });
  it("差最后几位的时刻算在格上：旧播放留下的零头、只存了六位小数的月", () => {
    assert.strictEqual(slotFloor(S(false, false), 1840.999999999999), 1841);
    assert.strictEqual(slotFloor(S(false, true), 1840.999999999999), 1841);
    assert.strictEqual(slotFloor(S(false, true), 3107.083333), yearMonthT(E, 3107, 2));
    assert.strictEqual(slotFloor(S(true, false), 10.9999999), 11);
  });
});

describe("只存了六位小数的月", () => {
  it("照月显示、照月回填，存回去就是那一格；不落月格的小数年原样", () => {
    for (const cal of [E, C, calOf({ months: 13, dpm: 28 })]) for (const y of [-259, 0, 1863]) for (let m = 1; m <= cal.months; m++) {
      const t = yearMonthT(cal, y, m), six = +t.toFixed(6);
      assert.strictEqual(fmtYear(cal, six), fmtYear(cal, t), `${y} 年 ${m} 月`);
      assert.strictEqual(parseYearForm(cal, fmtYearForm(cal, six)), t);
    }
    assert.strictEqual(fmtYear(E, -258.916667), "公元前260年2月");
    assert.strictEqual(fmtYear(C, 3107.3), "SE3107.3");
    assert.strictEqual(fmtYearForm(C, 3107.08), "3107.08");
  });
});

const W = (o: Record<string, unknown> = {}): World => normalizeWorld({ meta: {}, nodes: [], ...o });
const ev = (year: number) => ({ id: "e" + year, type: "event", evtype: "battle", lon: 100.5, lat: 30.5, year });
const track = (...t: number[]) => [{ id: "u", kind: "army", track: t.map((x, i) => ({ t: x, lon: 100.2 + i / 100, lat: 30.5 })) }];
const TAC = (o: Record<string, unknown> = {}, meta: Record<string, unknown> = {}): World =>
  W({ meta: { mapKind: "tactical", battleYear: 0, tacSpan: [0, 359], bbox: { lonMin: 100, lonMax: 101, latMin: 30, latMax: 31 }, ...meta }, ...o });
const R = (w: World): [number, number] => { const r = yearRangeOf(w, NaN); return [r.min, r.max]; };

describe("时间轴的范围", () => {
  it("用户设了起止就照它，两种图同一个键；有内容落在外面就撑开", () => {
    assert.deepStrictEqual(R(W({ meta: { span: [-300, -200] } })), [-300, -200]);
    assert.deepStrictEqual(R(W({ meta: { span: [-300, -200] }, nodes: [ev(-150)] })), [-300, -150]);
    assert.deepStrictEqual(R(TAC({}, { span: [10, 14.5] })), [10, 14.5], "优先于出生时写的那一年");
    assert.deepStrictEqual(R(TAC({ units: track(8, 12) }, { span: [10, 14] })), [8, 14]);
  });
  it("没设：战略图按内容留余量，战术图照旧读出生时写的起止", () => {
    assert.deepStrictEqual(R(W({ nodes: [ev(3054)] })), [3030, 3061]);
    assert.deepStrictEqual(R(W()), [2980, 3107]);
    assert.deepStrictEqual(R(TAC({ units: track(12, 400) }, { tacSpan: [10, 13.75] })), [10, 400]);
    assert.deepStrictEqual(R(TAC({}, { tacSpan: undefined })), yearSpanT(C, 0));
  });
  it("存档里的缺省范围倒着写、只有一个数：按没写处理，时间轴不会两头颠倒；校验说一声，打开时去掉", () => {
    for (const bad of [[500, 100], [99999], [7, 7], "x", [1, null]]) {
      const w = TAC({}, { tacSpan: bad }), raw = { meta: { mapKind: "tactical", battleYear: 0, tacSpan: bad }, nodes: [] };
      assert.deepStrictEqual(yearRangeOf({ ...w, meta: { ...w.meta, tacSpan: bad } } as unknown as World, NaN).min, yearSpanT(C, 0)[0], JSON.stringify(bad));
      assert.deepStrictEqual(R(w), yearSpanT(C, 0));
      assert.ok(!("tacSpan" in normalizeWorld(structuredClone(raw)).meta) && validateWorld(raw).warnings.some(q => q.path === "meta.tacSpan" && /起早于止/.test(q.msg)));
    }
  });
  it("战术图出生时写的那一整年不是谁定的：有了前后两个时刻就收到内容上，前后各留一日；别的起止照旧", () => {
    assert.deepStrictEqual(R(TAC({ units: track(12.5) })), [0, 359], "只放了一处还要往后拨着摆，不收");
    assert.deepStrictEqual(R(TAC({ units: track(12.5, 13.25) })), [11, 15]);
    assert.deepStrictEqual(R(TAC({ units: track(12.5) }, { phases: [{ t: 14 }] })), [11, 16], "相位也算内容");
    assert.deepStrictEqual(R(TAC({ units: track(12.5, 13.25) }, { tacSpan: [10, 40] })), [10, 40]);
  });
  it("战略图没设时两头是整年：带月的内容不让末端停在年中", () => {
    assert.deepStrictEqual(R(W({ meta: { calendar: { kind: "earth" } }, nodes: [ev(yearMonthT(E, 3107, 10))] })), [3080, 3115]);
  });
  it("现在的时刻落在范围外：战略图收到末端，战术图收到起点", () => {
    assert.strictEqual(yearRangeOf(W({ meta: { span: [-300, -200] } }), 3107).year, -200);
    assert.strictEqual(yearRangeOf(TAC({}, { span: [10, 14] }), 3107).year, 10);
    assert.strictEqual(yearRangeOf(TAC({}, { span: [10, 14] }), 12.5).year, 12.5);
  });
  it("战略图出界时落在最晚有东西起头的那一刻，不落在某个时段的止上（那一刻它已经不在了）", () => {
    const node = (id: string, since: number, until?: number) => ({ id, type: "city", lon: 100.5, lat: 30.5, since, ...(until == null ? {} : { until }) });
    assert.equal(yearRangeOf(W({ nodes: [node("a", 1000, 1900), node("b", 1500, 1800)] }), NaN).year, 1500);
    assert.equal(yearRangeOf(W({ nodes: [node("a", 1000, 1900), ev(1700)] }), NaN).year, 1700);
    assert.equal(yearRangeOf(W({ nodes: [{ id: "c", type: "city", lon: 100.5, lat: 30.5, until: 1900 }] }), NaN).year, 1900, "只有止：没有别的可落");
    assert.equal(yearRangeOf(W({ meta: { span: [900, 2000] }, nodes: [node("a", 1000, 1900)] }), NaN).year, 1000, "设了起止也一样");
  });
  it("起止写坏了当没设", () => {
    for (const span of [[5, 5], [9, 2], [1], [1, 2, 3], ["1", "2"], [NaN, 4], "2-4", { 0: 1, 1: 2 }])
      assert.deepStrictEqual(R({ ...W(), meta: { span } } as unknown as World), [2980, 3107], JSON.stringify(span));
  });
});

describe("开图时缺省用哪一档", () => {
  const fine = (w: World): boolean => startsFine(fineTimesOf(w), yearRangeOf(w, NaN));
  it("有带月、带钟点的时刻就开细档", () => {
    assert.strictEqual(fine(W({ nodes: [ev(3054)] })), false);
    assert.strictEqual(fine(W({ nodes: [ev(3054.5)] })), true);
    assert.strictEqual(fine(W({ factions: [{ id: "f", since: 3000, until: 3050.5 }] })), true, "时段的止也算");
    assert.strictEqual(fine(TAC({ units: track(3, 9) })), false);
    assert.strictEqual(fine(TAC({ units: track(3, 9.25) })), true);
    assert.strictEqual(fine(TAC({}, { phases: [{ t: 4.5 }] })), true, "相位的钟点也算");
  });
  it("不足三个粗格也开细档：一天打完的仗在日档下拖不动", () => {
    assert.strictEqual(fine(TAC({}, { span: [10, 11] })), true);
    assert.strictEqual(fine(TAC({}, { span: [10, 13] })), false);
    assert.strictEqual(fine(W({ meta: { span: [-260, -258] } })), true);
  });
  it("战术图不看地形涂改的时段；战略图看", () => {
    const o = { terrainOverrides: [{ lon: 100.5, lat: 30.5, t: "water", since: 5.5 }] };
    assert.deepStrictEqual(fineTimesOf(TAC(o)), []);
    assert.deepStrictEqual(fineTimesOf(W(o)), [5.5]);
  });
});

describe("粗档下这一格里面还有没有东西", () => {
  it("给出这一年 / 这一日里最早的细时刻；别的格的、恰在格头上的不算", () => {
    const y = fineTimesOf(W({ nodes: [ev(3106.5), ev(3107), ev(3107.75), ev(3107.5), ev(3108.25)] }));
    assert.strictEqual(fineInCell(y, 3107), 3107.5);
    assert.strictEqual(fineInCell(y, 3107.9), 3107.5, "停在年中也按这一年看");
    assert.strictEqual(fineInCell(y, 3105), null);
    assert.strictEqual(fineInCell(fineTimesOf(W({ nodes: [ev(3107)] })), 3107), null);
    assert.strictEqual(fineInCell(fineTimesOf(TAC({ units: track(3, 9.25, 9.5) })), 9), 9.25);
  });
});

describe("时段的写法（fmtPeriod）", () => {
  it("止那一年、那一日已经不在，写明不含", () => {
    const L = { since: -261, until: -259 };
    assert.strictEqual(fmtPeriod(E, false, L), "公元前262–公元前260（不含）");
    assert.strictEqual(activeAt(L, -259), false);
    const D = tacT(E, 1815, 6, 18);
    assert.strictEqual(fmtPeriod(E, true, { since: D, until: D + 2 }), "1815年6月18日–1815年6月20日（不含）");
    assert.strictEqual(fmtPeriod(E, true, { since: D, until: D + 0.5 }), "1815年6月18日 00:00–12:00", "带钟点的止就是那一刻");
  });
  it("缺起＝远古、缺止＝至今；战略图的 9999 当没有止，战术图的日戳不当", () => {
    assert.strictEqual(fmtPeriod(C, false, { since: 3100 }), "SE3100–至今");
    assert.strictEqual(fmtPeriod(C, false, { since: 3100, until: 9999 }), "SE3100–至今");
    assert.strictEqual(fmtPeriod(C, false, { until: 3200 }), "远古–SE3200（不含）");
    assert.strictEqual(fmtPeriod(C, false, {}), "远古–至今");
    assert.strictEqual(fmtPeriod(C, true, { until: 9999 }), "远古–SE27·10月10日（不含）");
  });
});

/* —— app/state 那一半：时间轴的信号与动作 —— */
const said = (): string => toastSig.peek()?.text ?? "";
const EARTH = { kind: "earth" };

describe("战略图的播放", () => {
  beforeEach(() => { mock.timers.enable({ apis: ["setInterval"] }); });
  afterEach(() => { stopPlay(); mock.timers.reset(); });
  it("地球历按月放：一步一月，十二步恰到下一年，那一年的事件当刻亮起", () => {
    setWorldState(W({ meta: { calendar: EARTH }, nodes: [ev(1841), ev(1840.5)] }), null);
    yearSig.value = 1840;
    togglePlay();
    const seen: number[] = [];
    for (let k = 0; k < 12; k++) { mock.timers.tick(300); seen.push(yearSig.peek()); }
    assert.deepStrictEqual(seen, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(m => yearMonthT(E, 1840, m)).concat(1841));
    assert.strictEqual(evCurrentAt(1841, yearSig.peek()), true);
  });
  it("按年放从所在的那一年数起；到头恰好停在末端，再按从头来", () => {
    setWorldState(W({ meta: { calendar: EARTH, span: [1840, 1844] }, nodes: [ev(1842)] }), null);
    yearSig.value = 1840.75;
    togglePlay();
    mock.timers.tick(300);
    assert.strictEqual(yearSig.peek(), 1841);
    mock.timers.tick(3000);
    assert.deepStrictEqual([yearSig.peek(), playingSig.peek()], [1844, false]);
    togglePlay();
    assert.strictEqual(yearSig.peek(), 1840);
  });
});

describe("粗细两档", () => {
  const day = W({ meta: { mapKind: "tactical", span: [10, 30] } });
  it("开图按内容定；换图归位", () => {
    setWorldState(TAC({ units: track(3, 9.25) }), "甲");
    assert.strictEqual(subDaySig.peek(), true);
    setWorldState(day, "乙");
    assert.strictEqual(subDaySig.peek(), false);
  });
  it("手动切过的图，本次会话里再开照旧", () => {
    setWorldState(day, "丙"); setGrain(true);
    setWorldState(day, "丁");
    assert.strictEqual(subDaySig.peek(), false, "别的图不受影响");
    setWorldState(day, "丙");
    assert.strictEqual(subDaySig.peek(), true);
  });
  it("切回粗档落到所在的那一日，不出范围", () => {
    setWorldState(TAC({ units: track(3.5, 9.25) }, { tacSpan: [3.5, 12] }), null);
    yearSig.value = 5.75; setGrain(false);
    assert.strictEqual(yearSig.peek(), 5);
    setGrain(true); yearSig.value = 3.75; setGrain(false);
    assert.strictEqual(yearSig.peek(), 3.5);
  });
  it("步进走到两头停住", () => {
    setWorldState(day, null);
    yearSig.value = 29.5; stepTime(1); assert.strictEqual(yearSig.peek(), 30);
    stepTime(1); assert.strictEqual(yearSig.peek(), 30);
    stepTime(-1); assert.strictEqual(yearSig.peek(), 29);
  });
});

describe("改时间轴的起止（setSpan）", () => {
  const range = (): [number, number] => [rangeSig.peek().min, rangeSig.peek().max];
  beforeEach(() => { readOnlySig.value = false; setWorldState(W({ meta: { calendar: EARTH } }), null); });
  it("空图也能拨到公元前：起止照键入的定，时刻收进来，一步撤销回去", () => {
    assert.strictEqual(setSpan({ from: "前300", to: "前200-6" }), true);
    assert.deepStrictEqual(range(), [-299, yearMonthT(E, -199, 6)]);
    assert.strictEqual(yearSig.peek(), yearMonthT(E, -199, 6));
    assert.match(said(), /公元前300–公元前200年6月/);
    undoWorld();
    assert.deepStrictEqual(range(), [2980, 3107]);
  });
  it("回到按内容：删掉键；本来就没设＝不写、不占撤销", () => {
    setSpan({ from: "100", to: "200" });
    assert.strictEqual(setSpan(null), true);
    assert.strictEqual("span" in worldSig.peek()!.meta, false);
    undoWorld(); undoWorld();
    assert.strictEqual(setSpan(null), false);
    assert.strictEqual(canUndoSig.peek(), false);
  });
  it("内容落在外面：照写，回执说实际撑开到哪", () => {
    setWorldState(W({ meta: { calendar: EARTH }, nodes: [ev(150)] }), null);
    setSpan({ from: "160", to: "200" });
    assert.deepStrictEqual(range(), [150, 200]);
    assert.match(said(), /公元150–公元200/);
  });
  it("缺一格、认不出、倒着填：不改，说清为什么", () => {
    for (const [raw, why] of [[{ from: "", to: "200" }, /两格都要填/], [{ from: "abc", to: "200" }, /日期无法识别：abc/], [{ from: "200", to: "200" }, /止要晚于起/]] as const) {
      assert.strictEqual(setSpan(raw), false);
      assert.match(said(), why);
      assert.doesNotMatch(said(), /已清空/);
      assert.strictEqual("span" in worldSig.peek()!.meta, false);
    }
  });
  it("只读态不写，也不报改好了", () => {
    readOnlySig.value = true;
    assert.strictEqual(setSpan({ from: "100", to: "200" }), false);
    assert.match(said(), /只读/);
    readOnlySig.value = false;
  });
});

describe("相位的新增、改名、删除", () => {
  const phases = () => (worldSig.peek()!.meta.phases || []).map(p => [p.t, p.名称]);
  beforeEach(() => { readOnlySig.value = false; setWorldState(TAC({ units: track(9, 12) }, { phases: [{ t: 10, 名称: "甲" }] }), null); yearSig.value = 11.5; });
  it("新增记的是当刻；同一刻再点不重复", () => {
    addPhaseHere();
    assert.deepStrictEqual(phases(), [[10, "甲"], [11.5, "相位 2"]]);
    assert.match(said(), /已新增相位/);
    addPhaseHere();
    assert.match(said(), /已有相位/);
    assert.strictEqual(phases().length, 2);
  });
  it("改名与删除", () => {
    namePhase(10, "接战"); assert.deepStrictEqual(phases(), [[10, "接战"]]);
    dropPhase(10); assert.deepStrictEqual(phases(), []);
    undoWorld(); assert.deepStrictEqual(phases(), [[10, "接战"]]);
  });
  it("只读态：一个都不写，也不报成功", () => {
    readOnlySig.value = true;
    for (const act of [addPhaseHere, () => namePhase(10, "乙"), () => dropPhase(10)]) {
      act();
      assert.match(said(), /只读/);
      assert.deepStrictEqual(phases(), [[10, "甲"]]);
    }
    readOnlySig.value = false;
  });
});
