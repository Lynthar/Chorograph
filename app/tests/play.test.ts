/* 播放：战术图的停点怎么定（core/time.playPlan）、一帧推多少（playTick）、停在哪（playLand），
   以及 app/state 的驱动——帧与时钟都是假的，由用例推着走。 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { playLand, playPlan, playTick, type PlayPlan } from "../src/core/time.ts";
import { calOf } from "../src/core/calendar.ts";
import { normalizeWorld } from "../src/core/world.ts";
import { mutateWorld, playingSig, rangeSig, setWorldState, stopPlay, togglePlay, worldSig, yearSig } from "../src/app/state.ts";
import type { World } from "../src/core/types.ts";

const TAC = (o: { phases?: number[]; track?: number[]; event?: number } = {}): World => normalizeWorld({
  meta: { 名称: "战", worldModel: "flat", mapKind: "tactical", terrain: "plain", battleYear: 0, tacSpan: [0, 360],
    bbox: { lonMin: 100, lonMax: 101, latMin: 30, latMax: 31 }, ...(o.phases ? { phases: o.phases.map(t => ({ t })) } : {}) },
  units: o.track ? [{ id: "u", kind: "army", track: o.track.map((t, i) => ({ t, lon: 100.2 + i / 100, lat: 30.5 })) }] : [],
  nodes: o.event != null ? [{ id: "e", type: "event", evtype: "battle", lon: 100.5, lat: 30.5, year: o.event }] : []
});
const R = { min: 0, max: 360 };
/** 按固定帧距跑到头：每帧的时刻与总毫秒数 */
function run(p: PlayPlan, t: number, dt = 16): { ts: number[]; ms: number } {
  const ts = [t]; let hold = 0, ms = 0;
  for (let k = 0; k < 1e5; k++) { const n = playTick(p, t, hold, dt); ms += dt; t = n.t; hold = n.hold; ts.push(t); if (n.done) return { ts, ms }; }
  throw new Error("放不到头");
}

describe("播放的停点（playPlan）", () => {
  it("有相位：相位依次为停点，末尾添上最后一个航点或事件；不放到时间轴的头", () => {
    assert.deepEqual(playPlan(TAC({ phases: [12, 10, 11], track: [9, 14.5] }), R).stops, [10, 11, 12, 14.5]);
    assert.deepEqual(playPlan(TAC({ phases: [10, 11], event: 13 }), R).stops, [10, 11, 13]);
    assert.deepEqual(playPlan(TAC({ phases: [10, 11], track: [9, 10.5] }), R).stops, [10, 11], "相位之后没有内容＝停在末相位");
  });
  it("范围外与重复的相位不成停点", () => {
    assert.deepEqual(playPlan(TAC({ phases: [-5, 10, 10, 11, 900] }), R).stops, [10, 11]);
  });
  it("没有相位：从头一个有时刻的内容到最后一个，一段放完；什么都没有＝整条时间轴", () => {
    const p = playPlan(TAC({ track: [20, 21, 25], event: 19 }), R);
    assert.deepEqual(p.stops, [19, 25]);
    assert.ok(p.segMs > playPlan(TAC({ phases: [1, 2] }), R).segMs, "独一段放得比相位段久");
    assert.deepEqual(playPlan(TAC(), R).stops, [0, 360]);
    assert.deepEqual(playPlan(TAC({ track: [20] }), R).stops, [0, 360], "只有一个时刻也没有可放的一段");
  });
  it("只有一个相位、又落在最后一处内容上：从头一处内容放到它，不放整条时间轴", () => {
    const free = playPlan(TAC({ track: [9, 12] }), R).segMs;
    assert.deepEqual(playPlan(TAC({ phases: [12], track: [9, 12] }), R), { stops: [9, 12], segMs: free });
    assert.deepEqual(playPlan(TAC({ phases: [12], track: [9, 11] }), R), { stops: [9, 12], segMs: free }, "相位比内容还晚");
    assert.deepEqual(playPlan(TAC({ phases: [9], track: [9, 12] }), R).stops, [9, 12]);
    assert.deepEqual(playPlan(TAC({ phases: [12], track: [12] }), R).stops, [0, 360]);
  });
});

describe("推一帧（playTick）", () => {
  const p = playPlan(TAC({ phases: [10, 10.002, 14] }), R);   // 不到三分钟的一段接着四天的一段
  it("长短悬殊的两段用时相同，每个停点都恰好落到、停住一拍", () => {
    const { ts, ms } = run(p, 10), at = (t: number): number => ts.filter(x => x === t).length;
    assert.ok(at(10.002) > 20, `中间的停点停了 ${at(10.002)} 帧`);
    assert.equal(ts[ts.length - 1], 14);
    const seg1 = ts.filter(x => x > 10 && x < 10.002).length, seg2 = ts.filter(x => x > 10.002 && x < 14).length;
    assert.ok(Math.abs(seg1 - seg2) <= 2, `两段帧数 ${seg1} / ${seg2}`);
    assert.ok(ms > 2 * p.segMs && ms < 2 * p.segMs + 1500, `共 ${ms} ms`);
    for (let i = 1; i < ts.length; i++) assert.ok(ts[i] >= ts[i - 1], "时刻不倒退");
  });
  it("用时与帧率无关；一帧隔了很久（页面被遮住）也不跳段", () => {
    assert.ok(Math.abs(run(p, 10, 4).ms - run(p, 10, 33).ms) < 150);
    const n = playTick(p, 10, 0, 60000);
    assert.ok(n.t < 10.001, "一帧至多推 100 ms 的量");
    assert.equal(playTick(p, 10, 0, -5).t, 10, "帧时戳早于起播时刻不倒推");
  });
  it("早于头一个停点＝落到它上面；到头即 done", () => {
    assert.equal(playTick(p, 3, 0, 16).t, 10);
    assert.deepEqual(playTick(p, 14, 0, 16), { t: 14, hold: 0, done: true });
  });
});

