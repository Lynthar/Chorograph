/* 图幅判据（core/frame）：平面 / 球面部分经跨 / 球面满 360° 三种图幅上的包含、钳制、取景与屏幕矩形 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clampToFrame, frameBoxPx, frameCenter, frameFitView, frameRectsPx, frameView, inFrame, mapFrame, FRAME_SLACK } from "../src/core/frame.ts";
import { project, VIEW_LAT_MAX, type Camera } from "../src/core/projection.ts";
import { DEFAULT_BBOX, type Meta } from "../src/core/types.ts";

const FLAT: Meta = { worldModel: "flat", bbox: { lonMin: 0, lonMax: 100, latMin: 0, latMax: 50 } };
const DATELINE: Meta = { bbox: { lonMin: 150, lonMax: 210, latMin: -10, latMax: 30 } };   // 球面，跨对跖线
const GLOBE: Meta = { bbox: { lonMin: -180, lonMax: 180, latMin: -60, latMax: 75 } };

describe("mapFrame", () => {
  it("缺 bbox 与网格同取 DEFAULT_BBOX；缺 worldModel 是球面；满 360° 经跨才环绕", () => {
    const f = mapFrame({});
    assert.deepEqual([f.lonMin, f.lonMax, f.latMin, f.latMax], [DEFAULT_BBOX.lonMin, DEFAULT_BBOX.lonMax, DEFAULT_BBOX.latMin, DEFAULT_BBOX.latMax]);
    assert.equal(f.sphere, true);
    assert.equal(f.wrap, false);
    assert.equal(mapFrame(FLAT).sphere, false);
    assert.equal(mapFrame(GLOBE).wrap, true);
    assert.equal(mapFrame({ worldModel: "flat", bbox: GLOBE.bbox }).wrap, false, "平面图经跨 360 也有东西两条图廓");
  });
});

describe("inFrame / clampToFrame", () => {
  it("平面：四边为界，钳到最近的图廓", () => {
    const f = mapFrame(FLAT);
    assert.equal(inFrame(f, 50, 25), true);
    assert.equal(inFrame(f, 101, 25), false);
    assert.equal(inFrame(f, 50, -1), false);
    assert.deepEqual(clampToFrame(f, 130, -20), [100, 0]);
    assert.deepEqual(clampToFrame(f, 50, 25), [50, 25], "图内原样");
  });
  it("球面跨对跖线：经度按 360° 周期判，钳到近的一侧并折回 [-180,180)", () => {
    const f = mapFrame(DATELINE);
    assert.equal(inFrame(f, -170, 0), true, "-170 即 190");
    assert.equal(inFrame(f, 170, 0), true);
    assert.equal(inFrame(f, 0, 0), false);
    assert.deepEqual(clampToFrame(f, -100, 0), [-150, 0], "-100 离东图廓 210（-150）更近");
    assert.deepEqual(clampToFrame(f, 100, 0), [150, 0], "100 离西图廓 150 更近");
  });
  it("满经跨球面：经向无边，只钳纬度", () => {
    const f = mapFrame(GLOBE);
    assert.equal(inFrame(f, 1234, 10), true);
    assert.equal(inFrame(f, 0, 80), false);
    assert.deepEqual(clampToFrame(f, 1234, 80), [1234, 75]);
  });
  it("贴边容差：钳到图廓的点按存档四位小数舍入后仍判在图内", () => {
    const f = mapFrame({ worldModel: "flat", bbox: { lonMin: 0, lonMax: 10.123456, latMin: 0, latMax: 1 } });
    const [lon] = clampToFrame(f, 99, 0.5);
    assert.equal(inFrame(f, +lon.toFixed(4), 0.5), true);
  });
});

describe("frameView（相机取景）", () => {
  const near = (a: number, b: number, msg = ""): void => assert.ok(Math.abs(a - b) < 1e-9, `${msg} ${a} 应等于 ${b}`);
  const W = 1000, H = 600;
  it("图幅装得下：要哪里就停哪里，四边都至多出去图幅的四分之一", () => {
    const at = (lon0: number, lat0: number) => frameView({ lon0, lat0, degPerPx: 0.5 }, FLAT, W, H);   // 图幅 200 × 100 px，视口 500° × 300°
    assert.deepEqual(at(80, -20), { lon0: 80, lat0: -20 });
    assert.deepEqual(at(-300, 999), { lon0: 100 - 250 - 25, lat0: 0 + 150 + 12.5 }, "东、南两边");
    assert.deepEqual(at(999, -999), { lon0: 0 + 250 + 25, lat0: 50 - 150 - 12.5 }, "西、北两边");
  });
  it("center：装得下的轴停在图幅正中，装不下的轴照旧看 view", () => {
    const far = { lon0: -300, lat0: 999 }, center = true;
    assert.deepEqual(frameCenter(FLAT), { lon0: 50, lat0: 25 });
    assert.deepEqual(frameView({ ...far, degPerPx: 0.5 }, FLAT, W, H, { center }), { lon0: 50, lat0: 25 });
    assert.deepEqual(frameView({ lon0: 40, lat0: 20, degPerPx: 0.01 }, FLAT, W, H, { center }), { lon0: 40, lat0: 20 });
    assert.deepEqual(frameView({ lon0: 90, lat0: 28, degPerPx: 0.09 }, FLAT, W, H, { center }), { lon0: 77.5, lat0: 25 }, "东西装不下：钳在余量处；南北装得下：居中");
  });
  it("给了 now（现在的视角）：已经在范围外的轴不拉回来、也不许更远，往里走随意；另一头照旧", () => {
    const now = { lon0: -300, lat0: 200, degPerPx: 0.5 }, at = (lon0: number, lat0: number) => frameView({ lon0, lat0, degPerPx: 0.5 }, FLAT, W, H, { now });   // 范围：经 -175…275、纬 -112.5…162.5
    assert.deepEqual(at(-300, 200), { lon0: -300, lat0: 200 }, "原地");
    assert.deepEqual(at(-301, 201), { lon0: -300, lat0: 200 }, "往外");
    assert.deepEqual(at(-290, 190), { lon0: -290, lat0: 190 }, "往里，还在范围外");
    assert.deepEqual(at(-100, 0), { lon0: -100, lat0: 0 }, "往里，进了范围");
    assert.deepEqual(at(999, -999), { lon0: 275, lat0: -112.5 }, "一路拖到对面");
    assert.deepEqual(frameView({ lon0: -999, lat0: 25, degPerPx: 0.5 }, FLAT, W, H, { now: { lon0: -100, lat0: 25, degPerPx: 0.5 } }), { lon0: -175, lat0: 25 }, "现在在范围里：停在余量处");
  });
  it("给了 now 而缩放变了：绕着图幅里看得见的一点放大缩小，那一点不动；绕着纸上的一点放大，图幅不会被推出去", () => {
    const zoom = (now: { lon0: number; lat0: number; degPerPx: number }, x: number, f: number): number => {   // 光标下那一点挪了多少 px
      const lon = now.lon0 + (x - W / 2) * now.degPerPx, dpp = now.degPerPx * f, v = frameView({ lon0: lon - (x - W / 2) * dpp, lat0: 25, degPerPx: dpp }, FLAT, W, H, { now });
      return W / 2 + (lon - v.lon0) / dpp - x;
    };
    for (const [px, left] of [[600, 700], [600, 400], [600, 250], [1400, 500], [1400, 200], [1010, 260], [900, 330]]) for (const f of [0.8, 1 / 0.8]) {   // 图幅宽、西图廓在屏上的横坐标：露四成多到全露，装得下与装不下
      const degPerPx = 100 / px, now = { lon0: (W / 2 - left) * degPerPx, lat0: 25, degPerPx };
      for (const x of [left + 1, (left + Math.min(W, left + px)) / 2, Math.min(W, left + px) - 1]) near(zoom(now, x, f), 0, `图幅 ${px} px、西边在 ${left}、光标 ${x}、×${f}`);
    }
    let v = { lon0: -40, lat0: 25, degPerPx: 0.1 };   // 图幅 1000 px，西图廓在 900：视口正中是纸
    for (let i = 0; i < 12; i++) { v = { ...frameView({ ...v, degPerPx: v.degPerPx * 0.8 }, FLAT, W, H, { now: v }), degPerPx: v.degPerPx * 0.8 }; near(W / 2 - v.lon0 / v.degPerPx, 900, "西图廓留在原处"); }
  });
  it("给了 now：对着图幅边上一路缩到底，图幅至少还露八分之一", () => {
    let v = { lon0: 97, lat0: 25, degPerPx: 0.01 };   // 东图廓在屏上 800
    for (let i = 0; i < 16; i++) {
      const dpp = v.degPerPx * 1.25, lon = v.lon0 + (5 - W / 2) * v.degPerPx;   // 光标在屏幕最左边
      v = { ...frameView({ lon0: lon - (5 - W / 2) * dpp, lat0: 25, degPerPx: dpp }, FLAT, W, H, { now: v }), degPerPx: dpp };
      const east = W / 2 + (100 - v.lon0) / dpp, want = Math.min(W, 100 / dpp) / 8;
      assert.ok(east >= want - 1e-6, `第 ${i} 格：东图廓在 ${east}，至少该在 ${want}`);
    }
  });
  it("一个轴装得下、一个装不下：各按各的", () => {
    const u = frameView({ lon0: -999, lat0: 28, degPerPx: 0.088 }, FLAT, W, H);   // 图幅约 1136 × 568 px，视口 88° × 52.8°
    near(u.lon0, 44 - FRAME_SLACK * 88, "东西装不下：西图廓进来四分之一"); near(u.lat0, 28, "南北装得下：照停"); near(frameView({ lon0: 50, lat0: 99, degPerPx: 0.088 }, FLAT, W, H).lat0, 26.4 + FRAME_SLACK * 50);
    assert.deepEqual(frameView({ lon0: 50, lat0: 25, degPerPx: 0.088 }, FLAT, W, H), { lon0: 50, lat0: 25 });
  });
  it("连着缩放跨过「恰好装得下」，贴着边的画面也不跳", () => {
    for (const c of [-999, 999]) {
      let last = NaN, max = 0;
      for (let px = 1400; px >= 700; px--) {   // 图幅在屏上一像素一像素缩小：西图廓在屏上的位置每步挪多少
        const dpp = 100 / px, x = W / 2 - frameView({ lon0: c, lat0: 25, degPerPx: dpp }, FLAT, W, H).lon0 / dpp;
        if (last === last) max = Math.max(max, Math.abs(x - last));
        last = x;
      }
      assert.ok(max <= 1 + 1e-9, `一步最多挪了 ${max} px`);
    }
  });
  it("球面跨对跖线、装得下：视心在哪份拷贝都行，照停；居中与钳回也落在同一份上", () => {
    const at = (lon0: number, how?: Parameters<typeof frameView>[4]) => frameView({ lon0, lat0: 10, degPerPx: 0.1 }, DATELINE, W, H, how).lon0;   // 图幅约 591 px
    assert.equal(at(-170), -170); assert.equal(at(170), 170);
    const half = 50 / Math.cos(10 * Math.PI / 180);
    near(at(-100), 150 + half + 15 - 360, "离东图廓近：西边出去四分之一"); near(at(100), 210 - half - 15);
    near(Math.abs(at(-100, { center: true })), 180);
    const now = { lon0: -100, lat0: 10, degPerPx: 0.1 }, out = 150 + half + 15 - 360;
    assert.ok(out < -100, "前提：现在在范围外"); near(at(-100, { now }), -100, "不拉回来"); near(at(-99, { now }), -100, "不许更远"); near(at(-101, { now }), -101); near(at(260, { now }), -100, "同一处的另一种写法");
    near(at(-179, { now: { ...now, lon0: 181 } }), -179, "跨过 ±180° 的写法对得上");
  });
  it("装不下：图廓边至多进到视口的 1/4", () => {
    const dpp = 0.01;   // 图幅 10000 × 5000 px
    const cam = (v: { lon0: number; lat0: number }): Camera => ({ ...v, degPerPx: dpp, w: W, h: H, flat: true });
    const left = frameView({ lon0: -50, lat0: -50, degPerPx: dpp }, FLAT, W, H);
    const [x0, y1] = project(cam(left), 0, 0);
    assert.ok(Math.abs(x0 - FRAME_SLACK * W) < 1e-6, `西图廓在 x=${x0}`);
    assert.ok(Math.abs(y1 - (1 - FRAME_SLACK) * H) < 1e-6, `南图廓在 y=${y1}`);
    const mid = { lon0: 40, lat0: 20, degPerPx: dpp };
    assert.deepEqual(frameView(mid, FLAT, W, H), { lon0: 40, lat0: 20 }, "图内随意停");
  });
  it("球面跨对跖线：取离视中心最近的那份图幅，结果折回 [-180,180)", () => {
    const dpp = 0.01;
    const inside = frameView({ lon0: -170, lat0: 10, degPerPx: dpp }, DATELINE, W, H);
    assert.deepEqual(inside, { lon0: -170, lat0: 10 });
    const out = frameView({ lon0: -100, lat0: 10, degPerPx: dpp }, DATELINE, W, H);
    assert.ok(out.lon0 >= -180 && out.lon0 < 180, `lon0=${out.lon0}`);
    assert.ok(inFrame(mapFrame(DATELINE), out.lon0, out.lat0), "视中心回到图幅里（东图廓一侧）");
    assert.ok(out.lon0 < -150 && out.lon0 > -160, `lon0=${out.lon0}`);
  });
  it("球面视中心纬度守 ±VIEW_LAT_MAX；满经跨不动经度", () => {
    const v = frameView({ lon0: 123, lat0: 74, degPerPx: 0.001 }, { bbox: { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 } }, W, H);
    assert.equal(v.lat0, 74);
    const top = frameView({ lon0: 123, lat0: 89.9, degPerPx: 0.001 }, { bbox: { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 } }, W, H);
    assert.equal(top.lat0, VIEW_LAT_MAX);
    assert.equal(top.lon0, 123);
  });
});

describe("frameRectsPx", () => {
  it("平面一块；满经跨球面是一条横带（x 为 ∓∞）", () => {
    const cam: Camera = { lon0: 50, lat0: 25, degPerPx: 0.2, w: 800, h: 600, flat: true };
    const [r] = frameRectsPx(cam, FLAT);
    assert.deepEqual([r.x0, r.y0], project(cam, 0, 50));
    assert.deepEqual([r.x1, r.y1], project(cam, 100, 0));
    const g = frameRectsPx({ lon0: 0, lat0: 0, degPerPx: 0.5, w: 800, h: 600, flat: false }, GLOBE);
    assert.equal(g.length, 1);
    assert.equal(g[0].x0, -Infinity);
    assert.equal(g[0].x1, Infinity);
  });
});

describe("整幅出图的取景（frameFitView / frameBoxPx）", () => {
  const camOf = (meta: Meta, w: number, h: number, pad: number): Camera => ({ ...frameFitView(meta, w, h, pad), w, h, flat: meta.worldModel === "flat" });
  it("平面、跨对跖线球面、满经跨三种图幅：取景后图幅恰好装进可见区、一条轴贴着留边", () => {
    for (const meta of [FLAT, DATELINE, GLOBE]) for (const [w, h] of [[1280, 700], [700, 1100]]) {
      const cam = camOf(meta, w, h, 16), b = frameBoxPx(cam, meta), eps = 1e-6;
      assert.ok(b.x0 >= 16 - eps && b.y0 >= 16 - eps && b.x1 <= w - 16 + eps && b.y1 <= h - 16 + eps, `${JSON.stringify(meta.bbox)} ${w}×${h}：${JSON.stringify(b)}`);
      assert.ok(Math.abs(b.x0 - 16) < 1e-6 || Math.abs(b.y0 - 16) < 1e-6, "两条轴都没贴着留边＝没取到最大");
      assert.ok(Math.abs((b.x0 + b.x1) / 2 - w / 2) < 1e-6 && Math.abs((b.y0 + b.y1) / 2 - h / 2) < 1e-6, "图幅不居中");
    }
  });
  it("frameRectsPx 那份是有限值时 frameBoxPx 取离视口中心最近的那份，与它相同", () => {
    const cam: Camera = { lon0: 50, lat0: 25, degPerPx: 0.2, w: 800, h: 600, flat: true };
    assert.deepEqual(frameBoxPx(cam, FLAT), frameRectsPx(cam, FLAT)[0]);
  });
});