describe("停在半路（playLand）", () => {
  const cal = calOf(undefined), min = 1 / (24 * 60), p: PlayPlan = { stops: [10 + 0.4 * min, 11, 12], segMs: 1000 };
  it("落到整分；不越过两头的停点；正停在停点上不动", () => {
    const t = playLand(p, cal, 10.5 + 0.3 * min);
    assert.ok(Math.abs(t - 10.5) < 1e-9);
    assert.equal(playLand(p, cal, 10 + 0.45 * min), 10 + 0.4 * min, "往下取整会退到相位之前：停在相位上");
    assert.equal(playLand(p, cal, 10 + 0.4 * min), 10 + 0.4 * min);
    assert.equal(playLand(p, cal, 12), 12);
  });
});

describe("驱动（app/state.togglePlay）", () => {
  const g = globalThis as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
  const raf0 = g.requestAnimationFrame, caf0 = g.cancelAnimationFrame, now0 = performance.now;
  let cb: ((now: number) => void) | null = null, now = 0;
  const frame = (dt = 16): void => { const f = cb; cb = null; now += dt; f?.(now); };
  beforeEach(() => {
    cb = null; now = 1000; performance.now = () => now;
    g.requestAnimationFrame = (f: (n: number) => void) => { cb = f; return 1; };
    g.cancelAnimationFrame = () => { cb = null; };
  });
  afterEach(() => { stopPlay(); g.requestAnimationFrame = raf0; g.cancelAnimationFrame = caf0; performance.now = now0; });
  const open = (T: number): void => { setWorldState(TAC({ phases: [10, 11, 12], track: [9, 12] })); yearSig.value = T; };

  it("没到首相位＝从首相位放起；放到末尾自停，再按从头来", () => {
    open(rangeSig.peek().min);
    togglePlay();
    assert.equal(yearSig.peek(), 10);
    const seen = new Set<number>();
    for (let k = 0; k < 2000 && playingSig.peek(); k++) { frame(); seen.add(yearSig.peek()); }
    assert.equal(playingSig.peek(), false);
    assert.equal(yearSig.peek(), 12);
    assert.ok(seen.has(11), "途经的相位恰好落到");
    togglePlay();
    assert.equal(yearSig.peek(), 10);
  });
  it("再按＝停在整分上，帧也撤掉；接着按从停下的地方放", () => {
    open(10);
    togglePlay();
    for (let k = 0; k < 50; k++) frame(17);
    togglePlay();
    const T = yearSig.peek(), q = T * 1440;
    assert.ok(T > 10 && T < 11 && Math.abs(q - Math.round(q)) < 1e-6, `停在 ${T}`);
    assert.equal(cb, null);
    togglePlay();
    assert.equal(yearSig.peek(), T);
  });
  it("高刷屏上不多推：一秒约六十步，快慢与 60 赫兹一样", () => {
    const go = (dt: number): { steps: number; t: number } => {
      open(10); togglePlay();
      let steps = 0, last = yearSig.peek();
      for (let ms = 0; ms < 960; ms += dt) { frame(dt); if (yearSig.peek() !== last) { steps++; last = yearSig.peek(); } }
      stopPlay();
      return { steps, t: last };
    };
    const a = go(16), b = go(4);
    assert.ok(b.steps <= 61, `240 赫兹下推了 ${b.steps} 步`);
    assert.ok(Math.abs(a.t - b.t) < 0.02, `走到 ${a.t} / ${b.t}`);
  });
  it("播放中时刻被别处改了：从那里接着放，不拉回来", () => {
    open(10);
    togglePlay(); frame(); frame();
    yearSig.value = 11.5; frame();
    assert.ok(yearSig.peek() > 11.5 && yearSig.peek() < 11.6);
  });
  it("播放中改图＝先停在整分上：改动里现取的就是停下的那一刻", () => {
    open(10);
    togglePlay();
    for (let k = 0; k < 50; k++) frame(17);
    let t = NaN;
    mutateWorld(() => { t = yearSig.peek(); });
    assert.equal(playingSig.peek(), false);
    assert.equal(yearSig.peek(), t);
    assert.ok(Math.abs(t * 1440 - Math.round(t * 1440)) < 1e-6);
  });
  it("换图时停播，不动新图已经定好的时刻", () => {
    open(10);
    togglePlay(); frame(); frame();
    yearSig.value = 11.123456;
    setWorldState(worldSig.peek()!);
    assert.equal(playingSig.peek(), false);
    assert.equal(yearSig.peek(), 11.123456);
  });
});
