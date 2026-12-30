/* 行为意图测试：不对照黄金基准，而是把各模块"该是什么语义"直接写成断言
  （历法进退位、时段区间开闭、投影可逆、地形确定性等）——平价测试防漂移，这里防"两边一起错"。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { calOf, fmtDayTime, fmtMD, fmtT, fmtWhenRange, fmtYMD, fmtYear, fmtYearForm, fromT, monthLabel, monthsOf, parseYMD, parseYearForm, tacT, yearMonthOf, yearMonthT, yearSpanT, ymdOverflow } from "../src/core/calendar.ts";
import { COS_LAT_FLOOR, distKm, haversine, kmPerDeg, kmPerDegXY, lonCos, wrapLon } from "../src/core/geo.ts";
import { chaikin, chaikinOpen, convexHull, edgeLenKm, meander, pointInPoly, polylineKm, segIntersectsRect } from "../src/core/geometry.ts";
import { genHeightAt, genLandformOf, genSeaLevel, genTerrainAt, GEN_COAST_BAND, GEN_HILL, GEN_MOUNTAIN, GEN_SEED_MAX, seedTerrain } from "../src/core/terrain.ts";
import { activeAt, spanCrossed, evCurrentAt, evFutureAt, opVisibleAt, ownerAt, paintLayersAt, strategicExtent, yearRangeOf } from "../src/core/time.ts";
import { BASE_SLOPE_DEG, CONTOUR_HYST, CONTOUR_LEVELS, CONTOUR_PX, DH_MAX_M, SEABED_SLOPE_DEG, SHORE_E, baseElev, buildElevField, dhOf, coarseField, shrinkField, contourStats, contourStepFor, elevBilinear, elevFromGenH, elevSmooth, elevUnitM, heightStepM, quadSpline, upliftCells, upliftOn, waterSurface, type ElevField } from "../src/core/elev.ts";
import { waterMask } from "../src/core/waters.ts";
import { STRAT_GRID_MAX, autoGridN, buildGridCells, gridGeom, gridStepDeg, roadCellSet, stampRect, type Grid } from "../src/core/grid.ts";
import { erodeBasis, erodeGate, erodeInput, erodeMode } from "../src/core/erode.ts";
import { peakTable, pickPeaks, waterSpots, type PickOpts } from "../src/core/spots.ts";
import { handleRouteMsg } from "../src/worker/routeProto.ts";
import type { ElevField as SpotField } from "../src/core/elev.ts";
import { BRUSH_NOTCHES, brushActualKm, brushDabStepDeg, brushNominalKm, brushRadiusCells, brushStepDeg, fmtBrushKm, interpolatePath } from "../src/core/brush.ts";
import { ELEV, MZ_MAX, NO_WATER, RANK_KM_PX, WATER_EPS } from "../src/core/constants.ts";
import { ZOOM_CELL_PX, clampView, minDegPerPx, minDppFor, project, projectSeq, unproject, type Camera } from "../src/core/projection.ts";
import { TILE_MAX_X } from "../src/core/tiles.ts";
import { esc, errText, fmtKm, hexA, newId, parseKV, safeName } from "../src/core/util.ts";
import { ALL_KINDS, ARM_OPT_KINDS, EDGE_STYLE, EYE_M, EYE_M_KIND, EYE_M_NODE, FIRE_DIRECT_KIND, LEGACY_KIND, MODERN_KINDS, NODE_CATS, NODE_CAT_ORDER, NODE_STYLE, NODE_TMPL, NODE_TYPES, TERRAIN, TERRAIN_ORDER, UNIT_KINDS, armOptional, certaintyStyle, flattenTerrain, isValidTerrain, nodeCatOf, parseComposite, terrainProps } from "../src/core/constants.ts";
import { fmtStrength, nodeEyeM, parseStrength, rangeDirect, setUnitPoint, unitAltAt, unitFireDirect, unitInheritedAt, unitLegs, unitMoraleAt, unitPos, unitSpeedAt, unitStrengthAt } from "../src/core/units.ts";
import { astar, computeRoute } from "../src/core/route.ts";
import { drawEdges, RIVER_FAR_KM, RIVER_FAR_PX, RIVER_HEAD_PX, RIVER_MIN_PX, riverFloorPx, riverHeads, riverNear, riverShape, riverTaper, riverWpx, wallTeeth } from "../src/render/edges.ts";
import { RIVER_WATER_PX, riverGeom, riverSet, riverThr } from "../src/render/rivers.ts";
import { facingHandlePx, pickFacingHandle, spotArrow } from "../src/render/units.ts";
import { layoutUnits, unitSpots } from "../src/render/unitlayout.ts";
import { changedBox, coastInk, planTile, sameGeom, shoreAt, tileCovers, unionBB, wrapCopies } from "../src/render/terrainCPU.ts";
import { drawFactions, type LoopBudget } from "../src/render/factions.ts";
import { blankWorld, clampWorldBBox, countsOf, normalizeWorld, sampleWorld, SAMPLE_WORLDS, WORLD_KM_PER_DEG, WORLD_RADIUS_KM } from "../src/core/world.ts";
import { BAKE_CAP, blankTacticalWorld, createTacticalWorld, TAC_DIA_KM, TPL_DIA_MAX_KM } from "../src/core/tactical.ts";
import { reliefSeedOf } from "../src/core/relief.ts";
import { MAX_RUN_DIM, eachPaintCenter, paintCellSet, paintCount, paintDims, paintStep, resamplePaintRuns, runsDims, territoryLoops } from "../src/core/territory.ts";
import { layerOn, nodesInBox, pickEdge, pickNode, pinnedStackH } from "../src/render/overlay.ts";
import { DECOR_CAP, decorSizePx, drawDecor, pickDecor } from "../src/render/decor.ts";
import { legendItems } from "../src/render/legend.ts";
import { CLIM_STOPS, ELEV_RAMP, FOREST_CANOPY, FX, MICRO_F0, NOISE, NRM0, SNOW_LAT_M, climLook, climRampColor, climRampGLSL, beachK, decoGate, exagFor, marshGate, materialFor, materialTable, octaveGate, paperOf, tacOf, rampColor, rampGLSL, blendSharp, shoreElev, shoreGLSL, SHADE_LIGHT, shadeGain, slopeKOf, snowEOf, snowLatGLSL, snowLatM, snowSpec } from "../src/render/material.ts";
import { terrainOpts, contourStepOf } from "../src/render/renderer.ts";
import { CLIMATE, CLIMATE_ORDER, allComposites, canonComposite } from "../src/core/constants.ts";
import { poolInsert } from "../src/app/stamps.ts";
import type { Edge, HeightOverride, Meta, TerrainOverride, World, WorldNode } from "../src/core/types.ts";
import { validateWorld } from "../src/core/validate.ts";
import { existsSync, readFileSync } from "node:fs";

const close = (a: number, b: number, digits = 9) =>
  assert.ok(Math.abs(a - b) < 10 ** -digits, `${a} ≈ ${b} (±1e-${digits})`);

describe("历法", () => {
  const cal = calOf();       // 默认 12 月 × 30 日
  it("默认历法 360 日/年", () => assert.strictEqual(cal.dpy, 360));
  it("日戳往返：任意年月日 → T → 同一年月日", () => {
    for (const [y, m, d] of [[0, 1, 1], [3107, 3, 7], [3107, 12, 30], [1, 6, 15]] as const)
      assert.deepStrictEqual(fromT(cal, tacT(cal, y, m, d)), { y, m, d });
  });
  it("月日文本 fmtMD：两轨同式「3月7日」，配了月名走月名", () => {
    assert.strictEqual(fmtMD(cal, 3, 7), "3月7日");
    assert.strictEqual(fmtMD(cal, 12, 30), "12月30日");
    assert.strictEqual(fmtMD(calOf({ kind: "earth" }), 7, 1), "7月1日");
    assert.strictEqual(fmtMD(calOf({ months: 3, dpm: 10, monthNames: ["霜月"] }), 1, 3), "霜月3日");
  });
  it("fmtT 日期格式", () => assert.strictEqual(fmtT(cal, tacT(cal, 3107, 3, 7)), "SE3107·3月7日"));
  it("parseYMD 多格式，仅年=正月初一，非法→null", () => {
    const T = tacT(cal, 3107, 3, 7);
    assert.strictEqual(parseYMD(cal, "3107-3-7"), T);
    assert.strictEqual(parseYMD(cal, "3107年3月7日"), T);
    assert.strictEqual(parseYMD(cal, "3107.3.7"), T);
    assert.strictEqual(parseYMD(cal, "3107"), tacT(cal, 3107, 1, 1));
    assert.strictEqual(parseYMD(cal, ""), null);
    assert.strictEqual(parseYMD(cal, "abc"), null);
    assert.strictEqual(parseYMD(cal, null), null);
  });
  it("ymdOverflow：月/日越界只回执不拦截（parseYMD 的进位语义被黄金基准锁定，不能动）", () => {
    // 未越界/未显式给月日 → 不报（「3107」＝正月初一是简写不是错）
    for (const s of ["3107-3-7", "3107", "3107-3", "3107.3.7", "3107年3月7日", "3-7", "99-1-1日", "abc", ""])
      assert.strictEqual(ymdOverflow(cal, s), null, `不该报越界：${JSON.stringify(s)}`);
    // 越界 → 回执归一后的显示串（正是 parseYMD 静默进位到的那个值）
    assert.strictEqual(ymdOverflow(cal, "3107-13-1"), "3108-1-1");
    assert.strictEqual(ymdOverflow(cal, "3107-3-31"), "3107-4-1");
    assert.strictEqual(ymdOverflow(cal, "3107-99-99"), "3115-6-9", "差出 8 年，正是要说出来的那种");
    assert.strictEqual(ymdOverflow(cal, "3107-0-0"), "3107-1-1", "0 月 0 日按 tacT 的 max(1,·) 归一");
    assert.strictEqual(ymdOverflow(cal, "3107-13-1 12:00"), "3108-1-1 12:00", "时刻随回执带出");
    // 回执与 parseYMD 同源：报什么就真存什么
    for (const s of ["3107-13-1", "3107-99-99", "3107-0-0"])
      assert.strictEqual(ymdOverflow(cal, s), fmtYMD(cal, parseYMD(cal, s)!));
    // 公历按真实月长（闰年规则生效），1582 儒略/格里空档同样回执
    const E = calOf({ kind: "earth" });
    assert.strictEqual(ymdOverflow(E, "1815-6-18"), null);
    assert.strictEqual(ymdOverflow(E, "1815-2-30"), "1815-3-2");
    assert.strictEqual(ymdOverflow(E, "2000-2-29"), null, "闰年 2/29 合法");
    assert.strictEqual(ymdOverflow(E, "1900-2-29"), "1900-3-1", "1900 非闰年");
    assert.strictEqual(ymdOverflow(E, "1582-10-10"), "1582-10-20", "历史空档：那几天现实中不存在");
    assert.strictEqual(ymdOverflow(E, "1815-6-18 25:00"), null, "时刻越界已由 parseYMD 判 null，不重复报");
    // ⚠ 这一条锁的是「为什么不能在 core 拒绝越界」：golden 第 1 组就是 10 月历且样本含 3107-12-30
    const T10 = calOf({ months: 10, dpm: 36 });
    assert.strictEqual(ymdOverflow(T10, "3107-12-30"), "3108-2-30");
    assert.strictEqual(ymdOverflow(T10, "3107-10-36"), null, "该历法下 10 月 36 日是合法的");
  });
  it("自定义历法：10 月 × 36 日", () => {
    const c = calOf({ months: 10, dpm: 36 });
    assert.strictEqual(c.dpy, 360);
    assert.strictEqual(tacT(c, 1, 2, 1), 360 + 36);
  });
});

describe("历法·真实地球（earth：日戳=JDN，儒略≤1582-10-04/格里≥10-15，天文纪年）", () => {
  const E = calOf({ kind: "earth" });
  it("锚点：G2000-01-01=2451545、切换两侧相邻（2299160/2299161）", () => {
    assert.strictEqual(tacT(E, 2000, 1, 1), 2451545);
    assert.strictEqual(tacT(E, 1582, 10, 15), 2299161);
    assert.strictEqual(tacT(E, 1582, 10, 4), 2299160);
    assert.strictEqual(tacT(E, 1582, 10, 15), tacT(E, 1582, 10, 4) + 1);
  });
  it("战役锚点：前216-08-02(儒略)=1642743、1363-08-30=2219135、1815-06-18=2384143、1863-07-01=2401688", () => {
    assert.strictEqual(tacT(E, -215, 8, 2), 1642743);   // 坎尼：前216 → 天文纪年 -215
    assert.strictEqual(tacT(E, 1363, 8, 30), 2219135);  // 鄱阳湖（儒略）
    assert.strictEqual(tacT(E, 1815, 6, 18), 2384143);  // 滑铁卢（格里）
    assert.strictEqual(tacT(E, 1863, 7, 1), 2401688);   // 葛底斯堡
  });
  it("往返：闰年边界/月末/公元前全部复原", () => {
    for (const [y, m, d] of [[2000, 2, 29], [1600, 2, 29], [2000, 12, 31], [1815, 6, 18],
                             [-215, 8, 2], [0, 2, 29], [-44, 3, 15], [1582, 10, 4], [1582, 10, 15], [1, 1, 1]] as const)
      assert.deepStrictEqual(fromT(E, tacT(E, y, m, d)), { y, m, d });
  });
  it("闰年规则：格里 1900 非闰(2-29→3-1)、儒略/格里 0 年皆闰", () => {
    assert.deepStrictEqual(fromT(E, tacT(E, 1900, 2, 29)), { y: 1900, m: 3, d: 1 });
    assert.deepStrictEqual(fromT(E, tacT(E, 0, 2, 29)), { y: 0, m: 2, d: 29 });   // 0=前1年，儒略闰
  });
  it("切换空洞：儒略纪日 1582-10-05..14 落到同一物理日（=格里 10-15..24）", () => {
    assert.deepStrictEqual(fromT(E, tacT(E, 1582, 10, 5)), { y: 1582, m: 10, d: 15 });
    assert.deepStrictEqual(fromT(E, tacT(E, 1582, 10, 10)), { y: 1582, m: 10, d: 20 });
  });
  it("parse/fmt：「前N」与时刻 HH:MM", () => {
    assert.strictEqual(parseYMD(E, "前216-8-2"), 1642743);
    assert.strictEqual(parseYMD(E, "前216年8月2日"), 1642743);
    assert.strictEqual(parseYMD(E, "-215-8-2"), 1642743);
    assert.strictEqual(parseYMD(E, "1815-6-18 13:30"), 2384143 + (13 * 60 + 30) / 1440);
    assert.strictEqual(parseYMD(E, "1815-6-18 25:00"), null);
    assert.strictEqual(fmtT(E, 1642743), "公元前216年8月2日");
    assert.strictEqual(fmtT(E, 2384143 + 13.5 / 24), "1815年6月18日 13:30");
    assert.strictEqual(fmtYMD(E, 1642743), "前216-8-2");
    assert.strictEqual(fmtYMD(E, 2384143 + 13.5 / 24), "1815-6-18 13:30");
    assert.strictEqual(parseYMD(E, fmtYMD(E, 2384143 + 13.5 / 24)), 2384143 + 13.5 / 24);   // 表单互逆
  });
  it("纪年助手：fmtYear/fmtYearForm/parseYearForm 双轨", () => {
    assert.strictEqual(fmtYear(E, 1863), "公元1863");
    assert.strictEqual(fmtYear(E, -215), "公元前216");
    assert.strictEqual(fmtYearForm(E, -215), "前216");
    assert.strictEqual(parseYearForm(E, "前216"), -215);
    assert.strictEqual(parseYearForm(E, "-215"), -215);
    assert.strictEqual(parseYearForm(E, "1863"), 1863);
    assert.strictEqual(parseYearForm(E, "16世纪"), null);
    const C = calOf();
    assert.strictEqual(fmtYear(C, 3107), "SE3107");
    assert.strictEqual(fmtYear(C, 3107, true), "SE 3107");
    assert.strictEqual(fmtYear(calOf({ era: "天启" }), 88), "天启88");
    assert.strictEqual(parseYearForm(C, "3107.5"), 3107.5);   // custom 收小数年
    for (const s of ["3107-6-18", "3107年6月18日", "3107 abc"]) assert.strictEqual(parseYearForm(C, s), null, `${s}：不许只读开头那截数`);
    assert.deepStrictEqual([parseYearForm(C, "3107年"), parseYearForm(E, "1863年"), parseYearForm(C, "前204"), parseYearForm(C, "-203")], [3107, 1863, -203, -203]);
    assert.strictEqual(parseYearForm(C, ""), null);
  });
  /* 战略图月粒度（2026-07-31）：年份取小数＝年 + (月-1)/月数。锁三件事——往返一致、
     整年输出逐字不变（黄金基准）、**不落月格的任意小数年原样保全**（parseFloat 是 custom 的历史现状，
     被月吸附即静默改值）。 */
  it("战略图月粒度：年-月 往返、整年逐字不变、任意小数年原样保全", () => {
    const C = calOf(), E = calOf({ kind: "earth" });
    assert.strictEqual(monthsOf(C), 12);
    assert.strictEqual(monthsOf(calOf({ months: 10, dpm: 36 })), 10, "custom 随历法配置");
    const march = yearMonthT(C, 3107, 3);
    assert.strictEqual(march, 3107 + 2 / 12);
    assert.deepStrictEqual(yearMonthOf(C, march), { y: 3107, m: 3 });
    assert.strictEqual(fmtYear(C, march), "SE3107·3月");
    assert.strictEqual(fmtYear(C, march, true), "SE 3107·3月");
    assert.strictEqual(fmtYearForm(C, march), "3107-3");
    assert.strictEqual(parseYearForm(C, "3107-3"), march);
    assert.strictEqual(parseYearForm(C, fmtYearForm(C, march)), march, "表单互逆");
    /* 公元前（天文纪年）：-215 年 8 月＝-214.4167，floor 仍取回 -215 */
    const bc8 = yearMonthT(E, -215, 8);
    assert.deepStrictEqual(yearMonthOf(E, bc8), { y: -215, m: 8 });
    assert.strictEqual(fmtYear(E, bc8), "公元前216年8月");
    assert.strictEqual(fmtYearForm(E, bc8), "前216-8");
    assert.strictEqual(parseYearForm(E, "前216-8"), bc8);
    assert.strictEqual(parseYearForm(E, "1863-7"), 1863.5);
    assert.strictEqual(fmtYear(E, 1863.5), "公元1863年7月");
    // 整年＝旧输出逐字不变
    assert.strictEqual(fmtYear(C, 3107), "SE3107");
    assert.strictEqual(fmtYearForm(C, 3107), "3107");
    assert.strictEqual(fmtYear(E, -215), "公元前216");
    // ⚠ 不落月格的小数年：显示与回填都原样，不吸附到最近的月
    assert.strictEqual(fmtYear(C, 3107.3), "SE3107.3");
    assert.strictEqual(fmtYearForm(C, 3107.3), "3107.3");
    assert.strictEqual(parseYearForm(C, "3107.5"), 3107.5, "小数点不是年月分隔符");
    // 越界月＝解析不出（不静默进位到次年）
    assert.strictEqual(parseYearForm(C, "3107-13"), null);
    assert.strictEqual(parseYearForm(calOf({ months: 10, dpm: 36 }), "3107-11"), null);
  });
  it("yearSpanT：带月的小数年＝该月首日起一年（earth / 不等长月不落错日、不带时分）", () => {
    assert.deepStrictEqual(yearSpanT(E, yearMonthT(E, 1815, 6)), [tacT(E, 1815, 6, 1), tacT(E, 1816, 6, 1) - 1]);
    const U = calOf({ monthLens: [10, 20, 30] } as never);
    assert.ok(U.off, "不等长月走前缀和路径");
    assert.deepStrictEqual(yearSpanT(U, yearMonthT(U, 1, 2)), [tacT(U, 1, 2, 1), tacT(U, 2, 2, 1) - 1]);
    assert.deepStrictEqual(fromT(U, yearSpanT(U, yearMonthT(U, 1, 2))[0]), { y: 1, m: 2, d: 1 });
    const C = calOf();
    assert.deepStrictEqual(yearSpanT(C, yearMonthT(C, 3107, 6)), [3107 * 360 + 150, 3108 * 360 + 149], "等长月与旧 y*dpy 式同值");
    assert.deepStrictEqual(yearSpanT(E, yearMonthT(E, -215, 7)), [tacT(E, -215, 7, 1), tacT(E, -214, 7, 1) - 1], "公元前同规");
  });
  it("yearSpanT：custom 与旧 y*dpy 一致；earth=当年 JDN 闭区间", () => {
    assert.deepStrictEqual(yearSpanT(calOf(), 3107), [3107 * 360, 3108 * 360 - 1]);
    assert.deepStrictEqual(yearSpanT(E, 1863), [tacT(E, 1863, 1, 1), tacT(E, 1864, 1, 1) - 1]);
    assert.strictEqual(yearSpanT(E, 1863)[1] - yearSpanT(E, 1863)[0] + 1, 365);   // 1863 平年
    assert.strictEqual(yearSpanT(E, 1864)[1] - yearSpanT(E, 1864)[0] + 1, 366);   // 1864 闰年
  });
  it("yearRangeOf：earth 战术图默认范围=当年 JDN 跨度，出界回下限", () => {
    const w = { meta: { mapKind: "tactical", battleYear: 1863, calendar: { kind: "earth" } },
      nodes: [], factions: [], edges: [], decor: [], terrainOverrides: [], units: [] } as unknown as World;
    const r = yearRangeOf(w, 0);
    assert.strictEqual(r.min, tacT(E, 1863, 1, 1));
    assert.strictEqual(r.max, tacT(E, 1864, 1, 1) - 1);
    assert.strictEqual(r.year, r.min);
  });
});

describe("历法·日内时刻（小数日戳：0=零时；一律「时:分」，进制由历法给）", () => {
  const C = calOf();
  it("custom fmtT/parse：整日无时刻后缀（旧输出不变），小数带时刻且互逆", () => {
    const T = tacT(C, 3107, 3, 7);
    assert.strictEqual(fmtT(C, T), "SE3107·3月7日");
    assert.strictEqual(fmtT(C, T + 0.5), "SE3107·3月7日 12:00");
    assert.strictEqual(parseYMD(C, "3107-3-7 12:00"), T + 0.5);
    assert.strictEqual(parseYMD(C, "3107-3-7 12:30"), T + 0.5 + 30 / 1440);
    assert.strictEqual(parseYMD(C, fmtYMD(C, T + 0.5)), T + 0.5);   // 表单互逆
  });
});

describe("高程场（buildElevField：起伏+涂改+标定）", () => {
  const MP = { worldModel: "sphere" as const, terrain: "plain" as const, gridN: 4,   // 4 列＝1°/格（历史默认；密度自 2026-08-12 改自动，夹具写死以免测的东西被密度带偏）
    bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } };
  it("全关=逐格 ELEV[类型]（旧渲染逐位不变）", () => {
    const g = buildGridCells(MP, [], 0);
    const f = buildElevField(MP, undefined, g, 0);
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++)
      assert.strictEqual(f[r * g.cols + c], Math.fround(ELEV[flattenTerrain(g.cells[r][c])]));   // cells 存复合、flatten 回旧类查 ELEV；Float32 存储精度
  });
  it("relief：确定性、同类型格间起伏、水域恒平（＝基底）、陆地不破基底地板", () => {
    const M = { worldModel: "sphere" as const, terrain: "sample" as const, genSeed: 7, relief: 1,
      bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } };
    const g = buildGridCells(M, [], 3107);
    const f1 = buildElevField(M, undefined, g, 3107), f2 = buildElevField(M, undefined, g, 3107);
    assert.deepStrictEqual([...f1], [...f2], "同种子确定性");
    const base = baseElev(M, g);
    const mts: number[] = [];
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
      const i = r * g.cols + c;
      if (g.cells[r][c] === "water") { assert.strictEqual(f1[i], base[i], "水域恒平＝基底（岸边 SHORE_E 起按海床坡变深）"); assert.ok(f1[i] <= Math.fround(SHORE_E)); }
      else {   // 地板随基底收敛：min(0.10, 自身基底)——沿海/沼泽的低地设计不被起伏钳抬。
        // 场存 Float32：地板同过 fround 再比（fround 单调 ⇒ 数学严格，无需容差；0.06 恰向下舍）
        assert.ok(f1[i] >= Math.fround(Math.min(0.1, base[i])), "陆地不破基底地板");
        if (g.cells[r][c] === "mountain") mts.push(f1[i]);
      }
    }
    assert.ok(new Set(mts.map(v => v.toFixed(4))).size > 5, "山与山高度不同");
  });
  it("高程涂改：单格加性、粗块盖章、时段过滤、下切照涂", () => {
    const g = buildGridCells(MP, [], 3107);
    const f = buildElevField(MP, [
      { lon: 101.5, lat: 31.5, dh: 0.3 }, { lon: 101.5, lat: 31.5, dh: 0.1 },   // 同格两章相加
      { lon: 103, lat: 33, dh: 0.2, step: 2 },                                   // 粗块铺 2°
      { lon: 100.5, lat: 30.5, dh: 0.5, since: 3200 },                           // 未生效
      { lon: 100.5, lat: 33.5, dh: -0.5 }                                        // 下切：不挨水，照涂到海面以下
    ], g, 3107);
    const at = (lon: number, lat: number) => f[Math.floor((lat - 30) / g.step) * g.cols + Math.floor((lon - 100) / g.step)];
    close(at(101.5, 31.5), 0.16 + 0.4, 6);
    close(at(102.5, 32.5), 0.16 + 0.2, 6);
    close(at(103.5, 33.5), 0.16 + 0.2, 6);
    close(at(100.5, 30.5), 0.16, 6);   // 时段外涂改不生效（Float32 容差）
    close(at(100.5, 33.5), 0.16 - 0.5, 6);
  });
  it("钳制地板随类型收敛：开特性不动未涂改的沿海/沼泽低地；往下涂的格不受类型地板管", () => {
    const tov = [{ lon: 100.5, lat: 30.5, t: "coast" }, { lon: 101.5, lat: 31.5, t: "plain/marsh" }];
    const g = buildGridCells(MP, tov, 3107);
    const at = (f: Float32Array, lon: number, lat: number) => f[Math.floor((lat - 30) / g.step) * g.cols + Math.floor((lon - 100) / g.step)];
    // 别处涂一笔高程 → 钳制通道启动：未涂改的沿海/沼泽保持基础值（原 bug：被全图统一抬到 0.10）
    const f = buildElevField(MP, [{ lon: 103.5, lat: 33.5, dh: 0.2 }], g, 3107);
    assert.strictEqual(at(f, 100.5, 30.5), Math.fround(ELEV.coast), "沿海 0.06 不动");
    assert.strictEqual(at(f, 101.5, 31.5), Math.fround(ELEV.marsh), "沼泽 0.03 不动");
    // 沿海下切 0.5：类型地板随涂改一起下移（这张图没有水，那一格成了海面以下的干地）
    const f2 = buildElevField(MP, [{ lon: 100.5, lat: 30.5, dh: -0.5 }], g, 3107);
    close(at(f2, 100.5, 30.5), ELEV.coast - 0.5, 6);
  });
  it("连续基底 baseElev（2026-09-02）：纯平原全图＝ELEV.plain；同一 Grid 实例按引用记忆", () => {
    const g = buildGridCells(MP, [], 0), b = baseElev(MP, g);
    for (const v of b) assert.strictEqual(v, Math.fround(ELEV.plain));
    assert.strictEqual(baseElev(MP, g), b);
  });
  it("基底+起伏按 Grid 记忆（2026-09-21）：复用实例逐笔涂改与新建实例逐位同；返回的场是新数组、水域掩码同一份", () => {
    const M = { worldModel: "sphere" as const, terrain: "sample" as const, genSeed: 7, relief: 0.8,
      bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } };
    const hov1 = [{ lon: 100.5, lat: 30.5, dh: 0.3 }], hov2 = [...hov1, { lon: 90.5, lat: 40.5, dh: -0.2 }];
    const g = buildGridCells(M, [], 3107);
    const f0 = buildElevField(M, undefined, g, 3107), f1 = buildElevField(M, hov1, g, 3107), f2 = buildElevField(M, hov2, g, 3107);
    assert.notStrictEqual(f1, f0, "每次调用都是新数组（调用方可持有可改）");
    f1.fill(0);   // 改了调用方手里那份，记忆不受影响
    assert.deepStrictEqual(buildElevField(M, hov2, g, 3107), f2);
    assert.deepStrictEqual(f2, buildElevField(M, hov2, buildGridCells(M, [], 3107), 3107), "复用实例（记忆命中）与新建实例逐位同");
    assert.deepStrictEqual(buildElevField(M, undefined, g, 3107), f0);
    const wm = waterMask(g);
    assert.strictEqual(waterMask(g), wm, "水域掩码按 Grid 记忆");
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++)
      assert.strictEqual(wm[r * g.cols + c], terrainProps(g.cells[r][c]).lf === "water" ? 1 : 0);
  });
  it("连续基底：类型台阶展成山前带——相邻格高差不超山前坡、块心按距离抬升、远处到达类型值", () => {
    // 22 km 平面战场、100 m 格；中央涂 3 km 见方的山地块（半宽 15 格 < 到全高所需的 55 格＝矮山）
    const T: Meta = { worldModel: "flat", kmPerDeg: 100, mapKind: "tactical", terrain: "plain",
      bbox: { lonMin: 0, lonMax: 0.22, latMin: 0, latMax: 0.22 }, gridN: 220 };
    const ov: { lon: number; lat: number; t: string }[] = [];
    for (let i = 0; i < 30; i++) for (let j = 0; j < 30; j++) ov.push({ lon: 0.095 + 0.001 * (i + 0.5), lat: 0.095 + 0.001 * (j + 0.5), t: "mountain" });
    const g = buildGridCells(T, ov, 0), b = baseElev(T, g);
    assert.strictEqual(g.step, 0.001);
    const cap = Math.tan(BASE_SLOPE_DEG * Math.PI / 180) * 1000 / 2000 * 0.1;   // 每格（100 m）允许的最大高差
    let mx = 0;
    for (let r = 0; r < g.rows; r++) for (let c = 1; c < g.cols; c++) mx = Math.max(mx, Math.abs(b[r * g.cols + c] - b[r * g.cols + c - 1]));
    assert.ok(mx <= cap + 1e-6, `相邻格高差 ${mx} 不超山前坡每格 ${cap}`);
    const at = (r: number, c: number) => b[r * g.cols + c];
    assert.ok(at(110, 110) > ELEV.plain + cap * 8 && at(110, 110) < ELEV.mountain * 0.6,
      `块心 ${at(110, 110)}：3 km 见方的山地块到不了全高（山前带 ${(0.74 / (cap / 0.1)).toFixed(1)} km ≫ 半宽 1.5 km）`);
    assert.strictEqual(at(5, 5), Math.fround(ELEV.plain), "远处平原不受影响");
    /* 无折角之约：包络单独作用时块缘是一道折角（二阶差恰＝每格坡上限 cap），模糊后摊到整个核宽上。
       这条正是「同心圆蛋糕」外圈的判据——只测折角，平顶归起伏模型治。 */
    let mxD2 = 0;
    for (let c = 100; c < 180; c++) mxD2 = Math.max(mxD2, Math.abs(at(110, c - 1) - 2 * at(110, c) + at(110, c + 1)));
    assert.ok(mxD2 < cap / 3, `块缘折角须被磨开：二阶差峰值 ${mxD2} 应远小于每格坡上限 ${cap}`);
  });
  it("连续基底：海床自岸边 SHORE_E 起按海床坡变深、地板 ELEV.water；岸格从 0 起按山前坡抬升", () => {
    const T: Meta = { worldModel: "flat", kmPerDeg: 100, mapKind: "tactical", terrain: "plain",
      bbox: { lonMin: 0, lonMax: 0.22, latMin: 0, latMax: 0.22 }, gridN: 220 };
    const ov: { lon: number; lat: number; t: string }[] = [];
    for (let i = 0; i < 220; i++) for (let j = 0; j < 140; j++) ov.push({ lon: 0.001 * (i + 0.5), lat: 0.001 * (j + 0.5), t: "water" });   // 南 14 km 是海
    const g = buildGridCells(T, ov, 0), b = baseElev(T, g);
    const at = (r: number) => b[r * g.cols + 110];
    assert.ok(at(139) <= Math.fround(SHORE_E) && at(139) > SHORE_E - 0.01, "岸边水格 ≈ SHORE_E");
    assert.ok(at(50) < at(120) && at(120) < at(139), "离岸越远越深");
    const gSea = Math.tan(SEABED_SLOPE_DEG * Math.PI / 180) * 1000 / 2000;
    close(at(138) - at(139), -gSea * 0.1, 4);
    close(at(100), SHORE_E - gSea * 4.0, 3);                              // 离岸 4 km：按海床坡算
    assert.strictEqual(at(0), Math.fround(ELEV.water), "离岸 14 km 到达地板（3° 海床 12.2 km 见底）");
    const gLand = Math.tan(BASE_SLOPE_DEG * Math.PI / 180) * 1000 / 2000;
    assert.ok(at(140) <= gLand * 0.1 + 1e-6 && at(140) >= 0, "岸格从 0 起按山前坡抬升（补包络把模糊抬起的岸线压回）");
    assert.strictEqual(at(219), Math.fround(ELEV.plain), "离岸远的平原＝类型值");
  });
  it("连续基底：auto 模式取生成器连续高程（分类不动）——水 ≤ SHORE_E、陆 ≥ 0、地貌带间均值单调", () => {
    const A: Meta = { worldModel: "flat", kmPerDeg: 111.19, mapKind: "tactical", terrain: "auto", genSeed: 12345, genStyle: "continent",
      bbox: { lonMin: 113.4302, lonMax: 113.9698, latMin: 37.6302, latMax: 38.1698 }, gridN: 600 };
    const g = buildGridCells(A, [], 0), b = baseElev(A, g);
    const sum: Record<string, [number, number]> = {};
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
      const lf = terrainProps(g.cells[r][c]).lf, v = b[r * g.cols + c];
      if (lf === "water") assert.ok(v <= Math.fround(SHORE_E) && v >= Math.fround(ELEV.water), `水格 ${v}`);
      else assert.ok(v >= 0 && v <= 1.06 + 1e-6, `陆格 ${v}`);
      const s = sum[lf] ||= [0, 0]; s[0] += v; s[1]++;
    }
    const mean = (k: string) => sum[k][0] / sum[k][1];
    assert.ok(sum.mountain[1] > 1000 && sum.hill[1] > 1000 && sum.plain[1] > 1000, "夹具须三类齐备");
    assert.ok(mean("plain") < mean("hill") && mean("hill") < mean("mountain"), `带间均值单调：${mean("plain")} ${mean("hill")} ${mean("mountain")}`);
    assert.ok(mean("mountain") > 0.65 && mean("mountain") < 1.1, `山地带均值落回类型值量级：${mean("mountain")}`);
  });
  /* —— 内陆湖水面（2026-09-07）：湖不再沉到海平面，岸边不再塌出一圈沙色光环 —— */
  const LAKE_T: Meta = { worldModel: "flat", kmPerDeg: 100, mapKind: "tactical", terrain: "plain",
    bbox: { lonMin: 0, lonMax: 0.22, latMin: 0, latMax: 0.22 }, gridN: 220 };
  const cellOv = (r: number, c: number, t: string) => ({ lon: 0.001 * (c + 0.5), lat: 0.001 * (r + 0.5), t });
  it("内陆湖水面：湖面取岸线最低陆地高程、湖床自水面向下、岸格不塌向海平面", () => {
    const ov = [];
    for (let r = 100; r <= 119; r++) for (let c = 100; c <= 119; c++) ov.push(cellOv(r, c, "water"));   // 2 km 见方的湖
    for (let c = 99; c <= 120; c++) { if (c !== 110) ov.push(cellOv(99, c, "hill")); ov.push(cellOv(120, c, "hill")); }
    for (let r = 100; r <= 119; r++) { ov.push(cellOv(r, 99, "hill")); ov.push(cellOv(r, 120, "hill")); }
    const g = buildGridCells(LAKE_T, ov, 0), b = baseElev(LAKE_T, g), ws = waterSurface(LAKE_T, g);
    const at = (f: Float32Array, r: number, c: number) => f[r * g.cols + c];
    const S = Math.fround(ELEV.plain);
    assert.strictEqual(at(ws, 110, 110), S, "湖面＝岸线唯一那格平原（其余岸格是丘陵 0.5，取最低者）");
    assert.ok(at(b, 110, 110) <= S + SHORE_E + 1e-6, "湖床自水面下切 SHORE_E 起");
    assert.ok(at(b, 110, 110) < at(b, 101, 110), "离岸越远越深");
    assert.ok(at(b, 110, 110) >= S - 0.35 - 1e-6, "湖床地板＝水面下 0.35");
    assert.ok(at(b, 99, 110) >= S - 1e-6, `岸格 ${at(b, 99, 110)} 不许塌到海平面（沙色光环之根）`);
    assert.ok(at(b, 95, 110) > S - 0.02, "湖外几格仍在湖面高度上下（旧式恒被拉向 0）");
  });
  it("内陆湖水面：陆格取相邻水体水面、只晕开一格、两湖之间取低的那个；海（连通图幅边）恒 0", () => {
    const ov = [cellOv(60, 60, "water"), cellOv(60, 62, "water"),
      cellOv(60, 61, "mountain"), cellOv(59, 62, "mountain"), cellOv(61, 62, "mountain"), cellOv(60, 63, "mountain")];
    const g = buildGridCells(LAKE_T, ov, 0), ws = waterSurface(LAKE_T, g);
    const at = (r: number, c: number) => ws[r * g.cols + c];
    assert.strictEqual(at(60, 60), Math.fround(ELEV.plain), "平原围着的湖");
    assert.strictEqual(at(60, 62), Math.fround(ELEV.mountain), "山地围着的湖");
    assert.strictEqual(at(60, 61), Math.fround(ELEV.plain), "夹在两湖之间的陆格取低的那个（取高的会把它淹掉）");
    assert.strictEqual(at(60, 58), 0, "离水两格＝海平面（晕开只一格）");
    // 海：南半整片水连通图幅边
    const sea = [];
    for (let r = 0; r < 140; r++) for (let c = 0; c < 220; c++) sea.push(cellOv(r, c, "water"));
    const gs = buildGridCells(LAKE_T, sea, 0), wss = waterSurface(LAKE_T, gs);
    for (const v of wss) assert.strictEqual(v, 0, "海图逐格水面 0＝旧式判据逐位不变");
  });
  it("内陆湖水面：被图幅切开的水体缺省算海，meta.outside=\"land\" 时按湖算（与图幅外底色同一判据）", () => {
    const ov = [];
    for (let r = 0; r <= 9; r++) for (let c = 100; c <= 119; c++) ov.push(cellOv(r, c, "water"));   // 咬着南边框
    const g = buildGridCells(LAKE_T, ov, 0);
    assert.strictEqual(waterSurface(LAKE_T, g)[5 * g.cols + 110], 0, "缺省：碰到图幅边＝海");
    assert.ok(baseElev(LAKE_T, g)[5 * g.cols + 110] <= SHORE_E, "海按海床下切");
    const IN: Meta = { ...LAKE_T, outside: "land" };
    const g2 = buildGridCells(IN, ov, 0);   // ⚠ 基底按 Grid 实例记忆，换 meta 必须换 Grid
    const S = Math.fround(ELEV.plain);
    assert.strictEqual(waterSurface(IN, g2)[5 * g2.cols + 110], S, "声明图幅外是陆地＝同一片水按内陆湖定面");
    assert.ok(baseElev(IN, g2)[5 * g2.cols + 110] <= S + SHORE_E + 1e-6);
    assert.strictEqual(paperOf(IN), true, "图幅外铺纸色与水面判据同源");
    assert.strictEqual(paperOf({ mapKind: "tactical" }), true, "战术图恒铺纸色（旧行为）");
    assert.strictEqual(paperOf({}), false, "战略图缺省仍是深海");
    assert.strictEqual(paperOf({ outside: "land" }), true, "内陆战略图铺纸色");
    assert.strictEqual(tacOf({ outside: "land" }), false, "内陆战略图不画沼泽里的小水塘（两格半的塘在战略格上是十几公里的湖）");
    assert.strictEqual(tacOf(IN), true, "战术图恒画");
  });
  it("分层设色 ELEV_RAMP（2026-09-07 CMP-2）：绿到 800 m、褐到 2500 m、3600 m 近白；GL 与 CPU 同一张表", () => {
    const m = (meters: number) => rampColor(meters / 2000);   // 出厂标定 1 单位＝2000 m
    for (const h of [200, 400, 600, 750]) { const [r, g] = m(h); assert.ok(g > r, `${h} m 仍是绿主导（绿转褐曾早在 600 m）：${m(h)}`); }
    { const [r, g] = m(900); assert.ok(r > g, `900 m 起转黄褐：${m(900)}`); }
    for (const h of [1600, 2000, 2400]) { const [r, , b] = m(h); assert.ok(r - b > 40, `${h} m 仍是褐、不是灰（褐转灰曾早在 1640 m）：${m(h)}`); }
    assert.ok(Math.min(...m(3600)) >= 235 && Math.min(...m(5000)) >= 235, "3600 m 起近白顶满（原 3200 m 只到 206 灰）");
    let prev = -1;
    for (let h = 2500; h <= 4000; h += 50) { const l = m(h).reduce((a, b) => a + b); assert.ok(l >= prev, `2500 m 以上亮度单调不减（${h} m）`); prev = l; }
    for (let i = 1; i < ELEV_RAMP.length; i++) assert.ok(ELEV_RAMP[i][0] >= ELEV_RAMP[i - 1][0], "档位按高程升序（同高程＝台阶）");
    const g = rampGLSL();
    const segs = ELEV_RAMP.filter((s, i) => i > 0 && s[0] !== ELEV_RAMP[i - 1][0]).length;
    assert.strictEqual((g.match(/mix\(/g) || []).length, segs + 1, "GLSL 段数＝非退化档对数（同高程台阶不成段）加海平面到 180 m 一段");
    assert.ok(!/NaN|Infinity|undefined/.test(g) && g.includes("e<1.800000") && !g.includes("elevLow"), "GLSL 与表同一份数字，只有一条陆地色阶");
  });
  it("低地不按高程画滩色（2026-10-01 战略图，2026-11-14 起战术图同）：0–180 m 是绿色系、与 180 m 以上连续", () => {
    const s = (m: number) => rampColor(m / 2000);
    const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    for (const h of [-50, 0, 60, 120, 179]) { const [r, g, b] = s(h); assert.ok(g > r && g > b, `${h} m 绿主导：${s(h)}`); }
    assert.ok(d(s(179.9), s(180.1)) < 1, "180 m 处无台阶");
    for (let h = 0; h < 800; h += 20) assert.ok(d(s(h), s(h + 20)) < 8, `相邻 20 m 色差有上限（${h} m）`);
    assert.strictEqual(climLook({ mapKind: "tactical", climate: "tropical" })!.key, climLook({ climate: "tropical" })!.key, "气候色阶不分图种");
  });
  it("滩带是水边的浅色带（2026-11-15 作者定；只战术图）：带内、又在那片水的水面以上 180 m 之内＝满，带外、更高或沉在水面以下＝无", () => {
    assert.strictEqual(tacOf({}), false, "战略图（缺键）无滩带");
    assert.strictEqual(beachK(FX.beachFade, 0), 1, "带内、与水面齐平");
    assert.strictEqual(beachK(FX.beachW, FX.beachHi0), 1);
    assert.strictEqual(beachK(FX.beachW, FX.beachLo0), 1, "岸边的陆地可以略低于水面（水陆判据线在水面以下）");
    assert.strictEqual(beachK(0, 0), 0, "带的外沿");
    assert.strictEqual(beachK(-3, 0), 0, "带外");
    assert.strictEqual(beachK(FX.beachW, FX.beachHi1), 0, "高出水面 180 m");
    assert.strictEqual(beachK(FX.beachW, FX.beachLo1), 0, "沉在水面以下");
    let prev = Infinity;
    for (let m = FX.beachFade; m >= 0; m -= 0.1) { const k = beachK(m, 0.01); assert.ok(k <= prev + 1e-12, "越靠外沿越淡"); prev = k; }
    close(FX.beachHi1 * 2000, 180, 9);
    assert.ok(FX.beachW > FX.beachFade && FX.beachLakeW > FX.beachFade && FX.beachLo1 < FX.beachLo0 && FX.beachLo0 < 0 && FX.beachHi0 < FX.beachHi1);
  });
  it("elevFromGenH：分段线性、各地貌带端点与类型值对齐、海面侧 ≤ SHORE_E", () => {
    const M = { genStyle: "continent" as const }, sea = genSeaLevel(M);
    close(elevFromGenH(sea, M), 0, 12);
    close(elevFromGenH(sea + GEN_COAST_BAND, M), 0.06, 12);
    close(elevFromGenH(GEN_HILL, M), 0.26, 12);
    close(elevFromGenH(GEN_MOUNTAIN, M), 0.74, 12);
    close(elevFromGenH(1, M), 1.06, 12);
    assert.ok(elevFromGenH(sea - 1e-9, M) <= SHORE_E && elevFromGenH(sea - 1e-9, M) > SHORE_E - 1e-6);
    assert.strictEqual(elevFromGenH(0, M), -0.35);
    let prev = -1;
    for (let h = 0; h <= 1; h += 0.01) { const e = elevFromGenH(h, M); assert.ok(e >= prev); prev = e; }
  });
  it("标定：elevUnitM 缺省 2000；contourStepFor＝地板 > 至少四级上限 > 12 px 坡度下限，取 1-2-5 阶梯上 ≥ 下限的最小档、升档带迟滞", () => {
    assert.strictEqual(elevUnitM({}), 2000);
    assert.strictEqual(elevUnitM({ elevUnitM: 1500 }), 1500);
    assert.strictEqual(CONTOUR_PX, 12); assert.strictEqual(CONTOUR_LEVELS, 4); assert.strictEqual(CONTOUR_HYST, 1.15);
    const F = { worldModel: "flat", kmPerDeg: 100, elevUnitM: 1000 } as Meta;   // 0.001°/px＝100 m/px
    // 平原：下限 12×0.008×100=9.6 m 不及地板 → 10 m；稍陡（12 m）就是 ≥ 它的最小档 20
    assert.deepStrictEqual(contourStepFor(0.001, F, { slope75: 0.008, rangeM: 200 }), { m: 10, v: 0.01 });
    assert.deepStrictEqual(contourStepFor(0.001, F, { slope75: 0.01, rangeM: 200 }), { m: 20, v: 0.02 });
    // 取 ≥ 下限的最小档：下限恰 100 m → 100，120 m → 200——两侧各只有一套线系
    assert.deepStrictEqual(contourStepFor(0.001, F, { slope75: 1 / 12, rangeM: 1e5 }), { m: 100, v: 0.1 });
    assert.deepStrictEqual(contourStepFor(0.001, F, { slope75: 0.1, rangeM: 1e5 }), { m: 200, v: 0.2 });
    // 迟滞：正在细档 100 上时，下限 110 m（无迟滞该升 200）仍留 100，超过 115 m 才升；上一档不是它＝无迟滞
    assert.strictEqual(contourStepFor(0.001, F, { slope75: 0.0916, rangeM: 1e5 }, 100).m, 100);
    assert.strictEqual(contourStepFor(0.001, F, { slope75: 0.1, rangeM: 1e5 }, 100).m, 200);
    assert.strictEqual(contourStepFor(0.001, F, { slope75: 0.0916, rangeM: 1e5 }, 50).m, 200, "上一档不在候选里＝无迟滞");
    assert.strictEqual(contourStepFor(0.001, F, { slope75: 0.0916, rangeM: 1e5 }, 200).m, 200, "正在粗档上：下限没跌回细档就不降");
    // 粗档装不下四级（700/4=175 < 200）就留细档
    assert.deepStrictEqual(contourStepFor(0.001, F, { slope75: 0.11, rangeM: 700 }), { m: 100, v: 0.1 });
    // 下限越过上限（山地 600 m > 2000/4）：上限向下吸附 500
    assert.deepStrictEqual(contourStepFor(0.001, F, { slope75: 0.5, rangeM: 2000 }), { m: 500, v: 0.5 });
    // 战略整幅：5 km/px 的下限 6000 m 越过上限 → 吸附到 200 m，整幅 ≥4 级
    const st = contourStepFor(0.05, F, { slope75: 0.1, rangeM: 1800 });
    assert.strictEqual(st.m, 200); assert.ok(1800 / st.m >= CONTOUR_LEVELS);
    // 地板不穿：contourM=100 时坡度再小也是 100；地板不在 1-2-5 上也算一档（30：下限恰 30 m 时取 30）
    assert.deepStrictEqual(contourStepFor(0.001, { ...F, contourM: 100 }, { slope75: 0.05, rangeM: 5000 }), { m: 100, v: 0.1 });
    assert.deepStrictEqual(contourStepFor(0.001, { ...F, contourM: 30 }, { slope75: 0.025, rangeM: 5000 }), { m: 30, v: 0.03 });
    // 没有场（stats=null）：按坡度 0.2、范围无穷 → 下限 240 m → 500
    assert.deepStrictEqual(contourStepFor(0.001, F, null), { m: 500, v: 0.5 });
    // 阶梯档界恰在 10 的整幂（log10 的 ULP 误差）：1000 m 之下取 1000、刚过就是 2000
    const dppAt = (lowM: number) => lowM / (CONTOUR_PX * 0.2) / 100000;
    assert.deepStrictEqual([contourStepFor(dppAt(1000 * 0.9999), F, null).m, contourStepFor(dppAt(1000 * 1.0001), F, null).m], [1000, 2000]);
    let prev = 0;
    for (const dpp of [1e-4, 3e-4, 1e-3, 3e-3, 1e-2, 3e-2, 0.1]) { const v = contourStepFor(dpp, F, { slope75: 0.3, rangeM: 1e9 }).m; assert.ok(v >= prev, "随缩小单调不减"); prev = v; }
  });
  it("contourStats：陆格坡度 75 分位（米/米）与陆地高程范围（米，p1～p99）；水格不计、全水＝零；按场缓存", () => {
    const F = { worldModel: "flat", kmPerDeg: 100, elevUnitM: 1000 } as Meta;   // step 0.01°＝1 km 格
    const cols = 20, rows = 20, bb = { lonMin: 0, latMin: 0, lonMax: 0.2, latMax: 0.2 };
    const grid = { bb, step: 0.01, cols, rows, cells: [] } as unknown as Grid;
    const data = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) data[r * cols + c] = 0.1 + c * 0.01;   // 东西向坡 10 m/km＝0.01
    const f: ElevField = { bb, step: 0.01, cols, rows, data, eroded: false };
    const s = contourStats(f, grid, new Float32Array(cols * rows), F);
    assert.ok(Math.abs(s.slope75 - 0.01) < 1e-6, "坡度 " + s.slope75);
    assert.ok(Math.abs(s.rangeM - 190) < 1e-3, "范围 " + s.rangeM);   // 100～290 m
    assert.strictEqual(contourStats(f, grid, new Float32Array(cols * rows), F), s, "同一份场命中缓存");
    // 只统计一片场格（渲染器按视口窗取坡度）：东半幅范围 200～290、缓存按 rect 键
    const east = contourStats(f, grid, new Float32Array(cols * rows), F, { c0: 10, r0: 0, c1: 20, r1: 20 });
    assert.ok(Math.abs(east.rangeM - 90) < 1e-3 && Math.abs(east.slope75 - 0.01) < 1e-6, "东半幅 " + JSON.stringify(east));
    assert.strictEqual(contourStats(f, grid, new Float32Array(cols * rows), F, { c0: 10, r0: 0, c1: 20, r1: 20 }), east, "同 rect 命中缓存");
    // 西半幅淹成水（水面高于场值）：只剩东半幅的样本，范围随之减半
    const ws = new Float32Array(cols * rows); for (let r = 0; r < rows; r++) for (let c = 0; c < cols / 2; c++) ws[r * cols + c] = 1;
    const f2: ElevField = { ...f, data: data.slice() };
    assert.ok(Math.abs(contourStats(f2, grid, ws, F).rangeM - 90) < 1e-3, "东半幅 200～290 m");
    assert.deepStrictEqual(contourStats({ ...f, data: data.slice() }, grid, new Float32Array(cols * rows).fill(9), F), { slope75: 0, rangeM: 0 }, "全水");
  });
  it("elevBilinear：格心=场值、格心间线性、出格钳到边缘（读数与渲染采样同源）", () => {
    const g = { bb: { lonMin: 0, latMin: 0, lonMax: 2, latMax: 2 }, step: 1, cols: 2, rows: 2,
      cells: [["plain", "plain"], ["plain", "plain"]] } as unknown as Grid;
    const f = new Float32Array([0, 1, 2, 3]);   // 行主序 (r0c0,r0c1,r1c0,r1c1)
    close(elevBilinear(f, g, 0.5, 0.5), 0);
    close(elevBilinear(f, g, 1.5, 0.5), 1);
    close(elevBilinear(f, g, 1.0, 0.5), 0.5);    // 两格心中点＝均值
    close(elevBilinear(f, g, 1.0, 1.0), 1.5);    // 四格心中心＝均值
    close(elevBilinear(f, g, -5, -5), 0);        // 出格钳到角
    close(elevBilinear(f, g, 5, 5), 3);
    // quadSpline（近景晕渲）：斜面原样还原、跨格线坡度连续（双线性在这里突变）、格外取边格
    const P = 7, plane = (r: number, c: number): number => 3 * c - 2 * r, bump = (r: number, c: number): number => (r * 5 + c * c * 3) % 7, q = (v: typeof plane, x: number, y: number): number => quadSpline(v, P, P, x, y);
    for (const [x, y] of [[3, 3], [2.3, 4.7], [3.5, 2.5]]) close(q(plane, x, y), 3 * x - 2 * y);
    for (const x of [2.5, 3.5]) { const d = 1e-4, l = (q(bump, x, 3.2) - q(bump, x - d, 3.2)) / d, r = (q(bump, x + d, 3.2) - q(bump, x, 3.2)) / d; assert.ok(Math.abs(l - r) < 0.01, `格线 ${x} 两侧的坡 ${l} / ${r}`); }
    close(q(bump, -5, 3), q(bump, -9, 3));
    // elevSmooth（制图面=±半格 4 抽头帐篷平滑）：均匀场不变、对称中心不变、角部为钳制平均
    close(elevSmooth(new Float32Array([2, 2, 2, 2]), g, 1.0, 1.0), 2);
    close(elevSmooth(f, g, 1.0, 1.0), 1.5);
    close(elevSmooth(f, g, 0.5, 0.5), 0.75);     // avg(0, 0.5, 1, 1.5)
  });
});

describe("事件三态判据（evCurrentAt / evFutureAt：细粒度时间轴上的当刻）", () => {
  const cal = calOf(undefined), M = monthsOf(cal);
  const mar = yearMonthT(cal, 3107, 3), jun = yearMonthT(cal, 3107, 6);

  it("整年/整日数据与旧的精确相等逐位等价（旧档零迁移）", () => {
    for (const [y, T] of [[3107, 3107], [3107, 3106], [3106, 3107], [-216, -216], [0, 0]] as const) {
      assert.strictEqual(evCurrentAt(y, T), y === T, `当刻 ${y} vs ${T}`);
      assert.strictEqual(evFutureAt(y, T), y > T, `未发生 ${y} vs ${T}`);
    }
  });

  it("整年事件 + 时间轴在月格＝仍是当年（战略图开月档后红圈与无时段作战线不再全灭）", () => {
    assert.strictEqual(evCurrentAt(3107, mar), true);
    assert.strictEqual(evCurrentAt(3107, jun), true);
    assert.strictEqual(evCurrentAt(3107, yearMonthT(cal, 3108, 1)), false, "跨到次年即不是当年");
  });

  it("带月事件 + 时间轴在整年＝当年且不淡显（粗档 Math.floor 后时间轴再也回不到那个小数年）", () => {
    assert.strictEqual(evCurrentAt(jun, 3107), true);
    assert.strictEqual(evFutureAt(jun, 3107), false, "同年不算未发生——否则永久灰着");
    assert.strictEqual(evFutureAt(jun, 3106), true);
    assert.strictEqual(evCurrentAt(jun, 3108), false);
    assert.strictEqual(evFutureAt(jun, 3108), false, "已过去");
  });

  it("战术图同规：日戳整数 + 时档小数时刻＝同日", () => {
    const D = 1118520;
    assert.strictEqual(evCurrentAt(D, D + 0.25), true, "06:00 拨到时仍是当日");
    assert.strictEqual(evCurrentAt(D + 0.25, D), true, "带时刻的事件在日档下也是当日");
    assert.strictEqual(evFutureAt(D + 0.25, D), false, "同日不算未发生");
    assert.strictEqual(evCurrentAt(D, D + 1), false);
  });

  it("两态互斥且三态闭合（当刻/未发生/已过去恰居其一）", () => {
    const ys = [3106, 3107, 3108, mar, jun, -216.5, -216, 0, 1118520.25];
    for (const y of ys) for (const T of ys) {
      const c = evCurrentAt(y, T), f = evFutureAt(y, T);
      assert.ok(!(c && f), `互斥失败 ${y} vs ${T}`);
      assert.strictEqual(Number(c) + Number(f) + Number(Math.floor(y) < Math.floor(T)), 1, `三态未闭合 ${y} vs ${T}`);
    }
  });

  it("无 year 恒否（未定时刻的事件既不当刻也不未发生）", () => {
    assert.strictEqual(evCurrentAt(undefined, 3107), false);
    assert.strictEqual(evFutureAt(undefined, 3107), false);
  });

  it("负年与全月遍历：月偏移恒为 [0,1) 非负分数，floor 取回原年", () => {
    for (const y of [-3000, -216, -1, 0, 1, 1863, 3107]) {
      for (let m = 1; m <= M; m++) {
        assert.strictEqual(evCurrentAt(yearMonthT(cal, y, m), y), true, `${y} 年 ${m} 月`);
        assert.strictEqual(evFutureAt(yearMonthT(cal, y, m), y), false, `${y} 年 ${m} 月不该判未发生`);
      }
    }
  });
});

describe("作战线时间维度（opVisibleAt：分相位箭头）", () => {
  const ev = { year: 3107 };
  it("无时段=事件当刻（同年/同日；整年整日数据与旧的精确相等逐位等价）", () => {
    assert.strictEqual(opVisibleAt(ev, {}, 3107), true);
    assert.strictEqual(opVisibleAt(ev, {}, 3106), false);
    /* ⚠ 有意的语义翻转（2026-08-02）：原断言为 false 且注为「时粒度下拖过整日刻，无时段线
       不显示」——那正是要修的失真本身（战略图开月档／战术图开时档，无时段作战线整条消失）。
       判据改走 evCurrentAt 后同年/同日恒显，改公式先过这一条。 */
    assert.strictEqual(opVisibleAt(ev, {}, 3107.5), true);
  });
  it("带时段=[since,until) 区间显隐，独立于事件时刻", () => {
    const op = { since: 1118520, until: 1118523 };            // 战术图日戳三日相位
    assert.strictEqual(opVisibleAt(ev, op, 1118520), true);
    assert.strictEqual(opVisibleAt(ev, op, 1118522.75), true);   // 小数时刻在段内
    assert.strictEqual(opVisibleAt(ev, op, 1118523), false);     // until 不含
    assert.strictEqual(opVisibleAt(ev, op, 1118519.9), false);
    assert.strictEqual(opVisibleAt({ year: 9999 }, op, 1118521), true, "与事件自身时刻无关");
  });
  it("单边时段：只有 since / 只有 until", () => {
    assert.strictEqual(opVisibleAt(ev, { since: 3100 }, 3200), true);
    assert.strictEqual(opVisibleAt(ev, { since: 3100 }, 3099), false);
    assert.strictEqual(opVisibleAt(ev, { until: 3100 }, 3099), true);
    assert.strictEqual(opVisibleAt(ev, { until: 3100 }, 3100), false);
  });
});

describe("时间过滤（[since, until) 半开区间）", () => {
  it("since 含、until 不含", () => {
    assert.strictEqual(activeAt({ since: 3100, until: 3105 }, 3100), true);
    assert.strictEqual(activeAt({ since: 3100, until: 3105 }, 3105), false);
    assert.strictEqual(activeAt({}, -99999), true);
    /* spanCrossed 与 activeAt 同判：拨过去前后有对象的存在与否变了，当且仅当有 since / until 落在 (小, 大] 里 */
    const timed = [{ since: 3100, until: 3105 }, {}, { since: 3200 }];
    for (const [a, b] of [[3090, 3099], [3099, 3100], [3100, 3104], [3104, 3105], [3105, 3199], [3199, 3200], [3200, 3300], [3090, 3300], [3101, 3101]]) {
      const changed = timed.some(o => activeAt(o, a) !== activeAt(o, b));
      assert.strictEqual(spanCrossed(timed, a, b), changed, `${a} → ${b}`);
      assert.strictEqual(spanCrossed(timed, b, a), changed, `${b} → ${a}（拨回去同判）`);
    }
    assert.strictEqual(spanCrossed(undefined, 0, 9999), false);
    assert.strictEqual(spanCrossed([{ since: NaN }, { until: null }], 0, 9999), false, "读不成数的边界从不生效，也就不会变");
  });
  it("归属沿革：命中区间→该派系；owners 空数组→回退固定 faction；有 owners 但无命中→null", () => {
    const n = { owners: [{ faction: "a", until: 3100 }, { faction: "b", since: 3100, until: 3105 }], faction: "z" };
    assert.strictEqual(ownerAt(n, 3099), "a");
    assert.strictEqual(ownerAt(n, 3100), "b");
    assert.strictEqual(ownerAt(n, 3200), null);
    assert.strictEqual(ownerAt({ owners: [], faction: "z" }, 1), "z");
  });
});

describe("地理", () => {
  it("零距离与对称性", () => {
    assert.strictEqual(distKm({}, 100, 30, 100, 30), 0);
    close(distKm({}, 100, 30, 110, 40), distKm({}, 110, 40, 100, 30), 9);
  });
  it("平面世界=直角坐标：3-4-5 勾股", () => {
    close(distKm({ worldModel: "flat", kmPerDeg: 1 }, 0, 0, 3, 4), 5, 12);
  });
  it("球面半圈 = πR", () => {
    close(haversine(0, 0, 180, 0, 6371), Math.PI * 6371, 6);
  });
  it("经度环绕仅球面", () => {
    assert.strictEqual(wrapLon(190, false), -170);
    assert.strictEqual(wrapLon(190, true), 190);
    assert.strictEqual(wrapLon(-180, false), -180);
    assert.strictEqual(wrapLon(180, false), -180);
  });
});

describe("投影", () => {
  const cam: Camera = { lon0: 108, lat0: 36, degPerPx: 0.06, w: 1200, h: 700, flat: false };
  it("视中心投到画布中心", () => assert.deepStrictEqual(project(cam, 108, 36), [600, 350]));
  it("project ↔ unproject 互逆", () => {
    for (const [lon, lat] of [[108, 36], [96.3, 41.7], [130, 54]] as const) {
      const [x, y] = project(cam, lon, lat);
      const [lo, la] = unproject(cam, x, y);
      close(lo, lon, 9);
      close(la, lat, 9);
    }
  });
  it("平面世界 cos=1：经度间距不随纬度收缩", () => {
    const f: Camera = { ...cam, flat: true };
    const dx = project(f, 109, 36)[0] - project(f, 108, 36)[0];
    const dy = project(f, 108, 35)[1] - project(f, 108, 36)[1];
    close(dx, dy, 9);
  });
  it("clampView 坏档守卫：非有限/天文经纬度 O(1) 收敛（旧 while±360 冻页甚至死循环）", () => {
    assert.deepStrictEqual(clampView({ lon0: NaN, lat0: NaN }, {}), { lon0: 0, lat0: 0, wrapShift: 0 });
    assert.deepStrictEqual(clampView({ lon0: Infinity, lat0: -Infinity }, {}), { lon0: 0, lat0: 0, wrapShift: 0 });
    assert.deepStrictEqual(clampView({ lon0: 1e300, lat0: 40 }, {}), { lon0: 0, lat0: 40, wrapShift: 0 }, "亿度开外＝坏档，归零且不携带天文 wrapShift");
    assert.deepStrictEqual(clampView({ lon0: 3.6e10, lat0: 0 }, {}), { lon0: 0, lat0: 0, wrapShift: 0 }, "旧实现此处 1 亿次循环；新实现直接判坏档");
    const c = clampView({ lon0: 36123.5, lat0: 0 }, {});   // 亿度以内多圈环绕：O(1) 折返且与逐圈递减逐位一致
    assert.strictEqual(c.lon0, 123.5);
    assert.strictEqual(c.wrapShift, -36000);
    // 常规环绕逐位不变（黄金基准另有锁定；此处防守卫误伤）
    assert.deepStrictEqual(clampView({ lon0: 190, lat0: 99 }, {}), { lon0: -170, lat0: 85, wrapShift: -360 });
    assert.deepStrictEqual(clampView({ lon0: -541, lat0: -99 }, {}), { lon0: 179, lat0: -85, wrapShift: 720 });
  });
});

describe("程序化地形", () => {
  const meta = { terrain: "auto" as const, genSeed: 1234 };
  it("确定性：同参数同输出", () => {
    for (let i = 0; i < 50; i++) {
      const lon = 82 + (i % 10) * 4.8, lat = 22 + Math.floor(i / 10) * 6.4;
      assert.strictEqual(genTerrainAt(meta, lon, lat), genTerrainAt({ ...meta }, lon, lat));
    }
  });
  it("产出均为合法地形（复合 flatten 回旧 8 类）", () => {
    const legal = new Set<string>(TERRAIN_ORDER);
    for (let lat = 23; lat < 54; lat += 3.7) for (let lon = 83; lon < 130; lon += 4.9)
      assert.ok(legal.has(flattenTerrain(seedTerrain(meta, lon, lat))));
  });
  it("换种子换大陆（采样有差异）", () => {
    let diff = 0;
    for (let lat = 23; lat < 54; lat += 2.3) for (let lon = 83; lon < 130; lon += 2.9)
      if (genTerrainAt({ ...meta, genSeed: 1234 }, lon, lat) !== genTerrainAt({ ...meta, genSeed: 5678 }, lon, lat)) diff++;
    assert.ok(diff > 20, `差异格数 ${diff} 应 > 20`);
  });
  it("种子相位以 GEN_SEED_MAX 为周期：s 与 s+周期地类逐格相同，周期内的相邻种子不同", () => {
    let same = 0, next = 0, n = 0;
    for (let lat = 23; lat < 54; lat += 2.3) for (let lon = 83; lon < 130; lon += 2.9, n++) {
      const t = genTerrainAt({ ...meta, genSeed: 1234 }, lon, lat);
      if (t === genTerrainAt({ ...meta, genSeed: 1234 + GEN_SEED_MAX }, lon, lat)) same++;
      if (t !== genTerrainAt({ ...meta, genSeed: 1235 }, lon, lat)) next++;
    }
    assert.strictEqual(same, n, "孪生种子＝同一块大陆：随机种子取到周期之外只是重复");
    assert.ok(next > 20, `相邻种子差异格数 ${next} 应 > 20`);
  });
  it("起伏种子（R9-#12）：缺键回落生成器种子再回落 1；非自动生成的新图各写一份，自动生成的随 genSeed", () => {
    assert.strictEqual(reliefSeedOf(undefined), 1);
    assert.strictEqual(reliefSeedOf({ genSeed: 5 }), 5);
    assert.strictEqual(reliefSeedOf({ genSeed: 5, reliefSeed: 9 }), 9);
    const bb = { lonMin: 100, lonMax: 110, latMin: 30, latMax: 40 };
    assert.strictEqual(blankWorld({ 名称: "甲", worldModel: "sphere", terrain: "plain", genSeed: 77, bbox: bb }, "d").meta.reliefSeed, 77);
    assert.strictEqual(blankWorld({ 名称: "乙", worldModel: "sphere", terrain: "auto", genSeed: 77, bbox: bb }, "d").meta.reliefSeed, undefined, "自动生成的图起伏跟着换一换走");
    assert.strictEqual(blankTacticalWorld({ 名称: "丙", lon: 114, lat: 38, diaKm: 20, battleYear: 1, genSeed: 88 }, "d").meta.reliefSeed, 88);
  });
  it("plain 模式恒为平原", () => assert.strictEqual(seedTerrain({ terrain: "plain" }, 100, 30), "plain"));
  it("genHeightAt 与 genTerrainAt 同一份 h（2026-09-02）：按 h 推的地貌轴与分类器逐点一致", () => {
    for (const style of ["continent", "archipelago"] as const) {
      const meta: Meta = { terrain: "auto", genSeed: 77, genStyle: style, bbox: { lonMin: 100, lonMax: 110, latMin: 30, latMax: 40 } };
      for (let i = 0; i < 400; i++) {
        const lon = 100 + (i * 7919 % 1000) / 100, lat = 30 + (i * 104729 % 1000) / 100;
        assert.strictEqual(genLandformOf(genHeightAt(meta, lon, lat), meta), terrainProps(seedTerrain(meta, lon, lat)).lf);
      }
    }
    assert.strictEqual(genSeaLevel({ genStyle: "archipelago" }), 0.44);
    assert.strictEqual(genSeaLevel({}), 0.40);
  });
});

describe("几何", () => {
  it("点在多边形内/外", () => {
    const sq: [number, number][] = [[0, 0], [4, 0], [4, 4], [0, 4]];
    assert.strictEqual(pointInPoly(2, 2, sq), true);
    assert.strictEqual(pointInPoly(5, 2, sq), false);
    for (const x of [-1, -500]) assert.strictEqual(pointInPoly(x, 2, sq), false, "左侧，射线横穿两条边");
    assert.strictEqual(pointInPoly(2, -1, sq), false, "上方");
    assert.strictEqual(pointInPoly(2, 5, sq), false, "下方");
  });
  it("凹多边形：缺口里算外，两臂里算内，缺口左右都不受牵连", () => {
    const u: [number, number][] = [[0, 0], [9, 0], [9, 9], [6, 9], [6, 3], [3, 3], [3, 9], [0, 9]];
    for (const [x, y, v] of [[4.5, 6, false], [1.5, 6, true], [7.5, 6, true], [4.5, 1.5, true], [-1, 6, false], [10, 6, false], [-1, 1.5, false]] as [number, number, boolean][])
      assert.strictEqual(pointInPoly(x, y, u), v, `(${x}, ${y})`);
  });
  it("凸包剔除内点", () => {
    assert.strictEqual(convexHull([[0, 0], [4, 0], [4, 4], [0, 4], [2, 2], [1, 1]]).length, 4);
  });
  it("Chaikin 每轮点数×2", () => {
    assert.strictEqual(chaikin([[0, 0], [4, 0], [4, 4], [0, 4]], 3).length, 4 * 2 ** 3);
  });
  it("河流曲流：15 点、端点精确、同 seed 确定同形", () => {
    const a = { lon: 100, lat: 30 }, b = { lon: 110, lat: 34 };
    const pts = meander(a, b, "n1n2");
    assert.strictEqual(pts.length, 15);
    assert.deepStrictEqual(pts[0], [100, 30]);
    assert.ok(Math.abs(pts[14][0] - 110) < 1e-9 && Math.abs(pts[14][1] - 34) < 1e-9);
    assert.deepStrictEqual(pts, meander(a, b, "n1n2"));
    assert.notDeepStrictEqual(pts, meander(a, b, "n2n3"));   // 换 seed 换形
  });
  it("沿线长：河流含曲流 > 两端直线；道路 = 直线", () => {
    const meta = { worldModel: "sphere" as const, planetRadiusKm: 10000 };
    const a = { lon: 100, lat: 30 }, b = { lon: 110, lat: 34 };
    const straight = edgeLenKm(meta, a, b, "road", "n1n2");
    const river = edgeLenKm(meta, a, b, "river", "n1n2");
    assert.ok(river > straight);
    assert.ok(river < straight * 1.6);   // 曲流有限度（振幅 0.14×长度）
  });
  it("polylineKm：折线逐段累加（整段=分段之和；单点=0）", () => {
    const meta = { worldModel: "sphere" as const, planetRadiusKm: 10000 };
    const A: [number, number] = [100, 30], B: [number, number] = [105, 30], C: [number, number] = [110, 34];
    const whole = polylineKm(meta, [A, B, C]);
    assert.ok(Math.abs(whole - (polylineKm(meta, [A, B]) + polylineKm(meta, [B, C]))) < 1e-9);
    assert.ok(whole > 0);
    assert.strictEqual(polylineKm(meta, [[1, 1]]), 0);
  });
  it("chaikinOpen：端点固定、开折线不闭合、<3 点原样", () => {
    const s = chaikinOpen([[0, 0], [4, 0], [4, 4]], 1);
    assert.deepStrictEqual(s[0], [0, 0], "首点保留");
    assert.deepStrictEqual(s[s.length - 1], [4, 4], "末点保留");
    assert.strictEqual(s.length, 6, "N=3 一轮=2N；端点保留是与闭环 chaikin 的区别（闭环会切掉首尾角）");
    assert.deepStrictEqual(chaikinOpen([[0, 0], [1, 1]], 3), [[0, 0], [1, 1]], "<3 点无内部转角，原样");
  });
});

describe("CPU 兜底瓦片复用判定", () => {
  const gridBB = { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 };
  const tile = { bb: { lonMin: 90, lonMax: 120, latMin: 25, latMax: 50 }, pxpd: 20 };
  it("视口在瓦片内、分辨率同档 → 复用", () => {
    assert.strictEqual(tileCovers(tile, { lonMin: 95, lonMax: 115, latMin: 30, latMax: 45 }, 20, gridBB), true);
  });
  it("平移越出瓦片 → 重渲", () => {
    assert.strictEqual(tileCovers(tile, { lonMin: 85, lonMax: 105, latMin: 30, latMax: 45 }, 20, gridBB), false);
  });
  it("缩放变档（超 1.5×）→ 重渲；档内 → 复用", () => {
    assert.strictEqual(tileCovers(tile, { lonMin: 95, lonMax: 115, latMin: 30, latMax: 45 }, 31, gridBB), false);
    assert.strictEqual(tileCovers(tile, { lonMin: 95, lonMax: 115, latMin: 30, latMax: 45 }, 29, gridBB), true);
  });
  it("视口越界部分被网格范围裁掉后仍算覆盖", () => {
    assert.strictEqual(tileCovers({ bb: gridBB, pxpd: 15 }, { lonMin: 60, lonMax: 140, latMin: 10, latMax: 60 }, 15, gridBB), true);
  });
  it("wrapCopies：视口跨环绕缝时两份拷贝各露出网格一侧，各自要瓦片；跨日期线的区域图与不环绕仍是一份", () => {
    const V = (lonMin: number, lonMax: number) => ({ lonMin, lonMax, latMin: 0, latMax: 10 });
    const G = (lonMin: number, lonMax: number) => ({ lonMin, lonMax, latMin: -80, latMax: 80 });
    assert.deepStrictEqual(wrapCopies(V(170, 190), G(-180, 180), true).map(c => c + 0), [-360, 0], "全球图看日期线：东西两侧各一份");
    assert.deepStrictEqual(wrapCopies(V(50, 310), G(-60, 60), true).map(c => c + 0), [-360, 0], "缩远的大陆图：一侧露东缘、一侧露西缘");
    assert.deepStrictEqual(wrapCopies(V(170, 190), G(150, 210), true).map(c => c + 0), [0], "跨日期线的区域图本身不绕缝");
    assert.deepStrictEqual(wrapCopies(V(500, 520), G(150, 210), true).map(c => c + 0), [-360], "平移过整圈折回");
    assert.deepStrictEqual(wrapCopies(V(0, 1), G(10, 20), false), [0]);
  });
  it("增量补画的变化包围盒：逐元比对、按每格 stride 折回格下标；无变化 null", () => {
    const a = new Float32Array(6 * 4), b = a.slice();
    assert.strictEqual(changedBox(a, b, 6, 4), null);
    b[2 * 6 + 3] = 1; b[3 * 6 + 1] = -1;
    assert.deepStrictEqual(changedBox(a, b, 6, 4), [1, 2, 3, 3]);
    const m0 = new Float32Array(5 * 3 * 7), m1 = m0.slice();
    m1[(1 * 5 + 4) * 7 + 6] = 0.5;                                     // 格 (4,1) 的第 7 个材质分量
    assert.deepStrictEqual(changedBox(m0, m1, 5, 3, 7), [4, 1, 4, 1]);
    const G = { cols: 2, rows: 2, step: 0.5, bb: { lonMin: 0, lonMax: 1, latMin: 0, latMax: 1 } };
    assert.ok(sameGeom(G, { ...G, bb: { ...G.bb } }));
    assert.ok(!sameGeom(G, { ...G, step: 0.25 }));
    assert.deepStrictEqual(unionBB([{ lonMin: 1, lonMax: 2, latMin: 5, latMax: 6 }, { lonMin: 0, lonMax: 1.5, latMin: 5.5, latMax: 9 }]),
      { lonMin: 0, lonMax: 2, latMin: 5, latMax: 9 });
  });
  it("岸线逐像素着墨：子窗多算一圈外缘，内窗与整幅计算逐字节同（补画的前提）；无水陆界不动像素", () => {
    const W = 64, H = 48, elev = new Float32Array(W * H), wsv = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) elev[y * W + x] = Math.sin(x * 0.37) * Math.cos(y * 0.29) + 0.3 * Math.sin(x * y * 0.011);
    for (const w of [1, 1.5, 3]) {
      const full = new Uint8ClampedArray(W * H * 4).fill(200);
      coastInk(full, elev, wsv, W, H, w);
      assert.ok(full.some(v => v !== 200), "有水陆界就着墨");
      const [x0, y0, x1, y1] = [20, 12, 44, 33], m = Math.ceil(w) + 3;
      const X0 = x0 - m, Y0 = y0 - m, SW = x1 - x0 + 2 * m, SH = y1 - y0 + 2 * m;
      const se = new Float32Array(SW * SH), sw = new Float32Array(SW * SH), sd = new Uint8ClampedArray(SW * SH * 4).fill(200);
      for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) se[y * SW + x] = elev[(Y0 + y) * W + X0 + x];
      coastInk(sd, se, sw, SW, SH, w);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 4; c++)
        assert.strictEqual(sd[((y - Y0) * SW + x - X0) * 4 + c], full[(y * W + x) * 4 + c], `w=${w} (${x},${y}) 通道 ${c}`);
    }
    const flat = new Uint8ClampedArray(W * H * 4).fill(200);
    coastInk(flat, new Float32Array(W * H).fill(1), wsv, W, H, 1.5);
    assert.ok(flat.every(v => v === 200), "全是陆地＝一个像素都不动");
  });
  /* 岸线重采样（观感底图）：类型格的水陆是直角台阶，画面按四角水陆标志的双线性过半定岸。坐标以格心为整数点 */
  it("岸值：格心不换边，45° 踏步贴着对角线走，单格岛与单格湖都还在，整圈图在首尾两列之间接得上", () => {
    const mask = (cols: number, rows: number, land: (c: number, r: number) => boolean): Uint8Array =>
      Uint8Array.from({ length: cols * rows }, (_, i) => land(i % cols, (i / cols) | 0) ? 0 : 1);
    let seed = 7; const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const R = mask(12, 9, () => rnd() < 0.5);
    for (let r = 0; r < 9; r++) for (let c = 0; c < 12; c++) assert.strictEqual(shoreAt(R, 12, 9, c, r, false), R[r * 12 + c] ? -0.5 : 0.5, `格心 (${c},${r})`);
    const S = mask(10, 10, (c, r) => c + r >= 8);
    for (const [x, y] of [[3.5, 4], [4, 3.5], [2.5, 5], [6, 1.5]]) assert.strictEqual(shoreAt(S, 10, 10, x, y, false), 0, `岸线过水陆两格格心连线的中点 (${x},${y})`);
    for (let k = 0; k <= 60; k++) { const x = 1 + k * 0.1; assert.ok(Math.abs(shoreAt(S, 10, 10, x, 7.5 - x, false)) < 0.07, `对角线上 x=${x.toFixed(1)}：岸贴着这条线走，踏步的直角没了`); }
    for (const [name, M] of [["岛", mask(7, 7, (c, r) => c === 3 && r === 3)], ["湖", mask(7, 7, (c, r) => !(c === 3 && r === 3))]] as const) {
      let n = 0;
      for (let y = 0; y < 7 * 32; y++) for (let x = 0; x < 7 * 32; x++) if ((shoreAt(M, 7, 7, (x + 0.5) / 32 - 0.5, (y + 0.5) / 32 - 0.5, false) > 0) === (name === "岛")) n++;
      assert.ok(n / 1024 > 0.5 && n / 1024 < 1, `单格${name}画出来 ${(n / 1024).toFixed(2)} 格：比一格小、不塌到半格以下`);
    }
    const Wm = mask(8, 3, c => c === 7);   // 只有末列是陆：整圈图上它与首列相邻
    assert.strictEqual(shoreAt(Wm, 8, 3, 7.5, 1, true), 0, "首尾两列正中是岸");
    assert.strictEqual(shoreAt(Wm, 8, 3, -0.25, 1, true), shoreAt(Wm, 8, 3, 7.75, 1, true), "越过图幅西边＝从东边数过来的同一点");
    assert.strictEqual(shoreAt(Wm, 8, 3, 7.5, 1, false), 0.5, "不是整圈图就取边格，不与对边相接");
  });
  it("岸线重采样的高程：水陆只由岸值定，离岸原样返回，贴岸处两侧都收到判据线上、随岸值连续", () => {
    for (const ws of [0, 0.45]) for (const e of [ws - 0.5, ws - 0.03, ws - 0.0199, ws + 0.3]) for (const s of [-0.5, -0.3, -0.01, 0.01, 0.3, 0.5])
      assert.strictEqual(shoreElev(e, ws, s) >= ws - WATER_EPS, s > 0, `e=${e} ws=${ws} s=${s}`);
    assert.ok(Object.is(shoreElev(0.37, 0, 0.5), 0.37) && Object.is(shoreElev(-0.2, 0, -0.5), -0.2), "四角同为陆或同为水：原样");
    assert.ok(Object.is(shoreElev(-0.05, NO_WATER, 0.5), -0.05), "没有水邻的干盆地（水面＝NO_WATER）低于海面也原样");
    for (const e of [0.4, -0.3]) for (const s of [-1e-4, 1e-4]) assert.ok(Math.abs(shoreElev(e, 0, s) + WATER_EPS) < 1e-3, `贴岸 e=${e} s=${s}：山与海床都收到岸上，不起假崖`);
    for (const e of [0.4, 0.001, -0.3]) {
      let prev = shoreElev(e, 0, -0.2);
      for (let k = -199; k <= 200; k++) { const v = shoreElev(e, 0, k / 1000); assert.ok(Math.abs(v - prev) < 5e-3, `e=${e} s=${k / 1000} 一步跳了 ${Math.abs(v - prev)}`); prev = v; }
    }
    assert.match(shoreGLSL(), /float shoreFix\(float e,float ws,float s\)/);
    assert.ok(!/undefined|NaN/.test(shoreGLSL()), "GLSL 里的常数都展开了");
  });
  it("色界锐化：权重和为 1，同类先合并再比占比，两类各半时不偏，四角同类原样", () => {
    const run = (w: number[], t: number[]): number[] => { const W = Float64Array.from(w); blendSharp(W, Int32Array.from(t)); return [...W]; };
    const a = run([0.3, 0.4, 0.3, 0], [5, 9, 5, 9]);
    assert.ok(Math.abs(a.reduce((x, y) => x + y, 0) - 1) < 1e-12);
    assert.ok(a[0] + a[2] > 0.7, "两个同类的角合起来占六成，锐化后明显占优（各算各的会输给四成的那一类）");
    assert.strictEqual(a[0], a[2]);
    const h = run([0.25, 0.25, 0.25, 0.25], [1, 2, 1, 2]);
    assert.ok(Math.abs(h[0] + h[2] - 0.5) < 1e-12, "色界就在占比过半的那条线上");
    assert.deepStrictEqual(run([0.1, 0.2, 0.3, 0.4], [7, 7, 7, 7]).map(v => +v.toFixed(12)), [0.1, 0.2, 0.3, 0.4]);
  });
  it("planTile：请求超像素预算时记录请求分辨率——下一帧同口径复用（记录封顶值则永判重建）", () => {
    const vb = { lonMin: 100, lonMax: 110, latMin: 35, latMax: 40 };
    const plan = planTile(null, "", vb, 2000, gridBB);
    assert.ok(typeof plan === "object", "无瓦片必重建");
    assert.ok(plan.renderPxpd < 2000 * 0.66, "前提：预算封顶已远低于请求档");
    assert.strictEqual(plan.pxpd, 2000, "瓦片记录请求分辨率而非封顶值");
    assert.strictEqual(planTile({ bb: plan.bb, pxpd: plan.pxpd, key: "" }, "", vb, 2000, gridBB), "keep", "同视口下一帧必须复用");
    assert.notStrictEqual(planTile({ bb: plan.bb, pxpd: plan.renderPxpd, key: "" }, "", vb, 2000, gridBB), "keep", "（反例=旧缺陷）记录封顶值则永不复用");
  });
  it("planTile：视口全在网格外 → none；等高线参数换档 → 重建", () => {
    assert.strictEqual(planTile(null, "", { lonMin: 200, lonMax: 210, latMin: 60, latMax: 70 }, 20, gridBB), "none");
    assert.strictEqual(typeof planTile({ bb: gridBB, pxpd: 20, key: "c0.12f0" }, "c0.24f0", { lonMin: 95, lonMax: 115, latMin: 30, latMax: 45 }, 20, gridBB), "object");
  });
});

describe("工具", () => {
  it("esc 全量转义", () => assert.strictEqual(esc(`<a b="c">&'</a>`), "&lt;a b=&quot;c&quot;&gt;&amp;&#39;&lt;/a&gt;"));
  it("fmtKm 两档", () => {
    assert.strictEqual(fmtKm(0.5), "500 m");
    assert.strictEqual(fmtKm(37.4), "37 km");
    assert.strictEqual(fmtKm(1234), "1234 km");
  });
  it("hexA 展开短色值，非法原样返回", () => {
    assert.strictEqual(hexA("#abc", 0.5), "rgba(170,187,204,0.5)");
    assert.strictEqual(hexA("red", 0.5), "red");
    assert.strictEqual(hexA(undefined, 0.5), "#888");
  });
  it("parseKV 中英冒号、裁剪空白、跳过空键", () => {
    assert.deepStrictEqual(parseKV("人口：十万\n地位: 州府\n：无键\n驻军：  三千 "), { 人口: "十万", 地位: "州府", 驻军: "三千" });
  });
  it("TERRAIN 寻路代价单调合理（平原最低、水域最高）", () => {
    assert.strictEqual(TERRAIN.plain.land, 1.0);
    assert.strictEqual(TERRAIN.water.land, 9.0);
    for (const t of TERRAIN_ORDER) assert.ok(TERRAIN[t].land >= 1.0);
  });
});

describe("世界规范化（语义）", () => {
  it("任意垃圾输入 → 六大数组补齐 + meta 对象，可安全渲染", () => {
    for (const bad of [null, undefined, 42, "x", { meta: "y", nodes: "z" }]) {
      const w = normalizeWorld(bad);
      assert.ok(w.meta && typeof w.meta === "object");
      for (const k of ["factions", "nodes", "edges", "decor", "terrainOverrides", "units"] as const)
        assert.ok(Array.isArray(w[k]), `${k} 应为数组`);
    }
  });
  it("派系颜色只留 #rgb / #rrggbb：它会写进界面的 CSS，url(…) 会让打开别人的图时向外发请求", () => {
    const of = (color: unknown): unknown => normalizeWorld({ meta: {}, nodes: [], edges: [], factions: [{ id: "f", 名称: "甲", color }] }).factions[0].color;
    for (const ok of ["#c33", "#CC3344"]) assert.strictEqual(of(ok), ok);
    for (const bad of ["url(https://x.example/a)", "#c33 url(https://x.example/a)", "red", "var(--x)", "", 7, { a: 1 }, ["#c33"]]) assert.strictEqual(of(bad), undefined, String(bad));
    assert.ok(!("color" in normalizeWorld({ meta: {}, nodes: [], edges: [], factions: [{ id: "f", 名称: "甲" }] }).factions[0]), "本来没有的不添键");
  });
  it("收敛：第二次规范化起是不动点（首轮 v0.9 迁移的事件点要到次轮才补 evtype——旧版原语义）", () => {
    const raw = { meta: {}, nodes: [{ id: "a", type: "vassalseat", lon: 1, lat: 2 }],
      events: [{ id: "e1", at: "a", year: 3000 }], units: [{ id: "u", kind: "cav", track: [{ t: 2, lon: 0, lat: 0 }, { t: 1, lon: 1, lat: 1 }] }] };
    const J = (x: unknown) => JSON.parse(JSON.stringify(x));
    const once = J(normalizeWorld(J(raw)));
    const twice = J(normalizeWorld(J(once)));
    const thrice = J(normalizeWorld(J(twice)));
    assert.deepStrictEqual(thrice, twice);
    // 首轮 → 次轮唯一的差异 = 迁移事件点补上 evtype:battle
    const e1 = (once.nodes as { id: string }[]).findIndex(n => n.id === "e1");
    once.nodes[e1].evtype = "battle";
    assert.deepStrictEqual(once, twice);
  });
  it("部队航点按日戳升序，稳定排序保留同刻相对顺序", () => {
    const w = normalizeWorld({ meta: {}, nodes: [], units: [{ id: "u", kind: "inf",
      track: [{ t: 3, tag: "c" }, { t: 1, tag: "a" }, { t: 3, tag: "d" }, { t: 2, tag: "b" }] }] });
    assert.deepStrictEqual(w.units[0].track.map(p => (p as { tag?: string }).tag), ["a", "b", "c", "d"]);
  });
  it("防御过滤：剔除数组里的非对象成员（否则 activeAt/sort/渲染对 null 崩）", () => {
    // 加载他人分享的坏档：各数组混入 null/标量；normalize 后应只剩合法对象成员，且不抛
    const w = normalizeWorld({
      meta: {},
      nodes: [null, { id: "a", type: "city", lon: 1, lat: 2, owners: [null, { faction: "f" }], ops: [null, { kind: "attack", pts: [[1, 2], [3, 4]] }] }, 42],
      edges: [null, { from: "a", to: "a", type: "road" }],
      units: [{ id: "u", kind: "inf", track: [null, { t: 1, lon: 0, lat: 0 }, "x"] }],
      factions: [{ id: "f", paint: [null, { cells: [null, [1, 2]] }] }],
      terrainOverrides: [null, { lon: 1, lat: 2, t: "water" }],
      heightOverrides: [null, { lon: 1, lat: 2, dh: 0.1 }]
    });
    assert.deepStrictEqual(w.nodes.map(n => n.id), ["a"], "非对象地点被剔除");
    assert.strictEqual(w.nodes[0].owners!.length, 1);
    assert.strictEqual(w.nodes[0].ops!.length, 1);
    assert.strictEqual(w.edges.length, 1);
    assert.strictEqual(w.units[0].track.length, 1, "非对象航点被剔除");
    assert.strictEqual(w.factions[0].paint!.length, 1);
    assert.deepStrictEqual(w.factions[0].paint![0].cells, [[1, 2]], "非数组格被剔除");
    assert.strictEqual(w.terrainOverrides.length, 1);
    assert.strictEqual(w.heightOverrides!.length, 1);
  });
  it("防御过滤：heightOverrides 非数组则删键（保持旧档不落多余空键）", () => {
    assert.ok(!("heightOverrides" in normalizeWorld({ meta: {}, heightOverrides: "x" })));
    assert.ok(!("heightOverrides" in normalizeWorld({ meta: {} })), "本无此键者规范化后仍无");
  });
  it("防御过滤：无效 meta.bbox 剔键（消费方回退默认范围——validate 提示以此为实），合法者保留", () => {
    for (const bad of [42, "x", [], { lonMin: 1, lonMax: 0, latMin: 0, latMax: 1 },   // 序反
      { lonMin: 0, lonMax: 10, latMin: 5, latMax: 5 },                                 // 退化（min=max）
      { lonMin: NaN, lonMax: 10, latMin: 0, latMax: 5 }, { lonMin: "a", lonMax: 10, latMin: 0, latMax: 5 }])
      assert.ok(!("bbox" in normalizeWorld({ meta: { bbox: bad } }).meta), `无效 bbox 应剔键：${JSON.stringify(bad)}`);
    const ok = { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 };
    assert.deepStrictEqual(normalizeWorld({ meta: { bbox: { ...ok } } }).meta.bbox, ok, "合法 bbox 原样保留");
    assert.ok(!("bbox" in normalizeWorld({ meta: {} }).meta), "本无此键者规范化后仍无");
  });
  it("连线与作战线的 id：没写的按次序补、写重了的后一条另给，写了的不动；同一份档每次一样，再过一遍不变", () => {
    const J = (x: unknown) => JSON.parse(JSON.stringify(x));
    const L = [[1, 1], [2, 2]], raw = { meta: {}, nodes: [{ id: "v", type: "event", ops: [{ id: "a", pts: L }, { pts: L }] }, { id: "u", type: "event", ops: [{ id: "a", pts: L }] }], ops: [{ id: "op_m1", pts: L }, { id: 5, pts: L }],
      edges: [{ type: "road" }, { id: "x", type: "road" }, { id: "x", type: "road" }, { id: "e_m0", type: "road" }, { id: "", type: "road" }] };
    const w = normalizeWorld(J(raw)), ids = (q: typeof w) => [q.edges.map(e => e.id), ...q.nodes.map(n => n.ops!.map(o => o.id)), q.ops!.map(o => o.id)];
    assert.deepStrictEqual(ids(w), [["e_m1", "x", "e_m2", "e_m0", "e_m4"], ["a", "op_m2"], ["op_m3"], ["op_m1", "5"]]);
    assert.deepStrictEqual(ids(normalizeWorld(J(raw))), ids(w));
    assert.deepStrictEqual(J(normalizeWorld(J(w))), J(w));
  });
  it("自由画河 pts：合法折线保留、非法坐标剔除、不足 2 点删键；旧 from/to 边不受影响", () => {
    const w = normalizeWorld({ meta: {}, edges: [
      { type: "river", pts: [[100, 30], [105, 31], [110, 33]] },
      { type: "river", pts: [[1, 2], ["x", 3], [4, 5], [6, "y"]] },   // 非法坐标行剔除 → 剩 2 点
      { type: "river", pts: [[1, 2]] },                                // 不足 2 点 → 删键
      { type: "road", from: "a", to: "b" }                             // 经典边无 pts
    ] });
    assert.deepStrictEqual(w.edges[0].pts, [[100, 30], [105, 31], [110, 33]]);
    assert.deepStrictEqual(w.edges[1].pts, [[1, 2], [4, 5]]);
    assert.ok(!("pts" in w.edges[2]), "不足 2 点应删键");
    assert.ok(!("pts" in w.edges[3]) && w.edges[3].from === "a", "经典边不受影响");
  });
  it("作战线 ops[].pts：非法坐标剔除、有效点不足 2 剔整条（渲染/拾取对 null 成员会崩）", () => {
    const w = normalizeWorld({ meta: {}, nodes: [{ id: "e", type: "event", lon: 1, lat: 2, ops: [
      { kind: "attack", pts: [[100, 30], null, [110, 33], ["x", 1]] },   // 剔 2 个非法成员 → 剩 2 点保留
      { kind: "defense", pts: [[1, 2], null] },                          // 有效点不足 2 → 整条剔除
      { kind: "attack", pts: 7 }                                         // pts 非数组 → 剔除（旧行为）
    ] }] });
    assert.strictEqual(w.nodes[0].ops!.length, 1);
    assert.deepStrictEqual(w.nodes[0].ops![0].pts, [[100, 30], [110, 33]]);
  });
  it("assets（自定义印章）：合法保留、非法/空删键；旧档无此键仍无", () => {
    const w = normalizeWorld({ meta: {}, assets: [
      { id: "s1", src: "data:x", w: 10, h: 10 },
      { id: "s2" },              // 缺 src → 剔
      "junk"                     // 非对象 → 剔
    ] });
    assert.strictEqual((w.assets || []).length, 1);
    assert.strictEqual(w.assets![0].id, "s1");
    assert.ok(!("assets" in normalizeWorld({ meta: {}, assets: [] })), "空数组删键");
    assert.ok(!("assets" in normalizeWorld({ meta: {} })), "本无此键仍无");
    assert.ok(!("assets" in normalizeWorld({ meta: {}, assets: "x" })), "非数组删键");
  });
  it("v0.9 events 迁移：转事件点、字段删除、同 id 不重复迁移", () => {
    const w = normalizeWorld({ meta: {}, nodes: [{ id: "n1", type: "city", lon: 10, lat: 20 }],
      events: [{ id: "e1", at: "n1", year: 3000 }, { id: "e1", at: "n1", year: 3001 }] });
    assert.ok(!("events" in w));
    const evs = w.nodes.filter(n => n.type === "event");
    assert.strictEqual(evs.length, 1);
    assert.strictEqual(evs[0].year, 3000);
    assert.strictEqual(evs[0].lon, 10.4);
  });
  it("blankWorld：说明/版本固定，视角落 bbox 中心，auto 才带种子", () => {
    const bb = { lonMin: 100, lonMax: 120, latMin: 20, latMax: 40 };
    const a = blankWorld({ 名称: "甲", worldModel: "sphere", planetRadiusKm: 10000, terrain: "auto", genSeed: 7, genStyle: "continent", bbox: bb }, "2026-07-04");
    assert.strictEqual(a.meta.更新, "2026-07-04");
    assert.strictEqual(a.meta.view!.lon0, 110);
    assert.strictEqual(a.meta.genSeed, 7);
    const b = blankWorld({ 名称: "乙", worldModel: "sphere", planetRadiusKm: 10000, terrain: "sample", bbox: bb }, "2026-07-04");
    assert.ok(!("genSeed" in b.meta));
  });
  it("countsOf：事件点不计入地点数；战术图带 ⚔ 徽标与部队数", () => {
    assert.deepStrictEqual(countsOf({ nodes: [{ type: "city" }, { type: "event" }], factions: [] }), { nodes: 1, events: 1, factions: 0 });
    assert.deepStrictEqual(countsOf({ meta: { mapKind: "tactical" }, nodes: [], units: [{}, {}] }), { nodes: 0, events: 0, factions: 0, tac: 1, units: 2 });
  });
  it("safeName 不产非法文件名字符", () => {
    assert.ok(!/[\/:*?"<>|\n\r\t]/.test(safeName('战/图:第"一"卷')));
    assert.strictEqual(safeName(undefined), "未命名");
  });
});

describe("存档校验 validateWorld", () => {
  it("最小有效世界 ok，无警告", () => {
    const r = validateWorld({ meta: {}, nodes: [] });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.warnings, []);
  });
  it("旧版导入门槛：非对象 / 无 meta / nodes 非数组 = fatal", () => {
    for (const bad of [null, [], "x", { nodes: [] }, { meta: {} }, { meta: {}, nodes: "x" }])
      assert.strictEqual(validateWorld(bad).ok, false, JSON.stringify(bad));
  });
  it("数组成员不是对象 = fatal（打开即崩的结构）", () => {
    const r = validateWorld({ meta: {}, nodes: [null] });
    assert.strictEqual(r.ok, false);
    assert.match(r.fatal[0].path, /nodes\[0\]/);
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], units: [3] }).ok, false);
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], events: ["x"] }).ok, false);
  });
  it("悬空引用/未知类型/坏时段 = 仅警告，不拦截打开", () => {
    const r = validateWorld({ meta: {}, factions: [{ id: "f1", color: "红" }],
      nodes: [{ id: "a", type: "city", lon: 1, lat: 2, faction: "没有" }, { id: "a", type: "怪", lon: NaN, lat: 2, since: "三千年" }],
      edges: [{ from: "a", to: "无", type: "路" }] });
    assert.strictEqual(r.ok, true);
    const text = r.warnings.map(i => i.path + i.msg).join("|");
    for (const frag of ["color", "没有", "重复", "无效", "since", "edges[0].to", "edges[0].type"])
      assert.ok(text.includes(frag), `应含警告片段 ${frag}：${text}`);
  });
  it("作战线坏成员/坏折线 = 仅警告（normalize 剔除后照常打开）", () => {
    const r = validateWorld({ meta: {}, nodes: [{ id: "e", type: "event", lon: 1, lat: 2,
      ops: [{ kind: "attack", pts: [[1, 2], null] }, null, { kind: "attack", pts: [[1, 2], [3, 4]] }] }] });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.warnings.filter(i => i.path.includes(".ops[")).length, 2, "坏折线+非对象成员各 1 条；合法 op 不受累");
  });
  it("红线：normalizeWorld 能整形的输入绝不报 fatal", () => {
    for (const fixable of [{ meta: "x", nodes: [] }, { meta: {}, nodes: [], factions: "坏", events: { 不是: "数组" } }])
      assert.strictEqual(validateWorld(fixable).ok, true, JSON.stringify(fixable));
  });
  it("物理标定（2026-08 审查修正）：非正的半径/每度里程——validate 提示、normalize 剔键回默认", () => {
    const r = validateWorld({ meta: { planetRadiusKm: -6371, kmPerDeg: Infinity }, nodes: [] });
    assert.strictEqual(r.ok, true, "旧档无损红线：只提示不拒开");
    assert.strictEqual(r.warnings.filter(i => i.path === "meta.planetRadiusKm" || i.path === "meta.kmPerDeg").length, 2);
    const w = normalizeWorld({ meta: { planetRadiusKm: -6371, kmPerDeg: Infinity }, nodes: [] });
    assert.ok(!("planetRadiusKm" in w.meta) && !("kmPerDeg" in w.meta), "无效值剔键");
    assert.ok(distKm(w.meta, 0, 0, 1, 0) > 0, "剔键后距离按默认半径、恒为正");
    const ok = normalizeWorld({ meta: { planetRadiusKm: 6371, kmPerDeg: 111 }, nodes: [] });
    assert.strictEqual(ok.meta.planetRadiusKm, 6371, "合法值原样保留");
    assert.strictEqual(ok.meta.kmPerDeg, 111);
  });
  it("heightOverrides 成员字段提示：非数字 lon/lat/dh 报 warning（应用端自会跳过，不 fatal）", () => {
    const r = validateWorld({ meta: {}, nodes: [],
      heightOverrides: [{ lon: 1, lat: 2, dh: 0.5 }, { lon: "x", lat: 2, dh: 0.5 }, { lon: 1, lat: 2 }] });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.warnings.filter(i => i.path.startsWith("heightOverrides")).length, 2, "坏成员各报一条；合法项不受累");
  });
  /* ⚠ 仓库根的示例战术图属**使用产物**，会被作者删掉重做（2026-08-20 三张即如此）——
     故这条把关做成「文件在就验、不在就跳过」：新图放回原名即自动恢复把关，不必回来改测试。 */
  it("真史示例世界：零 fatal（井陉之战战术图）", (t) => {
    const f = new URL("../../井陉之战-战术.json", import.meta.url);
    if (!existsSync(f)) return t.skip("示例图不在（重做中）");
    assert.deepStrictEqual(validateWorld(JSON.parse(readFileSync(f, "utf8"))).fatal, []);
  });
  /* 原型键名对抗（2026-08）：查表的键名也是用户数据。`k in TABLE` / `TABLE[k] || 缺省` 沿原型链
     取得到 toString/constructor/__proto__ 这些继承成员，于是校验说「认识这个键」、缺省又兜不住
     （函数是真值）。现有测试只锁了「normalize 能整形 ⇒ 不 fatal」这一个方向，缺的正是反向性质：
     **校验说 ok ⇒ 开图不崩、判据不撒谎**。判据收在 core/util.tget 一处。 */
  const PROTO_KEYS = ["toString", "valueOf", "constructor", "hasOwnProperty", "__proto__", "isPrototypeOf",
    "propertyIsEnumerable", "toLocaleString", "__defineGetter__", "__lookupGetter__"];
  it("原型键名：查表判据不认继承成员（校验照常给出「未知××」警告）", () => {
    for (const k of PROTO_KEYS) {
      assert.strictEqual(isValidTerrain(k), false, `isValidTerrain(${k}) 应为假`);
      assert.strictEqual(isValidTerrain("plain/" + k), false, `isValidTerrain(plain/${k}) 应为假`);
      assert.deepStrictEqual(parseComposite(k), ["plain", "none"], `parseComposite(${k}) 应回落`);
      assert.deepStrictEqual(parseComposite("plain/" + k), ["plain", "none"]);
      assert.strictEqual(certaintyStyle(k, "node").名, null, `certaintyStyle(${k}) 应按确证`);
      const w = { meta: {}, nodes: [{ id: "a", type: k, lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 4, certainty: k }],
        edges: [{ from: "a", to: "b", type: k }], decor: [{ id: "d", kind: k, lon: 1, lat: 2 }],
        units: [{ id: "u", kind: k, track: [] }], terrainOverrides: [{ lon: 1, lat: 2, t: k }] };
      const r = validateWorld(w);
      assert.strictEqual(r.ok, true, `${k}：不该 fatal（旧档无损打开红线）`);
      const text = r.warnings.map(i => i.path).join("|");
      for (const frag of ["nodes[0].type", "nodes[1].certainty", "edges[0].type", "decor[0].kind", "units[0].kind", "terrainOverrides[0].t"])
        assert.ok(text.includes(frag), `${k}：应报「${frag} 未知」，实得 ${text}`);
    }
  });
  /* 2D 上下文替身：drawDecor 只调这些方法、属性一律可写——够锁住「选中即崩」那条链
     （PRIM_BOX[kind] 取到继承来的函数、对着它解构 → TypeError → 每帧「⚠ 渲染帧异常」）。 */
  const fakeCtx = (): CanvasRenderingContext2D => new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) => (k in t ? t[k] : () => {}),
    set: (t, k, v) => { t[k] = v; return true; }
  }) as unknown as CanvasRenderingContext2D;
  it("原型键名：校验放行的档 normalize + 建网格 + 拾取 + 绘制全不崩", () => {
    for (const k of PROTO_KEYS) {
      const w = normalizeWorld({ meta: { bbox: { lonMin: 0, lonMax: 4, latMin: 0, latMax: 4 } },
        nodes: [{ id: "a", type: k, lon: 1, lat: 2 }, { id: "b", type: "city", lon: 3, lat: 2 }],
        edges: [{ from: "a", to: "b", type: k }], decor: [{ id: "d", kind: k, lon: 2, lat: 2 }],
        units: [{ id: "u", kind: k, track: [] }], terrainOverrides: [{ lon: 1, lat: 2, t: k }] });
      assert.strictEqual(typeof w.nodes[0].type, "string", `${k}：地点类型不该被写成继承来的对象/函数`);
      const g = buildGridCells(w.meta, w.terrainOverrides, 0);   // 开图必经：原先 canonComposite 在此 TypeError＝整张图再打不开
      assert.strictEqual(terrainProps(g.cells[2][1]).land > 0, true, `${k}：涂改格的通行代价不该是 NaN`);
      const cam: Camera = { lon0: 2, lat0: 2, degPerPx: 0.05, w: 200, h: 200, flat: false };
      // 未知印章仍可点选＝既定设计（PRIM_BOX_DEF 头注：旧档/未来基元取包络上界，选得中才修得掉）；
      // 要锁的是它被选中时不再崩——原先 DECOR_BASE[kind] 是函数使 s=NaN，选中即解构继承来的函数。
      const d = pickDecor(cam, w.meta, w, 0, 100, 100);
      assert.ok(d, `${k}：未知印章仍应可点选（否则改不掉它）`);
      assert.doesNotThrow(() => drawDecor(fakeCtx(), cam, w, 0, 1, { id: d!.id, ids: null }), `${k}：选中未知印章不该抛`);
      assert.strictEqual(pickEdge(cam, w.meta, w, 0, 100, 100), null, `${k}：画不出来的连线不该点得中（拾取绘制同源）`);
    }
  });
  it("量级闸：超大数组 / 超大 bbox 跨度 = fatal（防损坏或恶意分享档冻结）", () => {
    const huge = new Array(200001).fill({ id: "x", type: "city", lon: 1, lat: 2 });
    assert.strictEqual(validateWorld({ meta: {}, nodes: huge }).ok, false, "20 万+地点应 fatal");
    assert.strictEqual(validateWorld({ meta: { bbox: { lonMin: 0, lonMax: 9000, latMin: 0, latMax: 1 } }, nodes: [] }).ok, false, "经度跨度过大应 fatal");
    // 正常量级（数千地点、±180/±85）不受影响
    assert.strictEqual(validateWorld({ meta: { bbox: { lonMin: -180, lonMax: 180, latMin: -85, latMax: 85 } },
      nodes: new Array(5000).fill({ id: "x", type: "city", lon: 1, lat: 2 }) }).ok, true);
  });
});

describe("战场表达（柱B）：微地物/工事线/主帅", () => {
  it("微地物六类完备：记号/名/rank/属性模板齐（防白名单豁免空转）", () => {
    for (const t of ["camp", "pass", "bridge", "summit", "manor", "site"]) {
      const s = NODE_STYLE[t];
      assert.ok(s && s.名 && s.shape && s.r > 0, `${t} 样式不全`);
      assert.ok(s.rank >= 0 && s.rank <= 4, `${t} rank 越出 RANK_ZOOM 域`);
      assert.ok(typeof NODE_TMPL[t] === "string" && NODE_TMPL[t].includes("："), `${t} 缺属性模板`);
    }
  });
  /* 地点四类（2026-07-30）：落点 chips 由 16 型收成 4 类，具体型在表单里改。这条锁「覆盖闭合」——
     新增地点类型若漏归类，落点 chips 与表单下拉都摸不到它（同 wall 漏进 IMPL_LAYERS 之症）。 */
  it("地点四类覆盖闭合：除事件点/标注外每型恰属一类，默认型在本类内", () => {
    const seen = new Map<string, string>();
    assert.deepStrictEqual(NODE_CAT_ORDER.slice().sort(), Object.keys(NODE_CATS).sort(), "类别表与序表须同集");
    for (const k of NODE_CAT_ORDER) {
      const c = NODE_CATS[k];
      assert.ok(c.types.includes(c.def), `${k} 的默认型 ${c.def} 不在本类`);
      for (const t of c.types) {
        assert.ok(NODE_STYLE[t], `${k} 列了不存在的类型 ${t}`);
        assert.strictEqual(seen.get(t), undefined, `${t} 被 ${seen.get(t)} 与 ${k} 重复收入`);
        seen.set(t, k);
        assert.strictEqual(nodeCatOf(t), k);
      }
    }
    for (const t of NODE_TYPES) {
      if (t === "event" || t === "label") { assert.strictEqual(nodeCatOf(t), null, `${t} 不该入四类（各有专属入口）`); continue; }
      assert.ok(seen.has(t), `地点类型 ${t} 没归类＝落点 chips 与表单下拉都摸不到它`);
    }
    assert.strictEqual(NODE_CATS.settle.def, "city", "定居点默认型须为城市＝旧缺省落点行为逐位");
    assert.strictEqual(nodeCatOf("vassalseat"), null, "旧类型未归类＝表单回退全量下拉（不锁死）");
  });
  it("工事线型与指挥兵种就位（渲染先行，寻路不吃 wall）", () => {
    assert.deepStrictEqual(EDGE_STYLE.wall, { color: "#55504a", w: 2.8, 名: "工事" });
    assert.deepStrictEqual(UNIT_KINDS.cmd, { 名: "指挥", glyph: "帅", v: 60, arm: "land" });
  });
  it("朝向手柄：在箭头尖外沿朝向方向，绘制与拾取同源，7px 内命中、外围不中；有没有前沿线都有，未选中不拾取", () => {
    const cam: Camera = { lon0: 0, lat0: 0, degPerPx: 0.0001, w: 800, h: 600, flat: true };
    const meta = { worldModel: "flat", kmPerDeg: 111.19, mapKind: "tactical" } as Meta;
    const w = { meta, factions: [], nodes: [], edges: [], decor: [],
      units: [{ id: "a", 名称: "阵", kind: "linf", frontKm: 2, depthKm: 0.4, track: [{ t: 0, lon: 0, lat: 0, facing: 0 }] },
              { id: "b", 名称: "点", kind: "linf", track: [{ t: 0, lon: 0.02, lat: 0, facing: 0 }] }] } as unknown as World;
    const handleOf = (ww: World, id: string): [number, number] => {
      const lay = layoutUnits(cam, meta, ww, 0, null), s2 = [...lay.singles, ...lay.lifted].find(q => q.u.id === id)!;
      return facingHandlePx(spotArrow(cam, meta, s2, 0, true)!);
    };
    const spot = unitSpots(cam, meta, w, 0).find(s2 => s2.u.id === "a")!;
    assert.ok(spot.foot, "2km 正面在此缩放下该出前沿线");
    const [hx, hy] = handleOf(w, "a");
    assert.ok(hy < spot.y, "朝向 0°＝正北，手柄在部队位置之上");
    assert.ok(Math.abs(hx - spot.x) < 0.5, "正北时手柄与部队位置同一竖线");
    assert.ok(pickFacingHandle(cam, meta, w, 0, hx, hy, "a"), "手柄中心命中");
    assert.ok(pickFacingHandle(cam, meta, w, 0, hx + 6, hy, "a"), "7px 内命中");
    assert.strictEqual(pickFacingHandle(cam, meta, w, 0, hx + 12, hy, "a"), null, "7px 外不中");
    const [bx, by] = handleOf(w, "b");
    assert.ok(pickFacingHandle(cam, meta, w, 0, bx, by, "b"), "没有前沿线的部队也有朝向手柄（在它的箭头尖外）");
    assert.strictEqual(pickFacingHandle(cam, meta, w, 0, hx, hy, "b"), null, "别人的手柄位置不算");
    assert.strictEqual(pickFacingHandle(cam, meta, w, 0, hx, hy, null), null, "未选中＝不拾取");
    const east = { ...w, units: [{ ...(w.units![0] as object), track: [{ t: 0, lon: 0, lat: 0, facing: 90 }] }] } as unknown as World;
    const [ex, ey] = handleOf(east, "a");
    assert.ok(ex > spot.x && Math.abs(ey - spot.y) < 0.5, "朝向 90°＝正东，手柄转到部队位置右侧");
  });
  it("现代兵种另立一表：与古代表键不相交、合表按 id 解析、符号互不相同、附表的键都在合表里", () => {
    assert.strictEqual(Object.keys(MODERN_KINDS).length, 30, "陆军九 + 空军五 + 海军十六");
    for (const k of Object.keys(MODERN_KINDS)) assert.ok(!UNIT_KINDS[k], `现代键「${k}」与古代表撞了——撞了就无从按 id 解析`);
    assert.strictEqual(Object.keys(ALL_KINDS).length, Object.keys(UNIT_KINDS).length + 30);
    const glyphs = Object.values(ALL_KINDS).map(d => d.glyph);
    assert.strictEqual(new Set(glyphs).size, glyphs.length, "合表内符号必须互不相同（图上靠它认兵种）");
    for (const [k, d] of Object.entries(MODERN_KINDS)) {
      assert.ok(["land", "water", "air"].includes(d.arm), `「${k}」移动方式非法`);
      assert.ok(d.v > 0 && d.名, `「${k}」速度或名缺`);
    }
    for (const k of FIRE_DIRECT_KIND) {
      assert.ok(ALL_KINDS[k], `火力缺省表里的「${k}」不在合表里`);
      assert.ok(!UNIT_KINDS[k], `古代兵种「${k}」不得进直射缺省表——旧档缺键必须仍是曲射`);
      assert.ok(!ALL_KINDS[k].noFire, `「${k}」无火力却列了直射缺省`);
    }
    for (const k of Object.keys(EYE_M_KIND)) assert.ok(ALL_KINDS[k], `观察高度表里的「${k}」不在合表里`);
  });
  it("火力缺省随兵种：缺键查表、显式 direct/arc 优先、古代兵种缺键仍是曲射", () => {
    assert.strictEqual(unitFireDirect({ id: "a", kind: "marmor", track: [] }), true, "装甲缺键＝直射");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "mart", track: [] }), false, "火炮缺键＝曲射");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "rng", track: [] }), false, "古代远程缺键＝曲射（2026-09-09 拍板不破）");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "marmor", fire: "arc", track: [] }), false, "显式曲射压过兵种缺省");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "mart", fire: "direct", track: [] }), true, "显式直射压过兵种缺省");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "__proto__", track: [] }), false, "原型键不得当成直射兵种");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "mbmb", fire: "arc", track: [] }), true, "飞行部队恒直射（从飞行高度按视线判）");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "log", arm: "air", track: [] }), true, "可选移动方式选了飞行也算");
    assert.strictEqual(unitFireDirect({ id: "a", kind: "air", fire: "arc", track: [] }), true, "古代飞行部队（已发布旧档）显式曲射也读作直射");
  });
  it("飞行高度（unitAltAt）：航点声明回溯再回落基线、航段内按两端生效值线性插值、一端缺就取起点、全无＝null", () => {
    const tr = (...pts: [number, number?][]) => pts.map(([t, altM]) => ({ t, lon: 100, lat: 30, ...(altM != null ? { altM } : {}) }));
    const u = { id: "j", kind: "mftr", altM: 1000, track: tr([0], [10, 3000], [20], [30, 500]) };
    assert.strictEqual(unitAltAt(u, 0), 1000, "首航点未声明＝基线");
    assert.strictEqual(unitAltAt(u, 5), 2000, "基线 → 3000 线性爬升");
    assert.strictEqual(unitAltAt(u, 15), 3000, "未声明的航点沿用 3000（平飞）");
    assert.strictEqual(unitAltAt(u, 25), 1750, "3000 → 500 线性下滑");
    assert.strictEqual(unitAltAt(u, 40), 500, "末航点后停在末值");
    assert.strictEqual(unitAltAt(u, -1), null, "未入场");
    const late = { id: "k", kind: "mftr", track: tr([0], [10, 3000]) };
    assert.strictEqual(unitAltAt(late, 5), null, "起点无高度（无基线）＝不判，不从后面的声明倒推");
    assert.strictEqual(unitAltAt(late, 10), 3000);
    assert.strictEqual(unitAltAt({ id: "z", kind: "mftr", altM: 0, track: tr([0]) }, 0), 0, "海拔 0 合法");
    assert.strictEqual(unitAltAt({ id: "z", kind: "mftr", altM: -5, track: tr([0]) }, 0), null, "负值不算声明");
  });
  it("地点视域缺省：火力圈缺键＝曲射（旧档据点圈）、观察高度按类型表且显式 0 合法、原型键不命中", () => {
    assert.strictEqual(rangeDirect({ km: 3 }), false, "旧档缺键＝曲射");
    assert.strictEqual(rangeDirect({ km: 3, fire: "direct" }), true);
    for (const k of Object.keys(EYE_M_NODE)) assert.ok(NODE_STYLE[k], `观察高度表里的「${k}」不是地点类型`);
    const at = (type: string, eyeM?: unknown) => nodeEyeM({ id: "n", type, lon: 0, lat: 0, ...(eyeM !== undefined ? { eyeM } : {}) } as WorldNode);   // 存档值可能是任何东西
    assert.strictEqual(at("fortress"), EYE_M_NODE.fortress);
    assert.strictEqual(at("city"), EYE_M, "未列类型取站立的人");
    assert.strictEqual(at("fortress", 0), 0, "显式 0＝伏地");
    assert.strictEqual(at("fortress", "坏"), EYE_M_NODE.fortress, "坏值回落缺省");
    assert.strictEqual(at("__proto__"), EYE_M, "原型键不得命中");
  });
  it("兵种换代：旧键全可解析、新表恰十四类、旧速度与移动方式由 normalizeWorld 就地保住", () => {
    assert.strictEqual(Object.keys(UNIT_KINDS).length, 14);
    for (const [old, lg] of Object.entries(LEGACY_KIND)) {
      assert.ok(UNIT_KINDS[lg.to], `旧兵种「${old}」的迁移目标「${lg.to}」须在新表里`);
      assert.ok(!UNIT_KINDS[old], `旧键「${old}」不该同时留在新表里——否则迁移永不触发`);
    }
    /* 三种情形各一：速度与新键不同（修士 150·飞行→落显式键）／相同（骑兵 60→不落，档形不因升级变胖）／
       旧键原样存活（飞舟 air 即新的飞行部队，同键同速同军种＝逐位不变，故根本不进迁移表） */
    const w = normalizeWorld({ meta: {}, units: [{ id: "a", kind: "mage" }, { id: "b", kind: "cav" }, { id: "c", kind: "air" }] });
    assert.deepStrictEqual(w.units.map(u => [u.kind, u.speed, u.arm]),
      [["spec", 150, "air"], ["lcav", undefined, "land"], ["air", undefined, "air"]]);
  });
  /* 移动方式（旧称军种）只对编制上真有陆运/水运/空运之分的兵种可选（2026-07-31 用户点单）：
     判据只在 armOptional 一处——表单显隐与 applyUnitForm 的删键同走它，漏一个即「换了兵种却留着
     够不着又相矛盾的水行」。 */
  it("移动方式可选集：骑兵/舰船等由本体决定不给选项，后勤/运输/侦察/特殊/指挥才可另择", () => {
    for (const k of ARM_OPT_KINDS) assert.ok(UNIT_KINDS[k], `可选集里的「${k}」须是真兵种`);
    for (const k of ["log", "trans", "scout", "spec", "cmd"]) assert.strictEqual(armOptional(k), true, k);
    for (const k of ["linf", "hinf", "lcav", "hcav", "rng", "comb", "siege", "navy", "air"])
      assert.strictEqual(armOptional(k), false, `${k} 的移动方式由本体决定`);
    assert.strictEqual(armOptional("未知兵种"), false);
    assert.deepStrictEqual(UNIT_KINDS.trans, { 名: "运输", glyph: "▤", v: 20, arm: "land", noFire: true });
  });
  it("逐航点存量：兵力/速度/士气自该航点起生效，未声明＝沿用而非回默认", () => {
    const u = {
      id: "u1", kind: "linf", strength: 100000, morale: 80,
      track: [{ t: 0, lon: 0, lat: 0 }, { t: 1, lon: 0, lat: 0, strength: 30000, speed: 40, morale: 0 }, { t: 2, lon: 0, lat: 0 }]
    } as unknown as import("../src/core/types.ts").Unit;
    assert.strictEqual(unitStrengthAt(u, 0), 100000, "首段用部队级基线");
    assert.strictEqual(unitStrengthAt(u, 1), 30000, "自该航点起改写");
    assert.strictEqual(unitStrengthAt(u, 2), 30000, "⚠ 下一航点未声明＝没变，打光的兵不会自己长回来");
    assert.strictEqual(unitSpeedAt(u, 0), 30, "速度三级回落：航点→部队→兵种表默认");
    assert.strictEqual(unitSpeedAt(u, 2), 40, "速度同样沿用");
    assert.strictEqual(unitMoraleAt(u, 0), 80);
    assert.strictEqual(unitMoraleAt(u, 2), 0, "士气 0＝崩溃是有意义的值，不能当空处理");
    assert.strictEqual(unitStrengthAt(u, -5), 100000, "未入场回落基线（回溯不到航点）");
    /* 占位符口径：只看**之前**的航点——所见即「这一格留空后会变成什么」 */
    assert.strictEqual(unitInheritedAt(u, 1, "strength"), 100000, "第 1 个航点若不声明则沿用基线");
    assert.strictEqual(unitInheritedAt(u, 2, "strength"), 30000, "第 2 个航点若不声明则沿用上一次声明");
  });
  it("兵力数值化：半数值不吞、显示按万折算、旧文本挪进说明不丢", () => {
    assert.strictEqual(parseStrength(" 8000 "), 8000);
    assert.strictEqual(parseStrength("8000骑"), null, "半数值＝整条不收：parseFloat 会悄悄取走 8000 丢掉「骑」");
    assert.strictEqual(parseStrength("数十万"), null);
    assert.strictEqual(parseStrength(0), null);
    assert.strictEqual(fmtStrength(450000), "45万");
    assert.strictEqual(fmtStrength(25000), "2.5万");
    assert.strictEqual(fmtStrength(10500), "1.05万");
    assert.strictEqual(fmtStrength(9999), "9999", "不足一万原样，「9.999千」反而更难读");
    assert.strictEqual(fmtStrength(undefined), "");
    assert.strictEqual(fmtStrength("号称二十万"), "号称二十万", "未经归一的旧数据原样返回，显示层不吞内容");
    const w = normalizeWorld({ meta: {}, units: [
      { id: "a", kind: "linf", strength: "号称二十万（实数无定论）", note: "旧注" },
      { id: "b", kind: "linf", strength: "25000" },
      { id: "c", kind: "linf", strength: "" }
    ] });
    assert.ok(!("strength" in w.units[0]), "非数值兵力删键");
    assert.strictEqual(w.units[0].note, "旧注\n兵力：号称二十万（实数无定论）", "史料注记挪进说明，接在既有说明之后");
    assert.strictEqual(w.units[1].strength, 25000, "数字串归一为数");
    assert.ok(!("strength" in w.units[2]), "空串＝无兵力");
    assert.ok(!("note" in w.units[2]), "空串不该留下一条空说明");
  });
  const VIEW = { w: 400, h: 300 };
  it("wallTeeth：直线等距布齿（起步 0.6×gap）、齿垂直于线、reverse 翻面", () => {
    const teeth = wallTeeth([[0, 0], [100, 0]], 9, 4.5, VIEW);
    assert.strictEqual(teeth.length, 11, "5.4 起每 9px 一齿至 95.4");
    close(teeth[0].x, 5.4); close(teeth[0].y, 0);
    close(teeth[0].tx, 5.4); close(teeth[0].ty, -4.5);   // 行进向右,左侧=屏幕上方（y 向下）
    const rev = wallTeeth([[0, 0], [100, 0]], 9, 4.5, VIEW, true);
    close(rev[0].ty, 4.5, 6);                             // 翻面=下方
  });
  it("wallTeeth：跨段累计弧长（拐角不重置步进）、<0.5px 短段跳过不崩", () => {
    const teeth = wallTeeth([[0, 0], [10, 0], [10, 0.1], [10, 40]], 9, 4.5, VIEW);
    assert.strictEqual(teeth.length, 5, "总弧长 50：5.4/14.4/23.4/32.4/41.4");
    const past = teeth.filter(t => t.y > 0.2);            // 拐角后落在竖段上的齿
    assert.strictEqual(past.length, 4);
    for (const t of past) { close(t.x, 10); close(t.tx, 14.5); }   // 行进向下,左侧=+x
  });
  it("wallTeeth：伸到屏外很远的线只布看得见的齿，齿位与从头走过来的一样", () => {
    const seenIn = (ts: { x: number; y: number }[]) => ts.filter(t => t.x >= 0 && t.x <= 400 && t.y >= 0 && t.y <= 300);
    /* 参照：整条线挪进一个装得下它的视口里走一遍，再挪回来 */
    const S = 2e6, all = (pts: [number, number][]) => seenIn(wallTeeth(pts.map(p => [p[0] + S, p[1] + S]), 9, 4.5, { w: 2 * S, h: 2 * S }).map(t => ({ x: t.x - S, y: t.y - S })));
    for (const pts of [[[0, 10], [1e6, 10]], [[-1e6, 10], [400, 10]], [[-90000, 20], [90, 20], [90, 200], [90000, 200]], [[5, 5], [300, 280]]] as [number, number][][]) {
      const got = wallTeeth(pts, 9, 4.5, VIEW), want = all(pts), seen = seenIn(got);
      assert.ok(got.length < 200, `布了 ${got.length} 个`);
      assert.strictEqual(seen.length, want.length);
      seen.forEach((t, i) => { close(t.x, want[i].x, 4); close(t.y, want[i].y, 4); });
    }
  });
  it("带逐点宽、两头落在水里的河：一端在天边也只切看得见的那截", () => {
    let calls = 0;
    const cam: Camera = { lon0: 0, lat0: 0, degPerPx: 0.001, w: 400, h: 300, flat: true }, meta = { worldModel: "flat", kmPerDeg: 111, bbox: { lonMin: -1, lonMax: 1, latMin: -1, latMax: 1 }, terrain: "plain", gridN: 20 } as Meta;
    const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, { set: (t, k, v) => { t[k as string] = v; return true; },
      get: (t, k) => k in t ? t[k as string] : () => { if (++calls > 20000) throw new Error("沿整条线切段"); } });
    const e = { type: "river", widthM: 80, ws: [80, 60, 60], pts: [[-0.1, 0], [0.1, 0.05], [1e4, 0.1]] }, grid = buildGridCells(meta, [{ lon: -0.1, lat: 0, t: "water" }], 0);
    drawEdges(ctx as unknown as CanvasRenderingContext2D, cam, meta, { meta, factions: [], nodes: [], decor: [], units: [], edges: [e] } as unknown as World, 0, new Map(), {}, null, grid);
    assert.ok(calls > 20);
  });
  it("validate：各线型都可用自由折线 pts；没有 pts 又没有两端的照旧警告", () => {
    for (const type of Object.keys(EDGE_STYLE)) {
      const ok = validateWorld({ meta: {}, nodes: [], edges: [{ type, pts: [[1, 1], [2, 2]] }] });
      assert.deepStrictEqual([ok.ok, ok.warnings], [true, []], type);
    }
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], edges: [{ type: "rail" }] }).warnings.length, 2, "两端都悬空");
  });
  it("轨道：深色线里嵌纸色短段；推断的深色线断开、每段里仍留一截纸色；道路折线逐点相连", () => {
    const cam: Camera = { lon0: 0, lat0: 0, degPerPx: 0.01, w: 400, h: 300, flat: true }, meta = { worldModel: "flat", kmPerDeg: 111 } as Meta;
    const run = (e: Record<string, unknown>) => {
      const log: { style: unknown; dash: number[]; pts: number }[] = []; let dash: number[] = [], n = 0;
      const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, { set: (t, k, v) => { t[k as string] = v; return true; },
        get: (t, k) => k in t ? t[k as string] : k === "setLineDash" ? (d: number[]) => { dash = d; } : k === "beginPath" ? () => { n = 0; } : k === "lineTo" || k === "moveTo" ? () => { n++; } : k === "stroke" ? () => { log.push({ style: t.strokeStyle, dash, pts: n }); } : () => {} });
      drawEdges(ctx as unknown as CanvasRenderingContext2D, cam, meta, { meta, factions: [], nodes: [], decor: [], units: [], edges: [e] } as unknown as World, 0, new Map(), {}, null, undefined);
      return log;
    };
    const pts = [[-1, 0], [0, 0.5], [1, 0]], sure = run({ type: "rail", pts }), guess = run({ type: "rail", pts, certainty: "inferred" });
    assert.deepStrictEqual(sure.map(s => [s.pts, s.dash.length]), [[3, 0], [3, 2]], "一道实线、一道短段");
    assert.strictEqual(sure[0].style, EDGE_STYLE.rail.color);
    assert.deepStrictEqual(guess.map(s => s.dash.length), [2, 2]);
    assert.strictEqual(guess[0].dash[0] + guess[0].dash[1], guess[1].dash[0] + guess[1].dash[1], "两层同一个周期，否则纸色会滑进断口里");
    assert.deepStrictEqual(run({ type: "road", pts }).map(s => s.pts), [3, 3]);
  });
});

describe("可靠性分级 certainty（柱B）", () => {
  it("缺键/未知值＝确证＝现渲染逐位（dash null · alpha 1 · 无问号）", () => {
    for (const v of [undefined, null, "", "确证", "sure", 3, {}]) {
      for (const k of ["node", "edge"] as const) {
        const s = certaintyStyle(v, k);
        assert.strictEqual(s.dash, null, `${String(v)} 不该改描边`);
        assert.strictEqual(s.alpha, 1);
        assert.strictEqual(s.query, false);
        assert.strictEqual(s.名, null);
      }
    }
  });
  it("推断=虚描不淡显；传说=虚描+淡显+问号；地点与连线虚线节奏各别", () => {
    const ni = certaintyStyle("inferred", "node"), ei = certaintyStyle("inferred", "edge");
    assert.deepStrictEqual(ni.dash, [3, 2.5]); assert.deepStrictEqual(ei.dash, [7, 5]);
    assert.strictEqual(ni.alpha, 1); assert.strictEqual(ni.query, false); assert.strictEqual(ni.名, "推断");
    const nl = certaintyStyle("legend", "node");
    assert.ok(nl.alpha < 1, "传说应淡显"); assert.strictEqual(nl.query, true); assert.strictEqual(nl.名, "传说");
  });
  it("同档同类返回同一对象（渲染热路径不在帧内分配）", () => {
    assert.strictEqual(certaintyStyle("legend", "node"), certaintyStyle("legend", "node"));
    assert.strictEqual(certaintyStyle(undefined, "node"), certaintyStyle("乱值", "edge"), "确证态共用同一常量");
    assert.notStrictEqual(certaintyStyle("legend", "node"), certaintyStyle("legend", "edge"));
  });
  it("validate：未知档位仅警告（按确证渲染），合法档位无警告", () => {
    const ok = validateWorld({ meta: {}, nodes: [{ id: "a", type: "city", lon: 1, lat: 2, certainty: "legend" }],
      edges: [], factions: [] });
    assert.deepStrictEqual(ok.warnings, []);
    const w = validateWorld({ meta: {}, nodes: [{ id: "a", type: "city", lon: 1, lat: 2, certainty: "存疑" }] });
    assert.strictEqual(w.ok, true);
    assert.ok(w.warnings.some(i => i.path.endsWith(".certainty")), "未知档位应有警告");
  });
});

describe("新图的侵蚀计算档", () => {
  it("新建的战略图与战术战场出生即手动档；存档里没有这个键的旧图仍按自动档读", () => {
    const strat = blankWorld({ 名称: "甲", worldModel: "sphere", terrain: "plain", bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } }, "d");
    const tac = blankTacticalWorld({ 名称: "乙", lon: 114, lat: 38, diaKm: 20, battleYear: 1 }, "d");
    assert.strictEqual(strat.meta.erode, "base");
    assert.strictEqual(tac.meta.erode, "base");
    assert.strictEqual(erodeMode(strat.meta), "base");
    assert.strictEqual(erodeMode({ ...strat.meta, erode: undefined }), "all", "缺键＝旧图，不许跟着新缺省变");
  });
});

describe("新建战术战场 blankTacticalWorld（柱B）", () => {
  const S = { 名称: "试战场", lon: 114, lat: 38, diaKm: 20, battleYear: 3000 };
  it("档形完整（空数组齐备）且过校验零 fatal——meta-only 会被导入校验拦死", () => {
    const w = blankTacticalWorld(S, "2026-07-28");
    for (const k of ["factions", "nodes", "edges", "decor", "terrainOverrides", "units"]) {
      assert.ok(Array.isArray((w as unknown as Record<string, unknown>)[k]), `${k} 应为数组`);
      assert.strictEqual(((w as unknown as Record<string, unknown[]>)[k]).length, 0);
    }
    assert.deepStrictEqual(validateWorld(w).fatal, []);
    assert.deepStrictEqual(validateWorld(w).warnings, []);
  });
  it("bbox 由中心＋直径推出（平面＝经纬跨度均分 dia/kmPerDeg）；中心即视角", () => {
    const w = blankTacticalWorld(S, "2026-07-28");
    const span = 20 / 111.19;
    close(w.meta.bbox!.lonMax - w.meta.bbox!.lonMin, span, 3);
    close(w.meta.bbox!.latMax - w.meta.bbox!.latMin, span, 3);
    close((w.meta.bbox!.lonMin + w.meta.bbox!.lonMax) / 2, 114, 3);
    assert.strictEqual(w.meta.view!.lon0, 114);
    assert.strictEqual(w.meta.mapKind, "tactical");
    assert.deepStrictEqual(w.meta.tacSpan, yearSpanT(calOf(), 3000));
  });
  it("直径钳进 TAC_DIA_KM（20～1000 km）；纬度钳 ±85；缺省键不落盘；起伏缺省 0.6", () => {
    assert.deepStrictEqual(blankTacticalWorld({ ...S, diaKm: 1 }, "d").meta.bbox, blankTacticalWorld({ ...S, diaKm: 20 }, "d").meta.bbox, "过小直径钳到 20km");
    assert.deepStrictEqual(blankTacticalWorld({ ...S, diaKm: 9e9 }, "d").meta.bbox, blankTacticalWorld({ ...S, diaKm: 1000 }, "d").meta.bbox, "过大直径钳到 1000 km");
    assert.strictEqual(TAC_DIA_KM[1], 1000);
    const tplAt = (d: number) => blankTacticalWorld({ ...S, terrain: "plain", diaKm: d, tpl: "valley", tplSeed: 3 }, "d").meta, t0 = tplAt(TPL_DIA_MAX_KM), t1 = tplAt(TPL_DIA_MAX_KM + 1);
    assert.ok(t0.terrain === "snapshot" && t0.tpl === "valley" && t0.tplSeed === 3, "战场模板到它的边长上限为止照给");
    assert.ok(t1.terrain === "plain" && t1.tpl === undefined && t1.tplSeed === undefined, "过了模板的边长上限不认模板、按空白平原建（带模板键而没有底稿的图不许出生）");
    const polar = blankTacticalWorld({ ...S, lat: 89 }, "d");
    assert.ok(polar.meta.bbox!.latMax <= 85 && polar.meta.view!.lat0 === 85);
    const m = blankTacticalWorld(S, "d").meta;
    for (const k of ["calendar", "contourM", "genSeed", "parent", "planetRadiusKm"]) assert.ok(!(k in m), `${k} 缺省不该落盘`);
    // 2026-08-08 改判：新战场起伏缺省 0.6——没有起伏＝类型与手雕高程都渲成光滑圆包（河洛实证）；显式 0＝有意全平仍不落盘
    assert.strictEqual(m.relief, 0.6, "起伏缺省 0.6 落盘");
    assert.strictEqual(m.terrain, "plain", "地形初稿缺省空白平原（自动生成在任何战场都是一座环海孤岛）");
    assert.ok(!("relief" in blankTacticalWorld({ ...S, relief: 0 }, "d").meta), "显式 0＝有意全平，不落盘");
    assert.strictEqual(blankTacticalWorld({ ...S, relief: 0.3 }, "d").meta.relief, 0.3, "显式值原样");
    const e = blankTacticalWorld({ ...S, calendar: { kind: "earth" }, contourM: 100, battleYear: -204 }, "d").meta;
    assert.deepStrictEqual(e.calendar, { kind: "earth" });
    assert.strictEqual(e.contourM, 100);
    assert.deepStrictEqual(e.tacSpan, yearSpanT(calOf({ kind: "earth" }), -204), "earth 历法的年区间");
  });
  it("战场恒平面（2026-08-13 尺度定形批,用户拍板「战术图取消球形星球设置」）：flat + kmPerDeg 缺省 111.19", () => {
    const m = blankTacticalWorld(S, "d").meta;
    assert.strictEqual(m.worldModel, "flat", "新战场恒平面——战场尺度曲率无意义,格子成真正的 100m 正方");
    assert.strictEqual(m.kmPerDeg, 111.19, "每度里程缺省地球级密度（平面世界必须显式,否则回落出厂半径换算）");
    assert.strictEqual(blankTacticalWorld({ ...S, kmPerDeg: 100 }, "d").meta.kmPerDeg, 100, "手编存档可覆写");
  });
  it("创建盖章 meta.gridN（⚠ 期望有意翻转:2026-08-12 曾裁定不落盘;2026-08-13 改「创建时定形」——密度是图的身份）", () => {
    const m = blankTacticalWorld(S, "d").meta;
    assert.strictEqual(m.gridN, autoGridN(m), "盖章值＝创建当刻的自动档解算（此后法则常数演进不动旧图）");
    assert.ok(m.gridN! >= 195 && m.gridN! <= 205, `20km 战场 ≈200 列（实得 ${m.gridN}）`);
    const cellM = gridStepDeg(m) * kmPerDeg(m) * 1000;
    assert.ok(Math.abs(cellM - 100) < 1.5, `格边恰 100m（实得 ${cellM.toFixed(1)}m）`);
    const big = blankTacticalWorld({ ...S, diaKm: 140 }, "d").meta;
    assert.ok(big.gridN! >= 1395 && big.gridN! <= 1405, `140 km 的图 ≈1400 列（实得 ${big.gridN}）＝196 万格,4K 精修仍 ≥2×`);
    const max = blankTacticalWorld({ ...S, diaKm: 1000 }, "d").meta, maxCellM = gridStepDeg(max) * kmPerDeg(max) * 1000;
    assert.strictEqual(max.gridN, 1600, "上限图撞列数封顶");
    assert.ok(Math.abs(maxCellM - 625) < 2, `1000 km 的图格边 625 m（实得 ${maxCellM.toFixed(0)} m）`);
  });
  it("笔刷兑现定理（战术）：任何可创建尺寸下 32 档互异、最小档恰 1 格＝100m", () => {
    for (const dia of [20, 60, 140]) {
      const m = blankTacticalWorld({ ...S, diaKm: dia }, "d").meta;
      const rs = new Set<number>();
      for (let n = 1; n <= 32; n++) rs.add(brushRadiusCells(m, "terrain", n));
      assert.strictEqual(rs.size, 32, `${dia}km 战场 32 档须全互异`);
      assert.strictEqual(brushRadiusCells(m, "terrain", 1), 0, "最小档＝单格");
      const minM = brushActualKm(m, "terrain", 0) * 1000;
      assert.ok(Math.abs(minM - 100) < 1.5, `${dia}km 战场最小笔刷恰 100m（实得 ${minM.toFixed(1)}m）`);
    }
  });
});

describe("战术网格密度 meta.gridN（2026-08-10 精度批）", () => {
  const tacMeta = (gridN?: number) => ({ mapKind: "tactical" as const, terrain: "plain" as const,
    bbox: { lonMin: 100, lonMax: 101.4, latMin: 30, latMax: 31 }, ...(gridN != null ? { gridN } : {}) });
  it("缺键＝自动（盯 100m/格）；显式值钳 [60,1600]；非法值回落自动", () => {
    const span = 1.4;
    /* ⚠ **期望有意翻转两次**（2026-08-12 同日）：缺键先从「140 列」改成「自动」，自动档又从
       「恒 280 列」改成「盯着 100m/格 定列数」——固定列数下格边正比于图幅，220km 的战场一格
       793m，用户实报「最小笔刷怎么又回到 800 多米」。黄金基准不受影响（parity 把密度写进夹具输入）。
       上钳 1000→1600（2026-08-13 尺度定形批）：可创建域顶到 140km 方图＝1400 列。 */
    const auto = autoGridN(tacMeta());
    assert.ok(Math.abs(buildGridCells(tacMeta(), [], 3100).step - span / auto) < 1e-12, "缺键=自动");
    assert.ok(Math.abs(buildGridCells(tacMeta(140), [], 3100).step - span / 140) < 1e-12, "手编 140 仍照写");
    assert.ok(Math.abs(buildGridCells(tacMeta(9999), [], 3100).step - span / 1600) < 1e-12, "上钳 1600");
    assert.ok(Math.abs(buildGridCells(tacMeta(3), [], 3100).step - span / 60) < 1e-12, "下钳 60");
    assert.ok(Math.abs(buildGridCells(tacMeta(NaN), [], 3100).step - span / auto) < 1e-12, "NaN 回落自动");
  });
  it("战术自动档盯着 100m/格：边长 160 km 以内全是 100 m,再大撞闸自动放粗", () => {
    /* 最小笔刷＝一格，故「笔刷最小 100m」这条约定是由**格边**兑现的，不是笔刷自己能决定的。
       闸值 1600 列 / 260 万格：方图到 160 km 为止不撞闸，再大格自动放粗、读数如实。 */
    const tac = (km: number) => ({ mapKind: "tactical" as const, planetRadiusKm: 6371,
      bbox: { lonMin: 0, lonMax: km / 111.19, latMin: 0, latMax: km / 111.19 * 0.7 } });
    const cellM = (km: number) => gridStepDeg(tac(km)) * kmPerDeg(tac(km)) * 1000;
    for (const km of [20, 27, 50, 93, 140]) assert.ok(Math.abs(cellM(km) - 100) < 2, `${km}km 战场须得 100m/格，实得 ${cellM(km).toFixed(0)}m`);
    assert.strictEqual(autoGridN(tac(500)), 1600, "500 km 的图撞列数封顶");
    assert.ok(cellM(500) > 300, `撞顶后格自动放粗（实得 ${cellM(500).toFixed(0)}m）＝大图密度低之约`);
    let prev = 0;   // 格边随图幅单调不减
    for (const km of [20, 50, 100, 200, 500]) { assert.ok(cellM(km) >= prev - 1e-9, `${km}km`); prev = cellM(km); }
    /* 鄱阳湖形（93km 宽×158km 高,导入档）：旧 70 万格闸压成 145m,新闸下拿到真 100m——
       又高又窄靠总格数闸与行数闸兜住（1.47M ≤ 2.6M、1580 行 ≤ 2000） */
    const py = { mapKind: "tactical" as const, planetRadiusKm: 6371,
      bbox: { lonMin: 0, lonMax: 93 / 111.19, latMin: 0, latMax: 158 / 111.19 } };
    assert.ok(Math.abs(gridStepDeg(py) * kmPerDeg(py) * 1000 - 100) < 2, "鄱阳湖级窄高图现在拿到真 100m");
    /* 行数闸：极端瘦高档不再把行数顶穿 2048 轴护栏（宽 1° 高 20°） */
    const tall = { mapKind: "tactical" as const, planetRadiusKm: 6371, bbox: { lonMin: 0, lonMax: 1, latMin: 0, latMax: 20 } };
    const g = buildGridCells(tall, [], 3100);
    assert.ok(g.rows <= 2048 && Math.ceil(20 / gridStepDeg(tall)) <= 2048, `行数须被行闸兜住（实得 ${g.rows}）`);
  });
  it("同一涂改在两档密度下同域生效：140 上涂的粗块在 280 网格按粗块盖章铺满", () => {
    const coarse = 1.4 / 140;
    const ov = { lon: +(100 + 3.5 * coarse).toFixed(4), lat: +(30 + 3.5 * coarse).toFixed(4), t: "hill", step: +coarse.toFixed(4) };
    const g = buildGridCells(tacMeta(280), [ov], 3100);
    // 四象限探点各偏块心 ±0.25 粗格＝必落在四个不同细格的**格内**（块边恰在细格线上，按边判归浮点不稳）
    for (const [dx, dy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]] as const) {
      const c = Math.floor((ov.lon + dx * coarse - 100) / g.step), r = Math.floor((ov.lat + dy * coarse - 30) / g.step);
      assert.strictEqual(g.cells[r][c], "hill", `旧粗块须铺满所覆盖的 2×2 细格 (${r},${c})`);
    }
  });
});

describe("战略网格密度 · 自动档随图幅（2026-08-12 用户点单「密度随地图尺寸而定」）", () => {
  const strat = (lonSpan: number, latSpan: number, gridN?: number) => ({
    planetRadiusKm: 6371, bbox: { lonMin: 0, lonMax: lonSpan, latMin: 0, latMax: latSpan },
    ...(gridN != null ? { gridN } : {}) });

  it("缺键＝自动（⚠ 期望有意翻转：从前恒 1°/格）；写死列数仍取得回 1°＝黄金基准夹具的形状", () => {
    for (const span of [10, 48, 120, 360]) assert.notStrictEqual(gridStepDeg(strat(span, span * 0.7)), 1.0);
    assert.strictEqual(gridStepDeg(strat(48, 32, 48)), 1.0, "48° 图幅写死 48 列＝恰好 1°/格");
  });

  it("战略格边公里锚定 20⁄3km（⚠ 期望有意翻转:2026-08-12 曾锚 ⅛°）——承诺以公里计,格边就得以公里计", () => {
    /* ⅛° 在地球是 13.9km＝超互异上限（15.48/2=7.74km）近一倍,48° 图实测只剩 18/32 档;
       在出厂 10000km 半径星球是 21.8km 更糟。20⁄3 的由来:最小档 20km 恰 3 格（恰值）,
       且 6.67 ≤ 7.74（互异,余量 1.16×）。 */
    const cellKm = (m: ReturnType<typeof strat>) => gridStepDeg(m) * kmPerDeg(m);
    assert.ok(Math.abs(cellKm(strat(48, 32)) - 20 / 3) < 0.07, `地球 48° 区域格边恰 20⁄3km（实得 ${cellKm(strat(48, 32)).toFixed(3)}）`);
    assert.strictEqual(autoGridN(strat(48, 32)), 801, "48°×111.19km/°÷(20/3)≈801 列");
    assert.strictEqual(autoGridN(strat(2, 1.4)), 60, "极小图触列数下限＝格比 20⁄3 更细");
    // 格边随图幅单调不减；总格数恒封在预算内（byCells 取整+行 ceil 留 ~2% 余隙）
    let prevStep = 0;
    for (const [lo, la] of [[10, 7], [48, 32], [120, 80], [360, 170]] as const) {
      const m = strat(lo, la);
      const step = gridStepDeg(m), cells = Math.ceil(lo / step) * Math.ceil(la / step);
      assert.ok(step >= prevStep - 1e-12, `图幅 ${lo}° 的格边不得比更小的图更细`);
      assert.ok(cells <= 1_540_000, `图幅 ${lo}° 总格数 ${cells} 须封在预算内`);
      prevStep = step;
    }
  });

  it("笔刷兑现定理（战略）：承诺域内 32 档互异+最小档恰 3 格=20km;整球图出域＝放粗+档数如实变少", () => {
    const distinct = (m: ReturnType<typeof strat>) => new Set(Array.from({ length: 32 }, (_, i) => brushRadiusCells(m, "terrain", i + 1))).size;
    const dom = strat(48, 32);   // 地球 48° 区域（约 5300km 宽）＝承诺域内
    assert.strictEqual(distinct(dom), 32, "域内 32 档全互异");
    assert.strictEqual(brushRadiusCells(dom, "terrain", 1), 1, "最小档恰 3 格（R=1）");
    assert.ok(Math.abs(brushActualKm(dom, "terrain", 1) - 20) < 0.3, "最小档实得恰 20km");
    /* 整球图（地球级 360°）出承诺域：闸把格放粗到 ~23km——最小档仍贴着 20km,但相邻档差
       15.48km < 一格增量＝档数变少。物理不可避,创建面板明码标价（读数行）,不是缺陷。 */
    const globe = strat(360, 170);
    const gCell = gridStepDeg(globe) * kmPerDeg(globe);
    assert.ok(gCell > 7.74, `整球图格边 ${gCell.toFixed(1)}km 超互异上限＝出域`);
    assert.ok(distinct(globe) >= 8 && distinct(globe) < 32, `整球图档数如实变少（实得 ${distinct(globe)}/32）`);
    assert.ok(brushActualKm(globe, "terrain", brushRadiusCells(globe, "terrain", 1)) < 26, "最小档实得仍贴着 20km 量级");
  });

  it("显式列数只封上限不设下限；`gridStepDeg` 与 `buildGridCells` 的 step 在战略图上同样同值", () => {
    assert.ok(Math.abs(gridStepDeg(strat(48, 32, 9999)) - 48 / STRAT_GRID_MAX) < 1e-12, "上钳＝成本闸");
    /* ⚠ 不设下限是有依据的：列少只是格粗，没什么可保护的，而下限会让**小图幅表达不出粗格**
       ——4° 的图要 1°/格 只需 4 列，下钳 24 就把它顶成 0.167°（黄金基准夹具正是这种小图）。 */
    assert.ok(Math.abs(gridStepDeg(strat(4, 4, 4)) - 1) < 1e-12, "4° 图写 4 列＝1°/格，不被下限顶掉");
    for (const m of [strat(48, 32), strat(48, 32, 192), strat(10, 7, 64)]) {
      assert.strictEqual(gridStepDeg(m), buildGridCells(m, [], 3100).step);
    }
  });

  it("blankWorld 创建盖章 gridN（战略出生点,2026-08-13）＝创建当刻的自动档解算", () => {
    const w = blankWorld({ bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 }, planetRadiusKm: 6371 }, "@d@");
    assert.strictEqual(w.meta.gridN, 801, "地球 48° 区域盖章 801 列");
    const w2 = blankWorld({ bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } }, "@d@");
    assert.strictEqual(w2.meta.gridN, autoGridN(w2.meta), "出厂半径同规盖章");
  });

  it("⚠ 密度一开,寻路两处按「格细不细」翻进细格支——有意如此,不是漏网", () => {
    /* 40 段定数采样在细网格上会漏掉沿线大部分格（官道减速带断续、A* 不认路）。这两处判据
       从来就该按格粗细而非图种,2026-08-12 只是把名字改对并把行为锁住。 */
    const m = strat(48, 32, 192);
    const nodes = [{ id: "a", lon: 2, lat: 2 }, { id: "b", lon: 30, lat: 20 }] as never;
    const edges = [{ type: "road", from: "a", to: "b" }] as never;
    const fine = roadCellSet(nodes, edges, 3100, buildGridCells(m, [], 3100));
    const coarse = roadCellSet(nodes, edges, 3100, buildGridCells(strat(48, 32, 48), [], 3100));   // 写死 48 列＝1°/格
    assert.ok(coarse.size <= 41, `粗网格仍走 40 段定数采样＝至多 41 个格（实得 ${coarse.size}）`);
    assert.ok(fine.size > 41, `细网格须逐格走满（实得 ${fine.size} 格，40 段采样至多 41 个点）`);
    // 精确走格的产物必首尾相连：任意两相邻格差恰一步（曼哈顿或对角）
    const rc = [...fine].map(k => k.split(",").map(Number) as [number, number]);
    const set = new Set(fine);
    for (const [r, c] of rc) {
      const linked = [[r + 1, c], [r - 1, c], [r, c + 1], [r, c - 1]].some(([r2, c2]) => set.has(r2 + "," + c2));
      assert.ok(linked, `格 (${r},${c}) 与四邻不相连＝走格漏了`);
    }
  });
});

describe("笔刷物理档位 core/brush（2026-08-12 用户点单）", () => {
  /* 半径 6371＝地球，好让「一格≈111km」这类数字读得懂；出厂缺省 10000km 的世界一格≈174.5km，
     结论同向只是更极端（见「战略图格粒度」一测的头注）。 */
  const TAC = { mapKind: "tactical" as const, planetRadiusKm: 6371,
    bbox: { lonMin: 100, lonMax: 101.4, latMin: 30, latMax: 31 }, gridN: 280 };
  const STRAT = { planetRadiusKm: 6371, bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } };

  it("档表两端点：战术 100m→20km（低端分段）、战略 20km→500km 线性", () => {
    assert.strictEqual(BRUSH_NOTCHES, 32);
    assert.ok(Math.abs(brushNominalKm(TAC, 1) - 0.1) < 1e-12, "战术首档 100m");
    assert.ok(Math.abs(brushNominalKm(TAC, 32) - 20) < 1e-12, "战术末档 20km");
    assert.ok(Math.abs(brushNominalKm(STRAT, 1) - 20) < 1e-12, "战略首档 20km");
    assert.ok(Math.abs(brushNominalKm(STRAT, 32) - 500) < 1e-12, "战略末档 500km");
    /* ⚠ 期望有意翻转（2026-08-26 低端分段）：原「32 档等距」锁线性——纯线性第 2 档即 742m，
       100m 格上 300/500m（3/5 格）雕刻笔永远够不着。前七档改定值序列，其余线性到 20km。 */
    assert.deepStrictEqual(Array.from({ length: 7 }, (_, i) => brushNominalKm(TAC, i + 1)), [0.1, 0.3, 0.5, 0.7, 1, 1.5, 2]);
    const d = brushNominalKm(TAC, 9) - brushNominalKm(TAC, 8);
    for (let n = 9; n <= 32; n++)
      assert.ok(Math.abs(brushNominalKm(TAC, n) - brushNominalKm(TAC, n - 1) - d) < 1e-12, `第 ${n} 档与前档等距（分段点之上线性）`);
    for (let n = 2; n <= 32; n++)
      assert.ok(brushNominalKm(TAC, n) > brushNominalKm(TAC, n - 1), `第 ${n} 档须严格递增`);
  });

  it("100m 格上分段加密的兑现：3/5 格雕刻笔够得着，32 档全互异", () => {
    const fine = { mapKind: "tactical" as const, worldModel: "flat" as const, kmPerDeg: 111.19,
      bbox: { lonMin: 100, lonMax: 101.2591, latMin: 30, latMax: 31.2591 }, gridN: 1400 };
    assert.ok(Math.abs(brushStepDeg(fine, "terrain") * kmPerDeg(fine) - 0.1) < 1e-3, "前提：格边恰 100m");
    assert.strictEqual(brushRadiusCells(fine, "terrain", 2), 1, "第 2 档 300m＝3 格（旧线性档表：742m＝7 格）");
    assert.strictEqual(brushRadiusCells(fine, "terrain", 3), 2, "第 3 档 500m＝5 格");
    const distinct = new Set(Array.from({ length: BRUSH_NOTCHES }, (_, i) => brushRadiusCells(fine, "terrain", i + 1)));
    assert.strictEqual(distinct.size, 32, "100m 格上 32 档全互异");
  });

  it("格子细过约定的战略图：首档 3 格、末档图幅短边一半、32 档全互异；约定格边的图与战术图照旧", () => {
    const m = { planetRadiusKm: 6371, terrain: "snapshot" as const, bbox: { lonMin: 111.6, lonMax: 114.6, latMin: 34.6, latMax: 36.9 }, gridN: 885 };
    const R = Array.from({ length: BRUSH_NOTCHES }, (_, i) => brushRadiusCells(m, "terrain", i + 1));
    assert.ok(R[0] === 1 && R.every((r, i) => i === 0 || r > R[i - 1]), `每档至少比前一档宽一圈（实得 ${R.join(" ")}）`);
    assert.ok(Math.abs(brushNominalKm(m, 32) - 2.3 * kmPerDeg(m) / 2) < 1e-6, `末档 ${brushNominalKm(m, 32).toFixed(1)} km`);
    const wide = { planetRadiusKm: 6371, terrain: "snapshot" as const, bbox: { lonMin: -20, lonMax: 40, latMin: 30, latMax: 60 }, gridN: 1800 };
    assert.ok(Math.abs(brushNominalKm(wide, 32) - 500) < 1e-9, "短边一半过了 500 km 的图照旧到 500 km");
    assert.ok(brushRadiusCells({ ...m, gridN: 60 }, "terrain", 1) === 1 && brushNominalKm({ ...m, gridN: 60 }, 32) < 400, "格子少的小图也不再给 500 km 的笔");
    assert.strictEqual(brushNominalKm(STRAT, 1), 20);
    assert.strictEqual(brushNominalKm({ ...TAC, gridN: 1600 }, 1), 0.1, "战术图不管格子多细");
  });

  it("档位钳 [1,32]、非数当 1——滑杆够不到越界，但存档/快捷键别的路子不许产出 NaN 半径", () => {
    assert.strictEqual(brushNominalKm(TAC, 0), brushNominalKm(TAC, 1));
    assert.strictEqual(brushNominalKm(TAC, 99), brushNominalKm(TAC, 32));
    assert.strictEqual(brushNominalKm(TAC, NaN), brushNominalKm(TAC, 1));
    assert.strictEqual(brushRadiusCells(TAC, "terrain", NaN), 0);
  });

  it("半径上限 256：手编的玩具尺度世界不许把一笔涂改撑成千万格（O(R²) 会钉死主线程）", () => {
    /* kmPerDeg 是存档里的自由数值——1 米/度 的世界里 20km 档折算下来是千万格半径。
       上限从不咬合法图：gridN 上钳 400＝满幅 R=200、战略 360° 满幅 R=180。 */
    const toy = { ...TAC, worldModel: "flat" as const, kmPerDeg: 0.001 };
    assert.ok(brushStepDeg(toy, "terrain") * kmPerDeg(toy) < 1e-5, "前提：这张图的格小到微米量级");
    assert.strictEqual(brushRadiusCells(toy, "terrain", BRUSH_NOTCHES), 256);
    assert.ok(brushRadiusCells({ ...TAC, gridN: 400 }, "terrain", BRUSH_NOTCHES) < 256, "合法图不该碰到上限");
  });

  it("名义→格半径：非负整数、单调不减、不足一格＝单格（涂宽恒 2R+1 奇数格）", () => {
    let prev = -1;
    for (let n = 1; n <= BRUSH_NOTCHES; n++) {
      const R = brushRadiusCells(TAC, "terrain", n);
      assert.ok(Number.isInteger(R) && R >= 0, `第 ${n} 档半径须非负整数，实得 ${R}`);
      assert.ok(R >= prev, `第 ${n} 档不得比前档小`);
      prev = R;
    }
    assert.strictEqual(brushRadiusCells(TAC, "terrain", 1), 0, "首档 100m 不足一格＝单格");
  });

  it("战略笔刷靠网格密度自动档活过来——1°/格 时 20km 下限物理不可达，自动档下可达", () => {
    /* ⚠ **期望有意翻转**（2026-08-12 同日两批的因果）：笔刷只能整格地涂，故 20km 下限能不能用
       完全由格粒度决定。写死 1°/格 时一格 111km，前十余档必然同落一格（读数因此报实际不报名义）；
       改成密度自动档后 48° 图幅得 ⅛°≈14km，20km 下限这才真的够得着。 */
    const pinned = { ...STRAT, gridN: 48 };   // 48° 图幅写死 48 列＝旧的 1°/格
    const oneCell = brushActualKm(pinned, "terrain", 0);
    assert.ok(oneCell > 110 && oneCell < 112, `1°/格 时一格 ${oneCell}km`);
    assert.ok(brushNominalKm(pinned, 1) < oneCell, "名义 20km 小于一格＝该档的名义值是假的");
    assert.strictEqual(brushRadiusCells(pinned, "terrain", 1), 0, "1°/格 时首档退化成单格");
    // 自动档（缺键）：格细到 ⅛°，首档终于落在一格上下而非远小于一格
    assert.ok(gridStepDeg(STRAT) < 0.2, `前提：自动档给出细格（实得 ${gridStepDeg(STRAT)}°）`);
    const autoCell = brushActualKm(STRAT, "terrain", 0);
    assert.ok(autoCell < 20, `自动档一格 ${autoCell}km 须小于 20km 下限＝下限可达`);
    const distinct = new Set(Array.from({ length: BRUSH_NOTCHES }, (_, i) => brushRadiusCells(STRAT, "terrain", i + 1)));
    assert.ok(distinct.size > 10, `自动档下 32 档须给出十个以上不同尺寸（实得 ${distinct.size}）`);
  });

  it("实际涂宽＝(2R+1)×格边×每度公里；涂域笔走 paintStep、地形笔走 gridStepDeg", () => {
    for (const sub of ["terrain", "paint"]) {
      const step = brushStepDeg(TAC, sub);
      assert.ok(Math.abs(brushActualKm(TAC, sub, 3) - 7 * step * kmPerDeg(TAC)) < 1e-9, `${sub}：R=3 即 7 格`);
    }
    assert.strictEqual(brushStepDeg(TAC, "paint"), paintStep(TAC), "涂域走 paintStep（2026-08-13 起＝地形格,涂域笔与地形笔同粒）");
    assert.strictEqual(brushStepDeg(TAC, "terrain"), gridStepDeg(TAC));
  });

  it("gridStepDeg 与 buildGridCells 的 step 同值（抽出来的那一份不许漂）", () => {
    const cases = [TAC, { ...TAC, gridN: 140 }, STRAT,
      { ...TAC, bbox: { lonMin: 0, lonMax: 0.02, latMin: 0, latMax: 0.02 } }];   // 末例触 0.001° 地板
    for (const m of cases) assert.strictEqual(gridStepDeg(m), buildGridCells(m, [], 3100).step);
  });

  it("读数格式：低端报米、中段留一位小数——相邻档差数百米，fmtKm 的整 km 会把连着几档印成同一个数", () => {
    assert.strictEqual(fmtBrushKm(0.112), "112 m");
    assert.strictEqual(fmtBrushKm(1.44), "1.4 km");
    assert.strictEqual(fmtBrushKm(20), "20 km");
    assert.strictEqual(fmtKm(1.4), fmtKm(1.44), "前提：fmtKm 在此处确实分不开");
    assert.notStrictEqual(fmtBrushKm(1.4), fmtBrushKm(2.0), "笔刷读数须分得开相邻档");
  });
});

describe("高程笔米制分档 heightStepM（2026-08-10 精度批）", () => {
  it("自动档：战术 10m / 战略 50m（≈旧硬编码 0.02×2000 的手感）；显式档钳到图种下限", () => {
    assert.strictEqual(heightStepM({ mapKind: "tactical" }, 0), 10);
    assert.strictEqual(heightStepM({}, 0), 50);
    assert.strictEqual(heightStepM(undefined, 0), 50);
    assert.strictEqual(heightStepM({ mapKind: "tactical" }, 1), 1, "战术可精雕到 1m");
    assert.strictEqual(heightStepM({}, 1), 10, "战略下限 10m（换图后残留的战术档位被钳）");
    assert.strictEqual(heightStepM({ mapKind: "tactical" }, 250), 250, "上不封（档表之外的显式值原样）");
    assert.strictEqual(heightStepM({}, NaN), 50, "非法值＝自动档");
  });
});

describe("时段显示 fmtWhenRange（同刻合并/同日压缩）", () => {
  const E = calOf({ kind: "earth" }), C = calOf();
  it("起止同刻只写一遍；同日不同刻＝日期一遍+时刻区间", () => {
    const d = tacT(E, -204, 10, 20);   // 公元前205年10月20日
    assert.strictEqual(fmtWhenRange(E, true, d, d), "公元前205年10月20日");
    assert.strictEqual(fmtWhenRange(E, true, d + 6 / 24, d + 10 / 24), "公元前205年10月20日 06:00–10:00");
    assert.strictEqual(fmtWhenRange(E, true, d, d + 6 / 24), "公元前205年10月20日 00:00–06:00");
    const c = tacT(C, 3107, 3, 7);
    assert.strictEqual(fmtWhenRange(C, true, c + 0.5, c + 13 / 24), "SE3107·3月7日 12:00–13:00");
  });
  it("跨日/战略年/缺省侧＝原样区间", () => {
    const d = tacT(E, -204, 10, 20);
    assert.strictEqual(fmtWhenRange(E, true, d, d + 1), "公元前205年10月20日–公元前205年10月21日");
    assert.strictEqual(fmtWhenRange(C, false, 3100, 3200), "SE3100–SE3200");
    assert.strictEqual(fmtWhenRange(C, false, null, 3200), "…–SE3200");
    assert.strictEqual(fmtWhenRange(E, true, d + 0.25, null), "公元前205年10月20日 06:00–…");
  });
});

describe("拾取图层门（绘制与拾取同源，防隐形可选）", () => {
  const cam: Camera = { lon0: 100, lat0: 30, degPerPx: 0.1, w: 800, h: 600, flat: false };   // 屏幕中心=(400,300)
  const mkWorld = (nodes: Partial<WorldNode>[]): World => ({
    meta: {}, factions: [], edges: [], decor: [], terrainOverrides: [], units: [],
    nodes: nodes.map((n, i) => ({ id: "n" + i, lon: 100, lat: 30, type: "city", ...n })) as WorldNode[]
  });
  const pick = (w: World, opts?: Parameters<typeof pickNode>[6]) => pickNode(cam, w.meta, w, 3107, 400, 300, opts);
  it("图层门：nodes 总门/事件·标注子门关了不拾取（编辑态同样生效）", () => {
    const w = mkWorld([{ type: "city" }]);
    assert.strictEqual(pick(w, { editing: true })!.id, "n0");
    assert.strictEqual(pick(w, { editing: true, layers: { nodes: false } }), null);
    const we = mkWorld([{ type: "event", evtype: "battle", year: 3107 }]);
    assert.strictEqual(pick(we, { editing: true, layers: { events: false } }), null);
    const wl = mkWorld([{ type: "label", 名称: "注" }]);
    assert.strictEqual(pick(wl, { editing: true, layers: { notes: false } }), null);
    assert.strictEqual(pick(wl, { editing: true })!.id, "n0");
  });
  it("pin 屏幕角标注：画布一律不可点选（锚点隐形；经搜索/撤销管理）", () => {
    const w = mkWorld([{ type: "label", 名称: "帧题", pin: "nw" }]);
    assert.strictEqual(pick(w, { editing: true }), null);
    assert.strictEqual(pick(w, {}), null);
  });
  it("layerOn：tacOnly 层在非战术图上一律不画（层面板没有它们的行＝用户关不掉）", () => {
    const tacM = { mapKind: "tactical" } as const, strM = {};
    /* ⚠ units 2026-07-31 起**不再** tacOnly（战略图可摆基础部队）；战场尺度的圈仍是战术图专属 */
    for (const id of ["ranges", "vision", "radar"]) {
      assert.strictEqual(layerOn({}, strM, id), false, `${id} 在战略图上不该画`);
      assert.strictEqual(layerOn({}, tacM, id), true, `${id} 在战术图上缺省开`);
      assert.strictEqual(layerOn({ [id]: false }, tacM, id), false, "战术图上开关照旧生效");
    }
    for (const id of ["nodes", "road", "wall", "arrows", "events", "units"]) {   // 非 tacOnly：两种图一视同仁
      assert.strictEqual(layerOn({}, strM, id), true);
      assert.strictEqual(layerOn({ [id]: false }, strM, id), false);
    }
    assert.strictEqual(layerOn(undefined, undefined, "ranges"), false, "无 meta＝非战术图");
    assert.strictEqual(layerOn(undefined, undefined, "units"), true, "部队层不再是战术图专属");
  });
  /* 渲染选项唯一装配点（帧循环 / 出图 / 缩略图三处共用）：底图样式只翻 flat 一位，其余项不因样式而变——
     推演底图不替等高线做主（等高线仍是独立图层），也不改纸色/雪线/增益的来源。 */
  it("terrainOpts：推演底图只翻 flat，等高线仍随图层开关，其余项与观感底图逐位相同", () => {
    const meta = { mapKind: "tactical", elevUnitM: 2000, bbox: { lonMin: 100, lonMax: 101, latMin: 30, latMax: 31 } } as Meta;
    const a = terrainOpts(meta, 0.001, { contour: true }, 1.5, "shaded", 1, [800, 600], 0.05, null, null), b = terrainOpts(meta, 0.001, { contour: true }, 1.5, "flat", 1, [800, 600], 0.05, null, null);
    assert.strictEqual(a.flat, false); assert.strictEqual(b.flat, true);
    assert.deepStrictEqual({ ...a, flat: null }, { ...b, flat: null }, "样式之外的项逐位相同");
    assert.strictEqual(terrainOpts(meta, 0.001, { contour: false }, 1, "flat", 1, [800, 600], 0.05, null, null).contour, false, "推演底图不强开等高线");
    assert.strictEqual(a.dpr, 1); assert.strictEqual(terrainOpts(meta, 0.001, {}, 1, "shaded", 2.5, [800, 600], 0.05, null, null).dpr, 2.5, "设备像素比原样进渲染选项（等高线像素量据此锚 CSS 像素）");
    assert.deepStrictEqual(a.px, [800, 600], "可见区物理像素原样进渲染选项（画布可大于可见区，渲染器只画这一块）");
    assert.strictEqual(a.gain, shadeGain(meta, 0.001) * 1.5, "增益＝shadeGain × 本机山影深浅");
    assert.strictEqual(a.paper, paperOf(meta)); assert.strictEqual(a.tac, tacOf(meta)); assert.strictEqual(a.slopeK, slopeKOf(meta)); assert.deepStrictEqual(a.snow, snowSpec(meta)); assert.deepStrictEqual(a.clim, climLook(meta));
    assert.strictEqual(a.cStep, 0.05, "等距原样进渲染选项（调用方经 contourStepOf 取档）");
    assert.strictEqual(terrainOpts({ worldModel: "flat" } as Meta, 0.01, {}, 1, "shaded", 1, [800, 600], 0.05, null, null).wrap, false, "平面世界不环绕");
  });
  it("contourStepOf：坡度按视口窗统计（放大进山不按整图 75 分位）、范围按全场；整幅视角＝全场统计；上一档按 meta 记忆", () => {
    // 64×16 的 1 km 格：西半幅缓坡 0.002、东半幅陡坡 0.5；100 m/px 下东半幅下限 600 m → 1000，西半幅 2.4 m → 地板 10
    const F: Meta = { worldModel: "flat", kmPerDeg: 100, elevUnitM: 1000, terrain: "plain", gridN: 64, bbox: { lonMin: 0, latMin: 0, lonMax: 0.64, latMax: 0.16 } };
    const grid = buildGridCells(F, [], 0);
    assert.deepStrictEqual([grid.cols, grid.rows], [64, 16], "前置：网格 64×16");
    const data = new Float32Array(64 * 16);
    for (let r = 0; r < 16; r++) for (let c = 0; c < 64; c++) data[r * 64 + c] = c < 32 ? 0.1 + c * 0.002 : 0.164 + (c - 32) * 0.5;
    const f = coarseField(grid, data);
    const west = { lonMin: 0.02, lonMax: 0.22, latMin: 0.02, latMax: 0.14 }, east = { lonMin: 0.40, lonMax: 0.60, latMin: 0.02, latMax: 0.14 };
    const whole = { lonMin: -0.1, lonMax: 0.8, latMin: -0.1, latMax: 0.3 };
    assert.strictEqual(contourStepOf({ ...F }, 0.001, grid, waterSurface(F, grid), f, null, west, true).m, 10, "西半幅视口：缓坡＝地板");
    assert.strictEqual(contourStepOf({ ...F }, 0.001, grid, waterSurface(F, grid), f, null, east, true).m, 1000, "东半幅视口：陡坡＝1000 m");
    const M = { ...F };
    assert.strictEqual(contourStepOf(M, 0.001, grid, waterSurface(F, grid), f, null, whole, true).m, contourStepFor(0.001, F, contourStats(f, grid, waterSurface(F, grid), F)).m, "整幅视角＝全场统计");
    assert.strictEqual(contourStepOf(M, 0.001, grid, waterSurface(F, grid), f, null, east, true).m, 1000, "同一 meta 换视口照常换档（东半幅）");
    assert.strictEqual(contourStepOf({ ...F }, 0.001, null, null, null, null, east, true).m, contourStepFor(0.001, F, null).m, "没有网格＝无场手感");
  });
  it("pinnedStackH：屏幕角标注堆的占高（出图图例据此让开 se）", () => {
    const T = 3107;
    // 块高=行数×(字号+3)；se 基线 42、条间 8、衬底外扩 3
    const one = mkWorld([{ type: "label", 名称: "图注一\n第二行", pin: "se" }]);
    assert.strictEqual(pinnedStackH(one, T, "se"), 42 + 32 + 3);
    const two = mkWorld([{ type: "label", 名称: "图注一\n第二行", pin: "se" }, { type: "label", 名称: "图注二", pin: "se" }]);
    assert.strictEqual(pinnedStackH(two, T, "se"), 42 + 32 + 16 + 8 + 3);
    assert.strictEqual(pinnedStackH(one, T, "sw"), 0, "该角无标注=0：图例位置逐位不变");
    assert.strictEqual(pinnedStackH(mkWorld([{ type: "label", 名称: "帧题", pin: "nw" }]), T, "nw"), 46 + 16 + 3, "nw 基线让开图名");
    assert.strictEqual(pinnedStackH(mkWorld([{ type: "label", 名称: "大", fs: 24, pin: "se" }]), T, "se"), 42 + 27 + 3);
    // 时限同 drawPinnedNotes：过期不占位，但选中的过期标注照画照占（画布与出图一致）
    const past = mkWorld([{ type: "label", 名称: "旧注", pin: "se", since: 3100, until: 3105 }]);
    assert.strictEqual(pinnedStackH(past, T, "se"), 0);
    assert.strictEqual(pinnedStackH(past, T, "se", "n0"), 42 + 16 + 3);
    assert.strictEqual(pinnedStackH(mkWorld([{ type: "city", pin: "se" }]), T, "se"), 0, "只认标注：pin 记在别的类型上不占位");
  });
  /* ⚠ 期望有意翻转（2026-08-20 显隐门改公里锚定）：判据自此是 km/px＝degPerPx×每度公里。
     夹具 meta 为空＝出厂 10000km 星球（174.5 km/°），故 0.1°/px ＝ **17.5 km/px**：
     都城(∞)与主要城市(22)可见，城市(13)、乡村(5)都不可见——同一个 degPerPx 换个星球半径
     结论就不同，这正是这次要修的（绝对度数在地球上是 11.1 km/px，城市那时是可见的）。 */
  it("rank 缩放门：浏览态按显隐拾取，编辑态全见（与 drawNodes 同规）", () => {
    const w = mkWorld([{ type: "village" }]);              // rank4：17.5 > 5 km/px = 浏览不可见
    assert.strictEqual(pick(w, {}), null, "浏览态隐藏的乡村不可点");
    assert.strictEqual(pick(w, { editing: true })!.id, "n0", "编辑态全部地点可见=可点");
    assert.strictEqual(pick(mkWorld([{ type: "capital" }]), {})!.id, "n0", "都城 rank0 恒可见");
    assert.strictEqual(pick(mkWorld([{ type: "city" }]), {}), null, "城市阈值 13 km/px：这颗大星球上 0.1°/px 已经太远");
    const earth = mkWorld([{ type: "city" }]);
    earth.meta = { planetRadiusKm: 6371 };                 // 同一个 degPerPx，地球上＝11.1 km/px
    assert.strictEqual(pick(earth, {})!.id, "n0", "换成地球半径即可见＝阈值锚的是公里不是度");
  });
  it("nodesInBox 同一套门：隐形对象不被框进批量删", () => {
    const w = mkWorld([{ type: "capital" }, { type: "village" }, { type: "label", 名称: "题", pin: "se" }]);
    assert.deepStrictEqual(nodesInBox(cam, w.meta, w, 3107, 380, 280, 420, 320, { editing: true }).sort(), ["n0", "n1"]);
    assert.deepStrictEqual(nodesInBox(cam, w.meta, w, 3107, 380, 280, 420, 320, {}), ["n0"], "浏览态 rank 隐藏的乡村不入框");
    assert.deepStrictEqual(nodesInBox(cam, w.meta, w, 3107, 380, 280, 420, 320, { editing: true, layers: { nodes: false } }), []);
  });
  it("标注按文本体拾取（逐行判中）：大字远离锚点可点、参差留白不算、记号优先、无度量退回锚点", () => {
    const M = (t: string) => t.length * 10;             // 假度量：每字 10px（真实走离屏 ctx.measureText）
    const at = (x: number, y: number) => unproject(cam, x, y);
    // 两行 24px 标注锚在屏幕中心：lh=27、块高 54 → 行0 y∈[273,300) x∈[370,430]；行1 y∈[300,327) x∈[390,410]
    const mkNote = (extra: Partial<WorldNode>[] = []): World =>
      mkWorld([{ type: "label", 名称: "北疆巡狩总图\n附记", fs: 24 }, ...extra]);
    const hit = (w: World, x: number, y: number, o: Parameters<typeof pickNode>[6] = {}) =>
      pickNode(cam, w.meta, w, 3107, x, y, { editing: true, measure: M, ...o });
    const w = mkNote();
    assert.strictEqual(hit(w, 425, 285)!.id, "n0", "行0 右端（离锚点 25px，旧版 12px 锚点判中落空）");
    assert.strictEqual(hit(w, 400, 320)!.id, "n0", "行1 上（离锚点 20px）");
    assert.strictEqual(hit(w, 375, 315), null, "行1 参差留白：在整块外框内、不在行框内＝不命中（免遮住底下的布景）");
    assert.strictEqual(hit(w, 400, 340), null, "块下缘外出余量");
    assert.strictEqual(hit(w, 440, 285), null, "行0 右缘外出余量");
    // 记号优先：标注文本压着一个城市记号，点在记号锚点 12px 内 → 取记号（记号画在标注之上）
    const [clon, clat] = at(428, 283);
    const wc = mkNote([{ type: "city", lon: clon, lat: clat }]);
    assert.strictEqual(hit(wc, 425, 285)!.id, "n1", "锚点先判＝压在标注上的记号不被抢走");
    assert.strictEqual(hit(wc, 400, 320)!.id, "n0", "离记号远处仍按文本体取标注");
    // 退化路径：无度量（node 无 document）＝旧的纯锚点判定；层门/pin 门对文本体同样生效
    assert.strictEqual(hit(w, 425, 285, { measure: null }), null, "无度量→退回锚点判定（旧行为）");
    assert.strictEqual(hit(w, 400, 300, { measure: null })!.id, "n0", "退回后锚点仍可点");
    assert.strictEqual(hit(w, 425, 285, { layers: { notes: false } }), null, "标注层关＝文本体也不可点");
    const wp = mkWorld([{ type: "label", 名称: "北疆巡狩总图\n附记", fs: 24, pin: "nw" }]);
    assert.strictEqual(hit(wp, 425, 285), null, "pin 屏幕角标注：文本体同样不可点");
  });
  it("pickEdge 宽河走廊随渲染河宽（点在河面即可选中）；无 widthM／道路仍 6px", () => {
    const zoom: Camera = { lon0: 100, lat0: 30, degPerPx: 0.001, w: 800, h: 600, flat: false };   // 战术级缩放
    const mkw = (widthM?: number): World => ({
      meta: { worldModel: "sphere", planetRadiusKm: 10000 }, factions: [], decor: [], terrainOverrides: [], units: [], nodes: [],
      edges: [{ type: "river", pts: [[99.9, 30], [100.1, 30]], ...(widthM ? { widthM } : {}) }]
    });
    // widthM=3000m → 渲染宽 ≈17.2px → 走廊 ≈12.6px：距中轴 10px 可选中（旧固定 6px 选不中）
    const wide = mkw(3000);
    assert.ok(pickEdge(zoom, wide.meta, wide, 3107, 400, 310), "宽河 10px 偏移命中");
    // 无 widthM（底宽 2.6px）：走廊仍 6px——10px 不中、5px 中（旧行为逐位保留）
    const thin = mkw();
    assert.strictEqual(pickEdge(zoom, thin.meta, thin, 3107, 400, 310), null, "窄河 10px 不中");
    assert.ok(pickEdge(zoom, thin.meta, thin, 3107, 400, 305), "窄河 5px 命中");
    // 多条命中取距中轴最近者：宽河河面上叠一条更近的道路 → 道路胜
    const both = mkw(3000);
    both.nodes = [{ id: "a", type: "city", lon: 99.9, lat: 30.008 }, { id: "b", type: "city", lon: 100.1, lat: 30.008 }] as WorldNode[];
    both.edges.push({ type: "road", from: "a", to: "b" });   // 道路在 y≈292，点击 (400,294)：距路 2px、距河 6px
    const hit = pickEdge(zoom, both.meta, both, 3107, 400, 294);
    assert.strictEqual(hit && hit.type, "road", "重叠处取距中轴最近者");
  });
  it("逐点河宽：画宽随柔化同式插值、两头不变；拾取走廊按逐点宽（宽的那头点得中、窄的那头同样偏移点不中）", () => {
    const zoom: Camera = { lon0: 100, lat0: 30, degPerPx: 0.001, w: 800, h: 600, flat: false };
    const e: Edge = { type: "river", pts: [[99.8, 30], [100, 30], [100.2, 30]], widthM: 3000, ws: [100, 1000, 3000] };
    const sh = riverShape({ worldModel: "sphere", planetRadiusKm: 10000 }, zoom, e), pm = sh.tp[sh.tp.length - 1] / 3000;
    assert.strictEqual(sh.pts.length, sh.px.length);
    assert.ok(Math.abs(sh.tp[0] - 100 * pm) < 1e-9 && sh.tp.every((v, k) => !k || v >= sh.tp[k - 1]), "两头宽不变、沿河单调");
    const w: World = { meta: { worldModel: "sphere", planetRadiusKm: 10000 }, factions: [], decor: [], terrainOverrides: [], units: [], nodes: [], edges: [e] };
    assert.ok(pickEdge(zoom, w.meta, w, 3107, 560, 310), "宽的那头（真宽约 17 px）偏 10 px 点得中");
    assert.strictEqual(pickEdge(zoom, w.meta, w, 3107, 240, 310), null, "窄的那头偏 10 px 点不中");
  });
  it("河的几何按边对象记：反复要的是同一份；换了点列、水面宽或每度里程才重算；带曲流的与只有底线的各记各的", () => {
    const meta: Meta = { worldModel: "sphere", planetRadiusKm: 10000 };
    const e: Edge = { type: "river", pts: [[99.8, 30], [100, 30.05], [100.2, 30]], widthM: 300 };
    const G = riverGeom(meta, e);
    assert.strictEqual(riverGeom(meta, e), G, "同一条河、什么都没变：同一份");
    e.widthM = 600;
    const G2 = riverGeom(meta, e);
    assert.notStrictEqual(G2, G, "水面宽变了");
    assert.ok(G2.w.every(v => v === 600));
    e.pts = e.pts!.map(p => [p[0], p[1] + 0.01] as [number, number]);
    const G3 = riverGeom(meta, e);
    assert.ok(G3 !== G2 && G3.pts[0][1] === 30.01, "换了点列");
    assert.notStrictEqual(riverGeom({ ...meta, planetRadiusKm: 6371 }, e), G3, "每度里程变了（判水面的真宽按度记）");
    const G4 = riverGeom(meta, e);
    e.pts![1] = [100, 30.2];
    const G5 = riverGeom(meta, e);
    assert.ok(G5 !== G4 && G5.pts.some(p => p[1] > 30.1), "原地换掉一个点也认得出");
    assert.strictEqual(riverGeom(meta, e), G5);
    const m: Edge = { type: "river", pts: [[99.8, 30], [100, 30], [100.2, 30]], widthM: 2000, mz: [3, 3, 3] };
    const full = riverGeom(meta, m), base = riverGeom(meta, m, false);
    assert.ok(full.m && !base.m, "前置：一份带曲流、一份只有底线");
    assert.ok(riverGeom(meta, m) === full && riverGeom(meta, m, false) === base, "两种轮着要也都是各自那一份");
  });
  it("riverNear 只会多留不会多裁：判它碰不到的河，柔化（与曲流）后的中线整条在矩形外——绘制与拾取靠它提前跳过", () => {
    const meta: Meta = { worldModel: "sphere", planetRadiusKm: 10000 };
    let seed = 99; const rnd = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const rivers: Edge[] = [];
    for (let k = 0; k < 40; k++) {
      let lon = 100 + rnd() * 4, lat = 30 + rnd() * 3, a = rnd() * 6.28; const pts: [number, number][] = [];
      for (let i = 0; i < 12; i++) { pts.push([lon, lat]); a += (rnd() - 0.5) * 1.2; lon += Math.cos(a) * 0.08; lat += Math.sin(a) * 0.08; }
      rivers.push({ type: "river", pts, widthM: 200 + rnd() * 3000, ...(k % 3 === 0 ? { mz: pts.map(() => 3) } : {}) });
    }
    let off = 0, on = 0;
    for (const dpp of [0.02, 0.004, 0.0008, 0.0002]) for (let t = 0; t < 6; t++) {
      const cam: Camera = { lon0: 100 + rnd() * 4, lat0: 30 + rnd() * 3, degPerPx: dpp, w: 800, h: 600, flat: false };
      for (const e of rivers) {
        if (riverNear(meta, cam, e, 0, 0, 0, cam.w, cam.h)) { on++; continue; }
        off++;
        const pp = projectSeq(cam, riverShape(meta, cam, e).pts), xs = pp.map(p => p[0]), ys = pp.map(p => p[1]);
        assert.ok(Math.max(...xs) < 0 || Math.min(...xs) > cam.w || Math.max(...ys) < 0 || Math.min(...ys) > cam.h, `中线还碰得到屏幕：${dpp}°/px`);
      }
    }
    assert.ok(off > 100 && on > 20, `两种都要有（裁掉 ${off}，留下 ${on}）`);
  });
  /* 缩到一个像素几十公里：真宽只有百分之几像素的河若还按两三个像素画，整球全景上是一团上百公里宽的粗线 */
  it("河的底宽：到中档地点隐去那一档为止按水面宽分档（逐位旧值），再缩小按屏上真宽分档并收细——越缩越细、大河始终比小河粗、细到不画的也点不中", () => {
    const [k0, k1] = RIVER_FAR_KM, tier = (w: number): number => 1 + 1.6 * Math.min(1, Math.max(0, Math.log10(w / 10) / 2));
    for (const w of [5, 60, 400, 3000]) for (const km of [0.4, 2, 9.3, k0]) assert.strictEqual(riverFloorPx(w, km), tier(w), `${w} m、${km} km/像素：该是旧值`);
    for (const w of [60, 400, 3000]) {
      let prev = riverFloorPx(w, k0);
      assert.ok(Math.abs(riverFloorPx(w, k0 * 1.001) - prev) < 0.01, "起点两侧连续");
      for (let km = k0 * 1.1; km < 6 * k1; km *= 1.1) { const v = riverFloorPx(w, km); assert.ok(v <= prev + 1e-12, `${w} m 的河在 ${km.toFixed(1)} km/像素反而变粗`); prev = v; }
    }
    assert.ok(riverFloorPx(3000, k1) > riverFloorPx(400, k1) && riverFloorPx(400, k1) > riverFloorPx(60, k1), "收到底之后大河仍比小河粗");
    assert.ok(riverFloorPx(8000, k1) <= RIVER_FAR_PX && riverFloorPx(8000, k1) > RIVER_FAR_PX - 0.01, "最粗不过 RIVER_FAR_PX");
    assert.ok(riverFloorPx(30, 2 * k1) < RIVER_MIN_PX, "整球全景上几十米宽的河细到不画");
    /* 拾取同判：一个像素 45 km 的整球全景上，30 m 的河点不中，3 km 的照旧点得中；放大回去 30 m 的也点得中 */
    const meta: Meta = { worldModel: "sphere", planetRadiusKm: 10000 }, far: Camera = { lon0: 0, lat0: 0, degPerPx: 45 / kmPerDeg(meta), w: 1400, h: 840, flat: false };
    const mk = (extra: Partial<Edge>): World => ({ meta, factions: [], decor: [], terrainOverrides: [], units: [], nodes: [], edges: [{ type: "river", pts: [[-30, 0], [0, 0], [30, 0]], ...extra }] });
    assert.strictEqual(pickEdge(far, meta, mk({ widthM: 30 }), 0, 700, 420), null, "整条一个宽的细河");
    assert.strictEqual(pickEdge(far, meta, mk({ widthM: 30, ws: [20, 30, 40] }), 0, 700, 420), null, "带逐点宽的细河");
    assert.ok(pickEdge(far, meta, mk({ widthM: 3000 }), 0, 700, 420) && pickEdge(far, meta, mk({ widthM: 3000, ws: [2000, 3000, 4000] }), 0, 700, 420), "大河照旧点得中");
    assert.ok(riverWpx(meta, far, { type: "river", widthM: 3000 }) < 2 && riverWpx(meta, { ...far, degPerPx: 5 / kmPerDeg(meta) }, { type: "river", widthM: 3000 }) === 2.6, "同一条河：全景上细，放大到 5 km/像素回到 2.6 px");
    assert.ok(pickEdge({ ...far, degPerPx: 5 / kmPerDeg(meta) }, meta, mk({ widthM: 30 }), 0, 700, 420), "放大回去细河点得中");
    assert.ok(pickEdge(far, meta, mk({}), 0, 700, 420), "没填水面宽的河不随缩放变（底宽恒 2.6 px）");
  });
  it("河头收尖：有逐点宽的河，较窄那一端不接别的河的端点才算河头；线宽在河头 RIVER_HEAD_PX 内从零长到满，短河只收一半长", () => {
    const R = (pts: [number, number][], ws?: number[]): Edge => ({ type: "river", pts, ...(ws ? { ws } : { widthM: 100 }) });
    const up = R([[0, 0], [1, 0]], [50, 100]), down = R([[1, 0], [2, 0]], [100, 200]), rev = R([[5, 5], [4, 5]], [300, 80]), plain = R([[7, 7], [8, 7]]), same = R([[9, 9], [10, 9]], [100, 100]);
    const road: Edge = { type: "road", from: "a", to: "b" };
    assert.deepStrictEqual(Array.from(riverHeads([up, down, rev, plain, same, road])), [0, -1, 1, -1, -1, -1], "上游段的首点、倒着画的末点是河头；接着上一段的、没有逐点宽的、两端等宽的不是");
    assert.deepStrictEqual(Array.from(riverHeads([down])), [0], "上一段没画出来时，这一段自己的上游端就是河头");
    const T = RIVER_HEAD_PX;
    assert.deepStrictEqual([0, T / 2, T, 5 * T].map(d => riverTaper(d, 10 * T, T, 0)), [0, 0.5, 1, 1], "首点收尖");
    assert.deepStrictEqual([10 * T, 9.5 * T, 9 * T, 0].map(d => riverTaper(d, 10 * T, 0, T)), [0, 0.5, 1, 1], "末点收尖");
    assert.deepStrictEqual([0, T / 4, T / 2, T].map(d => riverTaper(d, T, T, 0)), [0, 0.5, 1, 1], "河只有一个收尖长：收到一半长为止");
    assert.strictEqual(riverTaper(3, 100, 0, 0), 1, "不是河头的不收");
    /* 画出来的：河头 4 px 以内的河蓝圆头都细（太细的那几小段干脆不画）；上游接了一段之后，同一处照满宽画 */
    const zoom: Camera = { lon0: 100, lat0: 30, degPerPx: 0.001, w: 800, h: 600, flat: false }, meta: Meta = { worldModel: "sphere", planetRadiusKm: 10000 };
    const arcs: { x: number; r: number }[] = [], blue: { x: number; r: number }[] = [];
    const rec = new Proxy({ globalAlpha: 1 } as Record<string | symbol, unknown>, {
      get: (t, k) => k === "beginPath" ? () => { arcs.length = 0; } : k === "arc" ? (x: number, _y: number, r: number) => { arcs.push({ x, r }); }
        : k === "fill" ? () => { if (t.fillStyle === "#3f7fc4") blue.push(...arcs); } : k in t ? t[k] : () => {},
      set: (t, k, v) => { t[k] = v; return true; }
    }) as unknown as CanvasRenderingContext2D;
    const main = R([[99.9, 30], [100.1, 30]], [50, 200]), feeder = R([[99.7, 30], [99.9, 30]], [20, 50]), x0 = project(zoom, 99.9, 30)[0];
    const tipR = (edges: Edge[]): number => {
      blue.length = 0; drawEdges(rec, zoom, meta, { meta, factions: [], decor: [], terrainOverrides: [], units: [], nodes: [], edges }, 0, new Map(), {}, null, undefined);
      return Math.max(0, ...blue.filter(a => Math.abs(a.x - x0) < 4).map(a => a.r));
    };
    assert.ok(tipR([main]) < 0.2, "河头那几个像素是细的");
    assert.ok(tipR([feeder, main]) > 0.5, "上游接着别的河：这一点不是河头，照满宽画");
  });
  /* 宽河当水体由地形渲染器画（render/rivers）：叠加层按同一份门槛跳过那些段，线头不伸进水面；地形没画河时宽河照旧画成线 */
  it("河当水体：地形画的段叠加层跳过（选中描两岸红晕）、线头不补进水面、末端进干流或水格渐隐、河口展宽不过门槛；地形没画就照旧画线", () => {
    const zoom: Camera = { lon0: 100, lat0: 30, degPerPx: 0.0005, w: 800, h: 600, flat: false };
    const meta: Meta = { worldModel: "sphere", planetRadiusKm: 10000 };
    const fills: { style: string; alpha: number }[] = [], strokes: string[] = [], xs: number[] = [];
    const rec = new Proxy({ globalAlpha: 1 } as Record<string | symbol, unknown>, {
      get: (t, k) => k === "fill" ? () => { fills.push({ style: String(t.fillStyle), alpha: t.globalAlpha as number }); }
        : k === "stroke" ? () => { strokes.push(String(t.strokeStyle)); }
        : k === "moveTo" || k === "lineTo" ? (x: number) => { xs.push(x); }
        : k === "arc" ? (x: number, _y: number, r: number) => { xs.push(x + r); }
        : k in t ? t[k] : () => {},
      set: (t, k, v) => { t[k] = v; return true; }
    }) as unknown as CanvasRenderingContext2D;
    const mk = (edges: Edge[]): World => ({ meta, factions: [], decor: [], terrainOverrides: [], units: [], nodes: [], edges });
    const rvOf = (w: World) => { const s = riverSet(meta, w, 3107, zoom.degPerPx); return s ? { set: s, thr: riverThr(zoom.degPerPx) } : undefined; };
    const draw = (w: World, rv: ReturnType<typeof rvOf> | undefined, sel: string | null = null, grid?: Grid): void => {
      fills.length = 0; strokes.length = 0; xs.length = 0; drawEdges(rec, zoom, meta, w, 3107, new Map(), {}, sel, grid, rv);
    };
    const blue = (a = 1) => fills.filter(x => x.style === "#3f7fc4" && x.alpha < a);
    assert.ok(600 / 1000 / (2 * Math.PI * 10000 / 360) / zoom.degPerPx >= RIVER_WATER_PX, "前提：600 m 真宽过门槛");
    const wide = mk([{ id: "e", type: "river", pts: [[99.7, 30], [99.9, 30], [100.1, 30], [100.3, 30]], widthM: 600 }]);
    draw(wide, rvOf(wide));
    assert.strictEqual(fills.length, 0, "整条过门槛：叠加层一笔不画（水面在地形渲染器里）");
    draw(wide, rvOf(wide), "e");
    assert.ok(strokes.includes("rgba(192,57,43,.35)") && !blue(2).length, "选中：沿两岸描红晕、不盖水面");
    draw(wide, undefined);
    assert.ok(blue(2).length > 0, "地形没画河（推演底图 / 地形层关）：宽河照旧画成线");
    /* 上游窄、下游宽：线只画到第一段水面段的起点，那一头不补圆头 */
    const mix = mk([{ type: "river", pts: [[99.7, 30], [99.9, 30], [100.1, 30], [100.3, 30]], widthM: 1200, ws: [100, 100, 1200, 1200] }]);
    const sh = riverShape(meta, zoom, mix.edges[0]), k0 = sh.g.findIndex((g, k) => k < sh.g.length - 1 && Math.min(g, sh.g[k + 1]) >= riverThr(zoom.degPerPx));
    const xt = 400 + (sh.pts[k0][0] - 100) * Math.cos(30 * Math.PI / 180) / zoom.degPerPx;
    draw(mix, rvOf(mix));
    assert.ok(k0 > 0 && blue(2).length > 0 && Math.max(...xs) <= xt + 1e-6, `线画到 x≤${xt.toFixed(2)}：实到 ${Math.max(...xs).toFixed(2)}`);
    draw(mix, undefined);
    assert.ok(Math.max(...xs) > 790, "地形没画河：整条画线");
    /* 支流末端落在画成水面的干流里：末段渐隐（同水格之规）；干流没画成水面时线照旧接线 */
    const trib = mk([{ type: "river", pts: [[99.7, 30], [100.3, 30]], widthM: 1200 }, { type: "river", pts: [[100, 30.1], [100, 30.05], [100, 30]], widthM: 50 }]);
    draw(trib, rvOf(trib));
    assert.ok(blue(0.1).length > 0, "进干流的那一头淡到近 0");
    draw(trib, undefined);
    assert.strictEqual(blue(1).length, 0, "干流是线时不渐隐");
    /* 尾端落在水格上（湖、海）：线状的末段渐隐；没有网格不知道哪是水，不渐隐 */
    const grid = { bb: { lonMin: 99.6, latMin: 29.8, lonMax: 100.4, latMax: 30.2 }, step: 0.2, cols: 4, rows: 2,
      cells: [["plain", "plain", "plain", "water"], ["plain", "plain", "plain", "water"]] } as unknown as Grid;   // 东头一列是水
    const thin = mk([{ type: "river", pts: [[99.7, 30], [99.9, 30], [100.1, 30], [100.3, 30]], widthM: 100, ws: [100, 100, 100, 200] }]);
    draw(thin, rvOf(thin), null, grid);
    const faded = blue(1).map(x => x.alpha);
    assert.ok(faded.length >= 3 && faded.some(a => a < 0.1), `尾端逐段淡下去：${faded.map(a => a.toFixed(2)).join(" ")}`);
    draw(thin, rvOf(thin));
    assert.strictEqual(blue(1).length, 0, "没有网格就不渐隐");
    /* 河口展宽那一点（2×）不让线状河的末段单独跳成水面：判水面的真宽封顶在 widthM */
    const wm = Math.round(2.4 * zoom.degPerPx * (2 * Math.PI * 10000 / 360) * 1000);
    const mouth = mk([{ type: "river", pts: [[99.7, 30], [99.9, 30], [100.1, 30], [100.3, 30]], widthM: wm, ws: [wm, wm, wm, 2 * wm] }]);
    assert.ok(riverSet(meta, mouth, 3107, 1e-6)!.gmax < riverThr(zoom.degPerPx), `真宽约 2.4 px（${wm} m）：一段都不过门槛`);
    draw(mouth, rvOf(mouth));
    assert.ok(Math.max(...xs) > 790, "整条画线，末段不跳成水面");
  });
  it("decorSizePx：线性段与旧公式逐位；KNEE 后缓增单调；深放大封顶 CAP；id 抖动 ±10% 有界", () => {
    assert.strictEqual(decorSizePx("peak", 1, 0.02, 0.001), 11 * 1 * ((0.02 / 0.001) / 14), "线性段=旧公式（同结合序）");
    assert.strictEqual(decorSizePx("没有这种", 1, 0.02, 0.001), 5 * 1 * ((0.02 / 0.001) / 14), "未知种类回退基准 5");
    const atKnee = decorSizePx("peak", 1, 46 * 14 / 11 * 0.001, 0.001);
    assert.ok(Math.abs(atKnee - 46) < 1e-9, "拐点处连续");
    let prev = 0;
    for (const st of [0.06, 0.1, 0.2, 0.5, 2, 10]) { const s = decorSizePx("peak", 1, st, 0.001); assert.ok(s >= prev, "缓增段单调不减（封顶后持平）"); prev = s; }
    assert.ok(Math.abs(decorSizePx("peak", 1, 1e5, 0.001) - DECOR_CAP) < 1e-9, "深放大封顶（原 420px 退场语义已改：符号永不消失）");
    const plain = decorSizePx("peak", 1, 0.02, 0.001);
    for (const id of ["a", "d0", "任意-id"]) {
      const s = decorSizePx("peak", 1, 0.02, 0.001, id);
      assert.ok(s >= plain * 0.9 - 1e-9 && s <= plain * 1.1 + 1e-9, "id 抖动有界");
      assert.strictEqual(s, decorSizePx("peak", 1, 0.02, 0.001, id), "同 id 恒同值（出图逐次一致）");
    }
  });
  it("pickDecor 命中所画的体（印章站在锚点上、体在其上方）：顶尖可点、体外 13px 余量、并列取锚点最近", () => {
    const cam: Camera = { lon0: 100, lat0: 30, degPerPx: 0.001, w: 800, h: 600, flat: true };
    const meta = { worldModel: "flat" as const };
    const mk = (...lons: number[]): World => ({
      meta, factions: [], nodes: [], edges: [], units: [], terrainOverrides: [],
      decor: lons.map((lon, i) => ({ id: "d" + i, kind: "peak", lon, lat: 30 }))
    });
    // step .05／degPerPx .001 → 线性段：s=decorSizePx(含 d0 的 id 抖动)；体=PRIM_BOX.peak [0.92,1,0.5]×s。
    // 期望按 decorSizePx 同源推出＝锁「拾取与绘制用同一几何」；尺寸函数自身另有精确值测试防同表自证。
    const w = mk(100);
    const s = decorSizePx("peak", 1, 0.05, 0.001, "d0");
    assert.ok(s > 30 && s <= 46, "此机位落在线性段");
    const hit = (x: number, y: number) => pickDecor(cam, meta, w, 3107, x, y, 0.05);
    assert.ok(hit(400, 300 - s - 5), "顶尖上方 5px 在余量内（旧对称圆拾取在此落空）");
    assert.ok(hit(400 - 0.92 * s - 8, 300), "左缘外 8px 在余量内");
    assert.ok(hit(400, 300 + 0.5 * s + 12), "体下缘外 12px 仍在余量内");
    assert.ok(!hit(400, 300 + 0.5 * s + 15), "体下缘外 15px 出余量");
    assert.ok(!hit(400 - 0.92 * s - 15, 300), "体左缘外 15px 出余量");
    assert.ok(!hit(400, 300 - s - 15), "顶尖外 15px 出余量");
    // 并列（两枚体重叠、点落在公共部分）：比锚点距离取最近者，不按数组序先到先得
    const two = mk(100, 100.02);   // 锚点 400 与 420
    const near = (x: number) => pickDecor(cam, meta, two, 3107, x, 300, 0.05);
    assert.strictEqual(near(428)?.id, "d1", "点在两体内、离 d1 锚点近");
    assert.strictEqual(near(400)?.id, "d0", "点在两体内、离 d0 锚点近");
    // 深放大封顶（⚠ 期望有意翻转：原「s>420 退场＝不按体拾取」——缓增封顶后符号永不消失，体照拾）
    const sBig = decorSizePx("peak", 1, 0.6, 0.001, "d0");
    assert.ok(sBig > 46 && sBig <= DECOR_CAP + 1e-9, "深放大走缓增封顶");
    const big = (x: number, y: number) => pickDecor(cam, meta, w, 3107, x, y, 0.6);
    assert.ok(big(400, 300 - sBig + 2), "封顶后顶尖仍可点（符号不再蒸发）");
    assert.ok(!big(400, 300 - sBig - 16), "封顶体之外仍拾不中");
  });
});

describe("战术图生成（快照烘焙）", () => {
  const srcWorld = (): World => ({
    meta: { 名称: "母图", worldModel: "sphere", planetRadiusKm: 10000, terrain: "sample", calendar: { months: 12, dpm: 30 }, vault: "V", kmPerDeg: 111 },
    factions: [
      { id: "fa", 名称: "甲", color: "#a00" },
      { id: "fb", 名称: "乙", color: "#00a", since: 3200 },                                     // yr=3107 未存续
      { id: "fp", 名称: "丙", color: "#0a0", paint: [
        { cells: [[10, 10]], since: 3100, until: 3110 }, { cells: [[20, 20]], since: 3120 }]     // 仅第一层当年生效
      }
    ],
    nodes: [
      { id: "in1", 名称: "城A", type: "city", lon: 112.0, lat: 34.5, faction: "fa", since: 3000, until: 3200,
        owners: [{ faction: "fa", until: 3105 }, { faction: "fp", since: 3105 }] },              // yr=3107 归 fp
      { id: "in2", 名称: "城B", type: "town", lon: 112.2, lat: 34.4 },
      { id: "out", 名称: "远城", type: "city", lon: 120.0, lat: 40.0, faction: "fa" },
      { id: "gone", 名称: "废城", type: "city", lon: 112.1, lat: 34.5, until: 3050 },
      { id: "evX", 名称: "旁役", type: "event", evtype: "battle", lon: 112.05, lat: 34.5, year: 3107 }
    ],
    edges: [{ from: "in1", to: "in2", type: "road", since: 3000 }, { from: "in1", to: "out", type: "road" }],
    decor: [{ id: "d1", lon: 112.0, lat: 34.5, kind: "tree" }, { id: "d2", lon: 120.0, lat: 40.0, kind: "pine" }],
    terrainOverrides: [
      { id: undefined, lon: 112.0, lat: 34.5, t: "mountain" } as never,                          // 无 step → 应补 1
      { lon: 112.1, lat: 34.5, t: "water", step: 1 }, { lon: 120.0, lat: 40.0, t: "forest" }
    ],
    units: []
  });
  const ev = { id: "evHL", 名称: "会战", type: "event", evtype: "battle", lon: 112.0, lat: 34.5, year: 3107 } as WorldNode;
  /** 母图涂改带进子图的对账：子图每格盖到的高程合计 / 地貌，与该格格心逆投影回母图那一格的逐格相同（只看有涂改的格）。
      bad＝对不上的格，hit＝母图那边有涂改的子图格 */
  const carryCheck = (src: World, w: World, c: WorldNode, yr: number): { bad: number; hit: number } => {
    const pg = gridGeom(src.meta), cg = gridGeom(w.meta), cos = lonCos(src.meta, c.lat), N = pg.cols * pg.rows, M = cg.cols * cg.rows;
    const hP = new Float64Array(N), tP: (string | null)[] = new Array(N).fill(null), hK = new Float64Array(M), tK: (string | null)[] = new Array(M).fill(null);
    const stamp = (list: (TerrainOverride | HeightOverride)[] | undefined, g: ReturnType<typeof gridGeom>, h: Float64Array, t: (string | null)[]) => {
      for (const o of list || []) {
        if (!activeAt(o, yr)) continue;
        const rc = stampRect(o, g); if (!rc) continue;
        for (let r = rc.r0; r <= rc.r1; r++) for (let x = rc.c0; x <= rc.c1; x++) {
          const i = r * g.cols + x;
          if ("dh" in o) h[i] += o.dh; else t[i] = canonComposite(o.t);
        }
      }
    };
    stamp(src.heightOverrides, pg, hP, tP); stamp(src.terrainOverrides, pg, hP, tP);
    stamp(w.heightOverrides, cg, hK, tK); stamp(w.terrainOverrides, cg, hK, tK);
    let bad = 0, hit = 0;
    for (let r = 0; r < cg.rows; r++) for (let x = 0; x < cg.cols; x++) {
      const lon = c.lon + (cg.bb.lonMin + (x + 0.5) * cg.step - c.lon) / cos, lat = cg.bb.latMin + (r + 0.5) * cg.step;
      const pc = Math.floor((lon - pg.bb.lonMin) / pg.step), pr = Math.floor((lat - pg.bb.latMin) / pg.step), j = pr * pg.cols + pc, i = r * cg.cols + x;
      const inP = pc >= 0 && pr >= 0 && pc < pg.cols && pr < pg.rows, wh = inP ? hP[j] : 0, wt = inP ? tP[j] : null;
      if (wh || wt) hit++;
      if (Math.abs(hK[i] - wh) > 1e-9 || tK[i] !== wt) bad++;
    }
    return { bad, hit };
  };

  it("生成器画的河带进战术图后是普通的河：去掉 gen 标记，水面宽照留", () => {
    const src = srcWorld();
    src.edges.push({ type: "river", pts: [[111.5, 34.5], [112.5, 34.52]], widthM: 120, gen: true });
    const e = createTacticalWorld(src, ev, 200, {}).edges.find(x => x.type === "river")!;
    assert.ok(e && !("gen" in e) && e.widthM === 120);
  });
  it("meta：mapKind/battleYear/tacSpan/parent/名称/继承字段/view；子图恒平面+盖章（⚠ 期望有意翻转,2026-08-13 平面化）", () => {
    const w = createTacticalWorld(srcWorld(), ev, 200, { parentMapId: "m1", today: "2026-07-05" });
    assert.strictEqual(w.meta.mapKind, "tactical");
    assert.strictEqual(w.meta.battleYear, 3107);
    assert.deepStrictEqual(w.meta.tacSpan, [3107 * 360, 3108 * 360 - 1]);
    assert.strictEqual(w.meta.名称, "会战·战术");
    assert.deepStrictEqual(w.meta.parent, { map: "m1", mapName: "母图", event: "evHL", eventName: "会战" });
    assert.strictEqual(w.meta.climate, undefined, "母图没设气候档＝子图也不写");
    assert.strictEqual(createTacticalWorld({ ...srcWorld(), meta: { ...srcWorld().meta, climate: "arid" } }, ev, 200, {}).meta.climate, "arid", "气候档随图继承");
    assert.strictEqual(w.meta.reliefSeed, reliefSeedOf(srcWorld().meta), "起伏种子随图继承（物化后子图没有 genSeed）");
    assert.strictEqual(createTacticalWorld({ ...srcWorld(), meta: { ...srcWorld().meta, reliefSeed: 4242 } }, ev, 200, {}).meta.reliefSeed, 4242);
    /* 平面化三处：worldModel 恒 flat；kmPerDeg＝母图每纬度里程（球面母图按半径换算,原样携带的
       旧 kmPerDeg 111 只对平面母图有意义）；星球半径不携带（平面无半径） */
    assert.strictEqual(w.meta.worldModel, "flat");
    assert.ok(!("planetRadiusKm" in w.meta), "平面子图不带星球半径");
    assert.ok(Math.abs(w.meta.kmPerDeg! - 2 * Math.PI * 10000 / 360) < 0.001, `kmPerDeg＝母图每纬度里程（实得 ${w.meta.kmPerDeg}）`);
    assert.strictEqual(w.meta.terrain, "sample");
    assert.strictEqual(w.meta.vault, "V");
    assert.deepStrictEqual(w.meta.calendar, { months: 12, dpm: 30 });
    assert.strictEqual(w.meta.更新, "2026-07-05");
    assert.strictEqual(w.meta.view!.lon0, 112.0);
    assert.strictEqual(w.meta.view!.lat0, 34.5);
    assert.ok(w.meta.view!.degPerPx0! > 0);
    assert.deepStrictEqual(w.units, []);
    /* 直径钳进 TAC_DIA_KM + 盖章：200 km 照给，撞列数封顶、格边 125 m */
    const span = (w.meta.bbox!.latMax - w.meta.bbox!.latMin) * w.meta.kmPerDeg!;
    assert.ok(Math.abs(span - 200) < 0.5, `dia=200 照给（实得 ${span.toFixed(1)}）`);
    assert.strictEqual(w.meta.gridN, autoGridN(w.meta), "烘焙同规盖章");
    assert.strictEqual(w.meta.gridN, 1600, "过 160 km 撞列数封顶");
  });
  it("切平面投影：带入内容的经度按中心纬度折算（lon′=心+(lon−心)×cosφ）＝落真实公里位", () => {
    const w = createTacticalWorld(srcWorld(), ev, 60, {});
    const cosc = Math.cos(34.5 * Math.PI / 180);
    const in2 = w.nodes.find(n => n.id === "in2")!;
    assert.strictEqual(in2.lon, +(112 + 0.2 * cosc).toFixed(4), "东偏 0.2° 的城按 cosφ 折进平面");
    assert.strictEqual(in2.lat, 34.4, "纬向不折");
    assert.strictEqual(w.nodes.find(n => n.id === "in1")!.lon, 112, "中心处的点不动");
    const cc = carryCheck(srcWorld(), w, ev, 3107);
    assert.ok(cc.hit > 0 && cc.bad === 0, `涂改按格心逆投影回母图取（对不上 ${cc.bad} / ${cc.hit} 格）`);
    /* 物理核对：in2 与中心的东西向距离,平面账 ＝ 母图球面账（这正是投影的目的;照抄经纬会 +27%@34.5°） */
    const flatKm = Math.abs(in2.lon - 112) * w.meta.kmPerDeg!;
    const sphereKm = 0.2 * (2 * Math.PI * 10000 / 360) * cosc;
    assert.ok(Math.abs(flatKm - sphereKm) < 0.2, `平面账 ${flatKm.toFixed(1)}km ≈ 球面账 ${sphereKm.toFixed(1)}km`);
  });
  it("高程涂改与起伏随烘焙继承（当年生效的才带、时段剥离、罩住的子图格＝母图那一格）", () => {
    const src = srcWorld();
    src.meta.relief = 0.7; src.meta.elevUnitM = 1500; src.meta.contourM = 100;
    src.heightOverrides = [
      { lon: 112.0, lat: 34.5, dh: 0.2 },                    // 带入：没有 step＝母图一格
      { lon: 120.0, lat: 40.0, dh: 0.3 },                    // 出界剔除
      { lon: 112.1, lat: 34.4, dh: 0.1, until: 3050 }        // 当年失效剔除
    ];
    const w = createTacticalWorld(src, ev, 200, {});
    assert.ok(w.heightOverrides!.length > 0 && w.heightOverrides!.every(o => o.dh === 0.2 && !("until" in o)), "只带当年生效的那一条，时段剥离");
    const cc = carryCheck(src, w, ev, 3107);
    assert.ok(cc.hit > 0 && cc.bad === 0, `子图罩住的格＝母图那一格（对不上 ${cc.bad} / ${cc.hit} 格）`);
    assert.ok(!("upliftOverrides" in createTacticalWorld({ ...src, upliftOverrides: [{ lon: 112.0, lat: 34.5, peakM: 3000 }] }, ev, 200, {})), "画抬升不随烘焙进战术图（战术图不解中尺度）");
    assert.strictEqual(w.meta.relief, 0.7);
    assert.strictEqual(w.meta.elevUnitM, 1500);
    assert.strictEqual(w.meta.contourM, 100);
  });
  it("母图涂改按子图格网重盖：球面母图相邻的章不在子图上压出双倍，同尺度的战术母图不错格、不漏格", () => {
    // 球面平原战略图：一块逐格高程涂改、一枚 1° 粗章、一枚没有 step 的；子图格心与母图格边错开
    const s = blankWorld({ 名称: "球", terrain: "plain", worldModel: "sphere", planetRadiusKm: 6371, bbox: { lonMin: 100, lonMax: 120, latMin: 30, latMax: 45 } }, "d"), g = gridGeom(s.meta);
    s.heightOverrides = [{ lon: 110.2, lat: 37.1, dh: 0.03, step: 1 }, { lon: 110.05, lat: 36.95, dh: -0.02 }];
    for (let r = 110; r < 125; r++) for (let c = 160; c < 175; c++) s.heightOverrides.push({ lon: +(g.bb.lonMin + (c + 0.5) * g.step).toFixed(4), lat: +(g.bb.latMin + (r + 0.5) * g.step).toFixed(4), dh: 0.05, step: +g.step.toFixed(7) });
    for (const [lon, lat, d] of [[110.0123, 37.0071, 60], [110.2, 37.2, 20]] as const) {
      const e = { id: "e", type: "event", lon, lat, year: 0 } as WorldNode, w = createTacticalWorld(s, e, d, {}), cc = carryCheck(s, w, e, 0);
      assert.ok(cc.hit > 0 && cc.bad === 0, `球面母图→${d} km：对不上 ${cc.bad} / ${cc.hit} 格`);
    }
    // 平面战术图：逐格的高程与地貌涂改，子图中心错开小半格
    const t = blankTacticalWorld({ 名称: "平", lon: 114, lat: 38, diaKm: 60, battleYear: 100 }, "d"), tg = gridGeom(t.meta);
    t.heightOverrides = []; t.terrainOverrides = [];
    for (let r = 250; r < 350; r++) for (let c = 250; c < 350; c++) {
      const lon = +(tg.bb.lonMin + (c + 0.5) * tg.step).toFixed(4), lat = +(tg.bb.latMin + (r + 0.5) * tg.step).toFixed(4), step = +tg.step.toFixed(7);
      t.heightOverrides.push({ lon, lat, dh: 0.01 * ((r + c) % 7), step });
      if ((r * 3 + c) % 5 === 0) t.terrainOverrides.push({ lon, lat, t: "mountain", step });
    }
    const e = { id: "e", type: "event", lon: 114.00037, lat: 38.00041, year: 100 } as WorldNode, w = createTacticalWorld(t, e, 20, {}), cc = carryCheck(t, w, e, 100);
    assert.ok(cc.hit > 1000 && cc.bad === 0, `战术母图→20 km：对不上 ${cc.bad} / ${cc.hit} 格`);
    assert.ok(w.heightOverrides!.length <= t.heightOverrides.length, "同尺度的章一格一枚，不比母图多");
  });
  /* —— 底稿快照物化（2026-08-26）：auto/island 底稿锚图框,子图换 bbox 即重摇（实测同点 78~94% 不同）——
     烘焙改为把母图当年可见网格烙成子图涂改、子图底稿 plain。下三测锁「母子图同点地貌一致」不变量。 —— */
  const cellOf = (g: Grid, lon: number, lat: number): string => {
    const c = Math.floor((lon - g.bb.lonMin) / g.step), r = Math.floor((lat - g.bb.latMin) / g.step);
    return g.cells[Math.max(0, Math.min(g.rows - 1, r))][Math.max(0, Math.min(g.cols - 1, c))];
  };

  it("auto 母图（平面）烘焙＝真快照：子图任意点最终地貌与母图同点一致，且叠上母图涂改", () => {
    const src = srcWorld();
    src.meta = { ...src.meta, worldModel: "flat", kmPerDeg: 111.19, terrain: "auto", genSeed: 1234, genStyle: "continent",
      bbox: { lonMin: 105, lonMax: 118, latMin: 28, latMax: 41 } };
    src.terrainOverrides = [{ lon: 112.02, lat: 34.52, t: "water", step: 1 }];   // 母图手涂的湖（1° 粗块）
    const w = createTacticalWorld(src, ev, 140, {});
    assert.strictEqual(w.meta.terrain, "plain", "底稿改 plain＝快照即全部");
    assert.ok(!("genSeed" in w.meta) && !("genStyle" in w.meta), "不再携带生成器参数");
    assert.ok(w.terrainOverrides.length > 0 && w.terrainOverrides.length <= BAKE_CAP);
    const mg = buildGridCells(src.meta, src.terrainOverrides, 3107);
    const sg = buildGridCells(w.meta, w.terrainOverrides, 3107);
    /* 平面母图 cosφ=1＝坐标恒等,可在整个子图幅上撒点逐点比对（避开母格边界半格取样） */
    let same = 0, total = 0;
    for (let i = 0; i < 15; i++) for (let j = 0; j < 15; j++) {
      const lon = mg.bb.lonMin + (Math.floor((112 - 0.6 + i * 0.08 - mg.bb.lonMin) / mg.step) + 0.5) * mg.step;
      const lat = mg.bb.latMin + (Math.floor((34.5 - 0.6 + j * 0.08 - mg.bb.latMin) / mg.step) + 0.5) * mg.step;
      if (lon < w.meta.bbox!.lonMin || lon > w.meta.bbox!.lonMax || lat < w.meta.bbox!.latMin || lat > w.meta.bbox!.latMax) continue;
      total++;
      if (cellOf(sg, lon, lat) === cellOf(mg, lon, lat)) same++;
    }
    assert.ok(total > 100, `采样量足（实得 ${total}）`);
    assert.strictEqual(same, total, `母子图同点地貌逐点一致（${same}/${total}）`);
    assert.strictEqual(cellOf(sg, 112.02, 34.52), "water", "母图手涂的湖烙进快照");
  });

  it("island 母图（球面）烘焙＝真快照：子图边缘不再凭空落水，物化章与母图同点一致", () => {
    const src = srcWorld();
    src.meta = { ...src.meta, terrain: "island", bbox: { lonMin: 90, lonMax: 130, latMin: 20, latMax: 50 } };
    src.terrainOverrides = [];
    const w = createTacticalWorld(src, ev, 140, {});   // ev 在 112/34.5＝母图腹地（island 腹地恒 plain）
    assert.strictEqual(w.meta.terrain, "plain");
    const mg = buildGridCells(src.meta, [], 3107);
    for (const o of w.terrainOverrides)
      assert.strictEqual(o.t, cellOf(mg, 112 + (o.lon - 112) / Math.cos(34.5 * Math.PI / 180), o.lat),
        `物化章=母图同点类别（逆投影后取样,${o.lon},${o.lat}）`);
    const sg = buildGridCells(w.meta, w.terrainOverrides, 3107);
    const bb = w.meta.bbox!;
    for (const [lon, lat] of [[bb.lonMin + sg.step, bb.latMin + sg.step], [bb.lonMax - sg.step, bb.latMax - sg.step]] as const)
      assert.strictEqual(cellOf(sg, lon, lat), "plain", "子图边缘＝母图腹地的平原（旧行为：island 重摇＝边缘落水）");
  });

  it("细格母图（旧 auto 战术图再烘）：k×k 粗采封章数 ≤BAKE_CAP、章尺寸随之放大", () => {
    const src = srcWorld();
    const half = 15 / 111.19;   // 30km 战场
    src.meta = { ...src.meta, mapKind: "tactical", worldModel: "flat", kmPerDeg: 111.19, terrain: "auto", genSeed: 7,
      bbox: { lonMin: 112 - half, lonMax: 112 + half, latMin: 34.5 - half, latMax: 34.5 + half } };
    src.terrainOverrides = [];
    const w = createTacticalWorld(src, { ...ev, lon: 112, lat: 34.5 } as WorldNode, 30, {});
    assert.ok(w.terrainOverrides.length > 0 && w.terrainOverrides.length <= BAKE_CAP, `章数 ${w.terrainOverrides.length} ≤ ${BAKE_CAP}`);
    const mstep = gridStepDeg(src.meta);
    assert.ok(w.terrainOverrides.every(o => (o.step as number) > mstep * 1.5), "粗采瓦片的章尺寸＝k×母格边（k>1）");
  });

  it("侵蚀计算档：缺省随母图（自动档不落键），作者选的档压过母图", () => {
    const src = srcWorld();
    assert.strictEqual(createTacticalWorld(src, ev, 60, {}).meta.erode, undefined, "母图缺键＝自动档＝子图也不落键");
    src.meta.erode = "base";
    assert.strictEqual(createTacticalWorld(src, ev, 60, {}).meta.erode, "base", "母图手动档：没侵蚀的涂改在子图上也不被侵蚀");
    assert.strictEqual(createTacticalWorld(src, ev, 60, { erode: "none" }).meta.erode, "none");
    assert.strictEqual(createTacticalWorld(src, ev, 60, { erode: "all" }).meta.erode, undefined);
    assert.strictEqual(src.meta.erode, "base", "母图不动");
  });
  it("手动档的子图继承母图「哪些涂改收进了侵蚀」：自动档母图＝全收；手动档母图照它记的那份烘一遍，没记就不带", () => {
    const src = srcWorld();
    src.heightOverrides = [{ lon: ev.lon, lat: ev.lat, dh: 0.2, step: 0.1 }];
    const seen = (w: World) => erodeBasis(w);
    const fromAuto = createTacticalWorld(src, ev, 60, { erode: "base" });
    assert.deepStrictEqual(fromAuto.baseOverrides, {}, "自动档母图上全都侵蚀过：子图三轴都是现状");
    assert.deepStrictEqual(seen(fromAuto).height, fromAuto.heightOverrides);
    assert.strictEqual(createTacticalWorld(src, ev, 60, {}).baseOverrides, undefined, "子图不是手动档：不带");
    src.meta.erode = "base";
    const legacy = createTacticalWorld(src, ev, 60, {});
    assert.strictEqual(legacy.baseOverrides, undefined, "母图没记过：子图照缺键读");
    assert.strictEqual(seen(legacy).height, undefined, "手雕高程在子图上也不进侵蚀");
    src.baseOverrides = { height: [], terrain: src.terrainOverrides.slice(0, 1) };
    const kid = createTacticalWorld(src, ev, 60, {});
    assert.deepStrictEqual(kid.baseOverrides!.height, [], "母图记的空高程：子图也空");
    assert.ok(kid.heightOverrides!.length > 0 && kid.heightOverrides!.every(o => o.dh === 0.2), "现状的高程涂改照旧带过来");
    const only = createTacticalWorld({ ...src, terrainOverrides: src.terrainOverrides.slice(0, 1) }, ev, 60, {});
    assert.deepStrictEqual(kid.baseOverrides!.terrain, only.terrainOverrides, "地貌那一轴＝拿母图记的那份照同一条路烘出来的");
    src.baseOverrides = {};
    assert.deepStrictEqual(createTacticalWorld(src, ev, 60, {}).baseOverrides, {}, "母图全收进去了：子图也全收");
    assert.strictEqual(createTacticalWorld(src, ev, 60, { erode: "none" }).baseOverrides, undefined);
  });
  it("earth 历法母图：calendar 原样继承、tacSpan=当年 JDN、说明用公元纪年", () => {
    const src = srcWorld();
    src.meta.calendar = { kind: "earth" };
    const w = createTacticalWorld(src, { ...ev, year: 1863 } as WorldNode, 200, {});
    const E = calOf({ kind: "earth" });
    assert.deepStrictEqual(w.meta.calendar, { kind: "earth" });
    assert.strictEqual(w.meta.battleYear, 1863);
    assert.deepStrictEqual(w.meta.tacSpan, [tacT(E, 1863, 1, 1), tacT(E, 1864, 1, 1) - 1]);
    assert.ok(String(w.meta.说明).includes("公元1863"));
    const wm = createTacticalWorld(src, { ...ev, year: yearMonthT(E, 1815, 6) } as WorldNode, 200, {});
    assert.deepStrictEqual(wm.meta.tacSpan, [tacT(E, 1815, 6, 1), tacT(E, 1816, 6, 1) - 1], "事件带月：自该月首日起一年，不带时分");
    assert.deepStrictEqual(blankTacticalWorld({ 名称: "月", lon: 114, lat: 38, diaKm: 20, battleYear: yearMonthT(E, 1815, 6), calendar: { kind: "earth" } }, "d").meta.tacSpan,
      wm.meta.tacSpan, "直接新建同规");
  });
  it("地点：出界/失效/事件点剔除，归属沿革烘焙为当年归属，since/until/owners 剥离", () => {
    const w = createTacticalWorld(srcWorld(), ev, 200, {});
    assert.deepStrictEqual(w.nodes.map(n => n.id), ["in1", "in2"], "出界(out)/失效(gone)/事件点(evX)不带入");
    const in1 = w.nodes[0];
    assert.strictEqual(in1.faction, "fp", "owners 沿革烘焙为 yr=3107 当年归属");
    assert.ok(!("owners" in in1), "owners 键剥离");
    assert.ok(!("since" in in1) && !("until" in in1), "存在时段剥离");
    assert.ok(!("faction" in w.nodes[1]), "无归属者不留 faction 键");
  });
  it("连线：仅两端都在的当年连线；布景/涂改按 bbox+当年，涂改重盖成子图格网上的章；派系按存续+涂域烘焙", () => {
    const w = createTacticalWorld(srcWorld(), ev, 200, {});
    assert.strictEqual(w.edges.length, 1, "一端出界的连线剔除");
    assert.ok(!("since" in w.edges[0]));
    assert.deepStrictEqual(w.decor.map(d => d.id), ["d1"], "出界布景剔除");
    assert.ok(w.terrainOverrides.length > 0 && !w.terrainOverrides.some(o => o.t === "forest"), "出界涂改剔除");
    const cg = gridGeom(w.meta);
    for (const o of w.terrainOverrides) {
      const rc = stampRect(o, cg)!, k = rc.c1 - rc.c0 + 1;
      assert.ok(k === rc.r1 - rc.r0 + 1 && Math.abs(o.lon - (cg.bb.lonMin + (rc.c0 + k / 2) * cg.step)) < 1e-5, "章是对齐子图格网的方块");
    }
    assert.deepStrictEqual(w.factions.map(f => f.id), ["fa", "fp"], "未存续派系(fb)剔除");
    const fp = w.factions.find(f => f.id === "fp")!;
    assert.strictEqual(fp.paint!.length, 1, "仅当年生效涂域层(空层保留=不回退据点凸包)");
    assert.deepStrictEqual(fp.paint![0].cells, [], "出战场 bbox 的涂域格随重采样剔除");
    assert.ok(!("since" in fp.paint![0]), "涂域层时段剥离");
    assert.ok(!("paint" in w.factions.find(f => f.id === "fa")!), "无涂域者不留 paint 键");
  });
  it("涂域重采样：源格经逆投影铺进战术细网格、产物写 runs、与渲染解码链连成单一色块", () => {
    const src = srcWorld();
    // [112.0,34.5]=战场中心附近（其所在源格投影后整块落在 20km 战场内）；[10,10]=出界格
    src.factions.push({ id: "fq", 名称: "丁", color: "#440", paint: [{ cells: [[112.0, 34.5], [10, 10]] }] });
    const w = createTacticalWorld(src, ev, 20, {});
    const bb = w.meta.bbox!;
    const L = w.factions.find(f => f.id === "fq")!.paint![0];
    assert.ok(L.runs && L.runs.d.length > 0, "烘焙产物写 runs（写新之约）");
    assert.ok(!("cells" in L), "不再落坐标对");
    const pd = paintStep(w.meta);
    assert.strictEqual(L.runs!.pd, pd, "runs 自记编码格边");
    // 源格块（母图细网格一格）经切平面逆投影落进战场：解码后的格心须全在战场 bbox 内,且成一整块
    const srcPd = paintStep(src.meta);
    const cosc = Math.cos(34.5 * Math.PI / 180);
    const si = Math.round((112.0 - 82) / srcPd - 0.5), sj = Math.round((34.5 - 22) / srcPd - 0.5);   // 源格（DEFAULT_BBOX 原点 82,22）
    const sx0 = 82 + si * srcPd, sy0 = 22 + sj * srcPd;   // 源块在母图空间的下缘
    const tx = (lon: number) => 112 + (lon - 112) * cosc;
    let n = 0;
    eachPaintCenter(L, bb, (x, y) => {
      n++;
      assert.ok(x >= bb.lonMin && x <= bb.lonMax && y >= bb.latMin && y <= bb.latMax, `细格心应在战场 bbox 内：${x},${y}`);
      assert.ok(x >= tx(sx0) - pd && x <= tx(sx0 + srcPd) + pd, `细格心经向应落在投影后的源块内：${x}`);
      assert.ok(y >= sy0 - pd && y <= sy0 + srcPd + pd, `细格心纬向应落在源块内：${y}`);
    });
    const expect = Math.round(srcPd * cosc / pd) * Math.round(srcPd / pd);
    assert.ok(n >= expect * 0.85 && n <= expect * 1.15, `源块应铺满 ≈${expect} 细格（得 ${n}）`);
    // 与 overlay 同一条解码链：重采样后应连成单一边界环（修前=每个粗格只亮一个孤立细格的碎点）
    assert.strictEqual(territoryLoops(L, bb, 0, pd).length, 1, "应为单一连续色块");
  });
  it("resamplePaintRuns：粗→细铺满、细→粗格心采样、同网格等值往返、空入 null、行程按行压紧", () => {
    const srcBB = { lonMin: 0, lonMax: 10, latMin: 0, latMax: 10 };
    // 粗→细：源 1° 格 [2,3)×[3,4) → 目标 0.5° 网格（bbox 2..4×3..5）＝每行一条 [j,i0,len] 行程
    assert.deepStrictEqual(
      resamplePaintRuns([[2.5, 3.5]], srcBB, 1, { lonMin: 2, lonMax: 4, latMin: 3, latMax: 5 }, 0.5),
      { pd: 0.5, d: [0, 0, 2, 1, 0, 2] });
    // 细→粗：目标格心 (2.5,2.5) 不在细格 [2,2.5) 内=不亮；在 [2.5,3) 内=亮（分辨率损失语义）
    assert.strictEqual(resamplePaintRuns([[2.25, 2.25]], srcBB, 0.5, srcBB, 1), null);
    assert.deepStrictEqual(resamplePaintRuns([[2.75, 2.75]], srcBB, 0.5, srcBB, 1), { pd: 1, d: [2, 2, 1] });
    // 同 bbox 同 pd：等值往返（解码回同一格）
    const rt = resamplePaintRuns([[2.5, 3.5]], srcBB, 1, srcBB, 1)!;
    assert.deepStrictEqual([...paintCellSet({ runs: rt }, srcBB, 1)], [...paintCellSet([[2.5, 3.5]], srcBB, 1)]);
    // 空入 null（层保 cells:[] 的旧形状,「有涂域」语义由层的存在担保）；runs 源双认
    assert.strictEqual(resamplePaintRuns([], srcBB, 1, srcBB, 1), null);
    assert.strictEqual(resamplePaintRuns(undefined, srcBB, 1, srcBB, 1), null);
    assert.deepStrictEqual(resamplePaintRuns({ runs: rt }, srcBB, 1, srcBB, 1), rt, "runs 进 runs 出＝定点");
  });
  it("子图跨度＝dia/kmPerDeg 均分（平面化后经纬同跨，⚠ 期望有意翻转：原 tacDiaDeg 球面经跨按 cosφ 拉宽）", () => {
    const w = createTacticalWorld(srcWorld(), ev, 60, {});
    const bb = w.meta.bbox!, k = w.meta.kmPerDeg!;
    assert.ok(Math.abs((bb.lonMax - bb.lonMin) - 60 / k) < 1e-3, "经跨");
    assert.ok(Math.abs((bb.latMax - bb.latMin) - 60 / k) < 1e-3, "纬跨与经跨相等＝平面方图");
  });
});

/* —— 出图图例：内容＝「这一帧真出现的」（2026-08 补测：修过一次相位口径，此前只有 CDP 锁） —— */
describe("出图图例条目 legendItems", () => {
  const W = {
    meta: { mapKind: "tactical" as const },
    factions: [{ id: "f1", 名称: "秦", color: "#000" }, { id: "f2", 名称: "赵", color: "#fff", since: 200 }],
    nodes: [{ id: "n1", type: "city", faction: "f1", lon: 1, lat: 1, certainty: "inferred" },
            { id: "n2", type: "city", faction: "f2", lon: 2, lat: 2, certainty: "legend", since: 200 }],
    edges: [{ from: "n1", to: "n2", type: "road", certainty: "legend" },
            { from: "n1", to: "n2", type: "wall", certainty: "inferred" }],
    units: [{ id: "u1", kind: "linf", shape: "ci", faction: "f1", track: [{ t: 0, lon: 1, lat: 1, st: "battle" }] },
            { id: "u2", kind: "lcav", shape: "tri", track: [{ t: 300, lon: 2, lat: 2 }] },
            { id: "u3", kind: "lcav", track: [{ t: 400, lon: 2, lat: 2, st: "standoff" }] }],
    decor: [], terrainOverrides: []
  } as unknown as Parameters<typeof legendItems>[0];
  const named = { ...W, meta: { ...W.meta, markNames: { ci: "步兵", tri: "骑兵", sq: "辎重" } } } as typeof W;

  it("当刻不在场的不列（派系时段、未入场的部队、当刻无该状态）", () => {
    const at0 = legendItems(named, 0);
    assert.deepStrictEqual(at0.facs.map(f => f.id), ["f1"], "f2 唯一的城还没出现");
    assert.deepStrictEqual(at0.shapes, [{ shape: "ci", name: "步兵" }], "u2 在 t=300 才入场；没有在场的方块，辎重不列");
    assert.deepStrictEqual(at0.stats, ["battle"]);
    assert.strictEqual(at0.units, true);
    const at300 = legendItems(named, 300);
    assert.deepStrictEqual(at300.facs.map(f => f.id), ["f1", "f2"]);
    assert.deepStrictEqual(at300.shapes.map(s => s.shape), ["ci", "tri"], "按方块、圆、三角的次序");
    assert.deepStrictEqual(legendItems(named, 400).stats, ["battle"], "旧档的对峙没有图标，不进图例");
  });

  it("形状只列约定了含义的：设置里没填就不知道该写什么", () => {
    assert.deepStrictEqual(legendItems(W, 300).shapes, []);
    const half = { ...W, meta: { ...W.meta, markNames: { tri: "骑兵" } } } as typeof W;
    assert.deepStrictEqual(legendItems(half, 300).shapes, [{ shape: "tri", name: "骑兵" }]);
  });

  it("关掉的层不列：部队层关＝形状、读法与状态行一并消失（原先关了层仍照列）", () => {
    const off = legendItems(named, 0, { units: false });
    assert.deepStrictEqual([off.shapes, off.stats, off.units], [[], [], false]);
    assert.deepStrictEqual(off.facs.map(f => f.id), ["f1"], "派系还由地点/涂域撑着，不该跟着消失");
  });

  it("派系行：涂域、地点、部队里还看得见它的就列，全关才收", () => {
    assert.deepStrictEqual(legendItems(W, 0, { politics: false, nodes: false }).facs.map(f => f.id), ["f1"]);
    assert.deepStrictEqual(legendItems(W, 0, { politics: false, nodes: false, units: false }).facs, []);
  });

  it("可靠性档按各自的层收：关地点只剩连线那档，关掉线型层则该边不算", () => {
    assert.deepStrictEqual(legendItems(W, 0).certs.sort(), ["inferred", "legend"]);
    assert.deepStrictEqual(legendItems(W, 0, { nodes: false }).certs.sort(), ["inferred", "legend"], "两条边各带一档");
    assert.deepStrictEqual(legendItems(W, 0, { nodes: false, wall: false }).certs, ["legend"], "只剩 road 边的传说档");
    assert.deepStrictEqual(legendItems(W, 0, { nodes: false, wall: false, road: false }).certs, []);
  });

  it("战术专属层在战略图上不算「出现」（同 layerOn 的 tacOnly 门）", () => {
    const strat = { ...W, meta: {} } as typeof W;
    assert.strictEqual(legendItems(strat, 0).units, true, "units 不是 tacOnly，战略图照列");
  });
});

/* —— 渲染材质表与八度门控（render/material.ts；GL/CPU 观感同构的数值真源）—— */
describe("渲染材质表", () => {
  it("水域基底一律全零：任何生态叠上去都画不出地面质感", () => {
    for (const eco of ["", "/forest", "/grassland", "/marsh", "/desert"]) {
      const m = materialFor("water" + eco);
      assert.deepStrictEqual([m.canopy, m.dune, m.ridge, m.marsh, m.rough, m.albVar, m.rock], [0, 0, 0, 0, 0, 0, 0], "water" + eco);
    }
  });
  it("生态签名各归其位：森林=林冠、荒漠=沙丘且不岩化、沼泽=墩洼且不岩化、山地=棱脊最大", () => {
    assert.ok(materialFor("plain/forest").canopy > 0);
    assert.ok(materialFor("plain/desert").dune > 0);
    assert.strictEqual(materialFor("plain/desert").rock, 0);
    assert.ok(materialFor("plain/marsh").marsh > 0);
    assert.strictEqual(materialFor("plain/marsh").rock, 0);
    const ridges = allComposites().map(c => materialFor(c).ridge);
    assert.strictEqual(Math.max(...ridges), materialFor("mountain").ridge, "纯山地的棱脊权重是全表最大");
  });
  it("旧 8 类与未知串走 parseComposite 回退：forest=plain/forest 同值、垃圾串=平原", () => {
    assert.deepStrictEqual(materialFor("forest"), materialFor("plain/forest"));
    assert.deepStrictEqual(materialFor("__proto__"), materialFor("plain"));
  });
  it("沼泽按坡淡出（R9-#6）：宏观坡 2° 以下照画、3° 以上不画；slopeK 按本图米/度换算，0＝不门控", () => {
    const tac: Meta = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 111.19 };
    const k = slopeKOf(tac), smacAt = (deg: number): number => Math.tan(deg * Math.PI / 180) / k;
    close(k, 2000 / 111190, 12);
    assert.strictEqual(marshGate(smacAt(1.9), k), 1);
    assert.strictEqual(marshGate(smacAt(3.1), k), 0);
    const mid = marshGate(smacAt(2.5), k);
    assert.ok(mid > 0.3 && mid < 0.7, `2.5° 处半淡：${mid}`);
    assert.strictEqual(marshGate(1e6, 0), 1, "slopeK 缺省 0＝旧行为");
    assert.ok(slopeKOf({ worldModel: "sphere", planetRadiusKm: 10000 }) < k, "球面每度更长＝同一 smac 坡更缓");
  });
  it("materialTable 与 allComposites 同序同长（GL uniform 数组按 compositeIndex 对齐）", () => {
    assert.strictEqual(materialTable().length, allComposites().length);
  });
  it("晕渲光自西北：朝西北的坡比朝东南的亮（法线按渲染器的 (左−右, 上−下, 1) 取）", () => {
    const lit = (nx: number, ny: number): number => { const l = Math.hypot(nx, ny, 1); return (nx * SHADE_LIGHT[0] + ny * SHADE_LIGHT[1] + SHADE_LIGHT[2]) / l; };
    assert.ok(lit(-1, -1) > lit(1, 1) + 0.5, "西北坡（西低东高、北低南高）应受光");
    assert.ok(Math.abs(lit(-1, 1) - lit(1, -1)) < 1e-12, "东北坡与西南坡同为侧光");
    close(Math.hypot(...SHADE_LIGHT), 1, 12);
  });
  it("晕渲夸张（2026-09-02 拍板：战术 8→4 随缩放；格越粗越大）：exagFor 格边档×缩放档；shadeGain 把旧式每度法线换算成 E 倍真实坡度", () => {
    // 战术 100 m 格：一格 ≥5 px（放大）16 倍，≤0.5 px（整幅）8 倍，之间单调
    close(exagFor(0.1, 0.005), 16, 9);
    close(exagFor(0.1, 0.02), 16, 9);
    close(exagFor(0.1, 0.2), 8, 9);
    close(exagFor(0.1, 5), 8, 9);
    let prev = Infinity;
    for (const k of [0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.2, 0.5]) { const e = exagFor(0.1, k); assert.ok(e <= prev); prev = e; }
    // 战略 6.67 km 格：放大 96 倍、整幅 48 倍；全球级 22 km 格封顶 128
    close(exagFor(20 / 3, 0.5), 96, 9);
    close(exagFor(20 / 3, 20), 48, 9);
    assert.strictEqual(exagFor(22, 1), FX.exagMax);
    assert.ok(exagFor(1, 0.1) > 16 && exagFor(1, 0.1) < 96, "1 km 格落在两锚点之间");
    // 战术图（111.19 km/°、2000 m/单位、100 m 格）：旧式总增益 2·NRM0·(1+macroW) 每(抽象/度) ＝ 64 倍真实坡度
    const M: Meta = { worldModel: "flat", kmPerDeg: 111.19, mapKind: "tactical", bbox: { lonMin: 0, lonMax: 0.5396, latMin: 0, latMax: 0.5396 }, gridN: 600 };
    const oldE = 2 * NRM0 * (1 + FX.macroW) * 111.19 * 1000 / 2000;
    close(oldE, 64.3, 0);
    close(shadeGain(M, 0.00005) * oldE, 16, 9);                                  // 5.6 m/px＝细节档
    close(shadeGain(M, 0.0005) * oldE, exagFor(0.1, 0.0005 * 111.19), 3);       // 55.6 m/px＝过渡档（格边 0.09999 km 非恰 0.1）
    close(shadeGain(M, 0.05) * oldE, 8, 9);                                      // 5.6 km/px＝整幅之外
    // 战略图（出厂 10000 km 星球，自动格 6.67 km）：放大 50 km 比例尺档 ≈ 48 倍
    const S: Meta = { worldModel: "sphere", planetRadiusKm: 10000, bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } };
    const oldS = 2 * NRM0 * (1 + FX.macroW) * kmPerDeg(S) * 1000 / 2000;
    close(shadeGain(S, 0.00275) * oldS, 96, 0);
  });
  it("每张图的晕渲夸张（meta.exag）：替换格边档、缩放档照旧；没设或出了合法域就按格边自动，且与改前逐位相同", () => {
    const M: Meta = { worldModel: "flat", kmPerDeg: 111.19, mapKind: "tactical", bbox: { lonMin: 0, lonMax: 0.5396, latMin: 0, latMax: 0.5396 }, gridN: 600 };
    const oldE = 2 * NRM0 * (1 + FX.macroW) * 111.19 * 1000 / 2000;
    close(shadeGain({ ...M, exag: 2 }, 0.00005) * oldE, 2, 9);   // 放大看＝设的倍数
    close(shadeGain({ ...M, exag: 2 }, 0.05) * oldE, 1, 9);      // 整幅照样减半
    for (const bad of [0.1, 1000, NaN, "4" as unknown as number]) assert.strictEqual(shadeGain({ ...M, exag: bad }, 0.0005), shadeGain(M, 0.0005), "域外按自动：" + bad);
    const kmd = 111.19, cell = gridStepDeg(M) * kmd;
    assert.strictEqual(shadeGain(M, 0.0005), exagFor(cell, 0.0005 * kmd) * 2000 / (2 * NRM0 * (1 + FX.macroW) * kmd * 1000), "没设时逐位是改前的式子");
    assert.ok(validateWorld({ meta: { exag: 1000 }, nodes: [] }).warnings.some(w => w.path === "meta.exag"));
    assert.ok(!validateWorld({ meta: { exag: 4 }, nodes: [] }).warnings.some(w => w.path === "meta.exag"));
  });
  it("八度门控：整幅视角（≈33px/度）恒零＝旧缩放档观感保持；放大单调增到 1", () => {
    assert.strictEqual(octaveGate(33, MICRO_F0), 0, "fit 视角下微八度基频必须为零");
    assert.strictEqual(octaveGate(14, MICRO_F0), 0, "更远视角同理");
    assert.ok(octaveGate(120, MICRO_F0) > 0, "放大后淡入");
    assert.strictEqual(octaveGate(8 * MICRO_F0 + 1, MICRO_F0), 1, "波长 ≥8px 全强");
    let prev = -1;
    for (const p of [30, 60, 90, 120, 150, 200]) { const g = octaveGate(p, MICRO_F0); assert.ok(g >= prev); prev = g; }
  });
  it("域扭曲总幅 <半格：主副频合成的最坏位移不吃掉相邻格（类型斑块不漂出本格邻域）", () => {
    assert.ok((0.5 + 0.5 * NOISE.warp.a2) * FX.warpAmp < 0.5, "0.675×warpAmp 须 <0.5 格");
  });
  it("装饰噪声门（批7 下半）：平坦低地关死、真坡与丘/山类型恒 1、水域与粗格场恒 1＝旧观感", () => {
    const plain = materialFor("plain").rough, hill = materialFor("hill").rough, mtn = materialFor("mountain").rough;
    assert.strictEqual(decoGate(0.3, plain, 1, 1), 0, "平原内部平地（smac p50 0.1~0.4）＝装饰归零");
    assert.strictEqual(decoGate(6, plain, 1, 1), 1, "平原上的真坡（沟壁 smac≥4）＝装饰全强");
    assert.strictEqual(decoGate(0, hill, 1, 1), 1, "丘陵类型 rough 兜底恒 1＝已验收观感不动");
    assert.strictEqual(decoGate(0, mtn, 1, 1), 1, "山地同理");
    assert.strictEqual(decoGate(0.3, plain, 0, 1), 1, "水域(land=0)恒 1＝水面观感逐位");
    assert.strictEqual(decoGate(0.3, plain, 1, 0), 1, "粗格场(fine=0)恒 1＝relief=0 旧图逐位契约");
    const mid = decoGate(2.5, plain, 1, 1);
    assert.ok(mid > 0 && mid < 1, "渐入区间内连续过渡：" + mid);
  });
  it("雪线按米折算：战术图标定 900m 时高于全部可及高程＝秋季战场不再画成雪山；缺省标定只剩最高峰挂雪", () => {
    // 井陉 elevUnitM=900：山地 0.9 + 起伏噪声(0.30×amp×2×±0.5) + 宏观 fbm(±0.24) 也够不着 → 无雪
    assert.ok(snowEOf({ elevUnitM: 900 }) > 0.9 + 0.30 + 0.24, "900m 标定下雪线不可及");
    // 缺省 2000m：只有山地起伏峰顶（>1.0）越线——旧 0.82 起整片发白的病由此根除
    const e = snowEOf(undefined);
    assert.ok(e > 0.95 && e < 1.2, "缺省标定下雪线落在 0.95..1.2（仅最高峰）：" + e);
    assert.strictEqual(snowEOf({ elevUnitM: 2000 }), snowEOf(undefined), "显式 2000 与缺省同值");
  });
  /* 气候档（2026-09-07）：档给雪线基准，球面图再按地球参考曲线在图幅内随纬度变；缺键/档外/平面图各有明确回落。 */
  it("气候档与纬度：参考曲线赤道高极地零、20°～90° 单调不增；snowSpec 缺键＝出厂 2050 m 不随纬度、平面图不随纬度、档外键当没设", () => {
    assert.strictEqual(snowLatM(0), 4800); assert.strictEqual(snowLatM(90), 0); assert.strictEqual(snowLatM(45), 2900);
    assert.strictEqual(snowLatM(52.5), (2900 + 1200) / 2, "段内线性");
    for (let a = 20; a < 90; a += 0.5) assert.ok(snowLatM(a + 0.5) <= snowLatM(a), `${a}°→${a + 0.5}° 雪线不该上升`);
    assert.strictEqual(snowLatM(-10), snowLatM(0), "越界钳首档（调用方传 |纬度|）");
    assert.strictEqual(snowLatM(120), 0, "越界钳末档");
    const g = snowLatGLSL();
    assert.ok(g.startsWith("float snowLatM(float a){"));
    for (const [a, v] of SNOW_LAT_M) assert.ok(g.includes(a.toFixed(1)) && g.includes(v.toFixed(1)), `GLSL 缺节点 ${a}°/${v} m`);
    const bb = { lonMin: 6, lonMax: 10, latMin: 40, latMax: 50 };
    assert.deepStrictEqual(snowSpec(undefined), { base: 2050 / 2000, lat: false, refM: 0, unitM: 2000 }, "缺键＝出厂值，不随纬度");
    assert.deepStrictEqual(snowSpec({ climate: "temperate", bbox: bb }), { base: 2900 / 2000, lat: true, refM: 2900, unitM: 2000 }, "球面图设档＝随纬度，参考值取图幅中心 45°");
    assert.strictEqual(snowSpec({ climate: "temperate", bbox: bb, worldModel: "flat" }).lat, false, "平面图的纬度不是气候纬度");
    assert.strictEqual(snowSpec({ climate: "polar", bbox: bb, elevUnitM: 1000 }).base, 0.3, "档值经 elevUnitM 折算");
    for (const k of ["__proto__", "toString", "热带", ""]) assert.deepStrictEqual(snowSpec({ climate: k as never, bbox: bb }), snowSpec({ bbox: bb }), `档外键 ${k} 当没设`);
    for (const k of CLIMATE_ORDER) { const t = CLIMATE[k].treeM; assert.ok(t == null || (t > 0 && t < CLIMATE[k].snowM), `${k}：林线须低于雪线`); }
    assert.strictEqual(CLIMATE.polar.treeM, null, "极地无林");
    assert.strictEqual(snowEOf({ climate: "boreal", bbox: bb }), 1400 / 2000, "snowEOf 是 snowSpec.base 的门面");
  });
  it("气候配色与林线：未设定与档外键不生效；温带沿用出厂色阶；各档色阶按米定、逐段线性、经 elevUnitM 折算", () => {
    assert.strictEqual(climLook(undefined), undefined, "未设定＝两端走旧路径");
    for (const k of ["__proto__", "toString", "热带", ""]) assert.strictEqual(climLook({ climate: k as never }), undefined, `档外键 ${k} 当没设`);
    const tem = climLook({ climate: "temperate" })!;
    assert.strictEqual(tem.n, 0, "温带沿用 ELEV_RAMP，不另立色阶");
    assert.strictEqual(tem.treeE, 2200 / 2000);
    assert.strictEqual(materialFor("hill/forest").canopy, FOREST_CANOPY, "林线淡出按林冠权重认森林");
    assert.ok(climLook({ climate: "polar" })!.treeE < -1, "极地无林：林线压在一切地面之下");
    assert.strictEqual(climLook({ climate: "boreal", elevUnitM: 1000 })!.treeE, 0.7, "林线经 elevUnitM 折算");
    for (const k of CLIMATE_ORDER) {
      const L = climLook({ climate: k })!;
      if (k === "temperate") continue;
      assert.ok(L.n >= 3 && L.n <= CLIM_STOPS, `${k}：段数 ${L.n}`);
      for (let i = 1; i < L.n; i++) assert.ok(L.ramp[i * 4] >= L.ramp[(i - 1) * 4], `${k}：色阶高程须不降`);
      assert.ok(L.ramp[0] === 0 && Math.abs(L.ramp[4] - 180 / 2000) < 1e-7, `${k}：自海平面起、180 m 接本档低地色`);
      const T = climLook({ climate: k, mapKind: "tactical" })!;
      assert.deepStrictEqual(Array.from(T.ramp), Array.from(L.ramp), `${k}：两种图同一色阶（滩带不在色阶里，按离水远近另画）`);
      const rockM = k === "ice" ? 200 : CLIMATE[k].snowM;   // 冰盖的雪线在海面，岩灰排在低地色之后
      assert.ok(Math.abs(L.ramp[(L.n - 2) * 4] - rockM / 2000) < 1e-6, `${k}：岩灰落在雪线`);
      const px = (i: number): number[] => [1, 2, 3].map(j => L.ramp[i * 4 + j] * 255);
      for (let i = 1; i < L.n; i++) if (L.ramp[i * 4] > L.ramp[(i - 1) * 4]) {
        const lo = L.ramp[(i - 1) * 4], hi = L.ramp[i * 4], mid = climRampColor(L, (lo + hi) / 2);
        mid.forEach((v, j) => assert.ok(Math.abs(v - (px(i - 1)[j] + px(i)[j]) / 2) < 1e-3, `${k}：段 ${i} 中点线性`));
      }
      assert.deepStrictEqual(climRampColor(L, -1), px(0), "低于首档取首档");
      assert.deepStrictEqual(climRampColor(L, 99), px(L.n - 1), "高于末档取末档");
    }
    const bor = climLook({ climate: "boreal", mapKind: "tactical" })!, b0 = bor.ramp[0];
    assert.deepStrictEqual(climRampColor(bor, b0 + 0.01, 0.7), climRampColor(bor, b0), "纬度改正不把滩带上方的低地刷回滩色（宽纬跨球面图的低纬一侧）");
    assert.deepStrictEqual(climRampColor(bor, b0 - 0.01, 0.7), climRampColor(bor, b0 - 0.01), "滩带本身不随纬度移");
    assert.deepStrictEqual(climRampColor(bor, 0.5, -0.125), climRampColor(bor, 0.625), "改正为负＝按更高处取色（高纬一侧气候带下移）");
    const g = climRampGLSL();
    assert.ok(g.startsWith("vec3 climRamp(float e0,float dl){") && g.includes(`i<${CLIM_STOPS - 1}`) && g.includes("max(uClimRamp[0].x, e0-dl)"), "GLSL 同式（含滩带不移）、循环上限＝段数上限");
  });
  it("气候档随图：blankWorld 只在定了才写 meta.climate、战术图自母图继承、校验对档外值只警告不拒", () => {
    const bb = { lonMin: 100, lonMax: 110, latMin: 30, latMax: 40 };
    assert.strictEqual(blankWorld({ 名称: "甲", worldModel: "sphere", terrain: "plain", bbox: bb }, "2026-09-07").meta.climate, undefined);
    assert.strictEqual(blankWorld({ 名称: "甲", worldModel: "sphere", terrain: "plain", bbox: bb, climate: "boreal" }, "2026-09-07").meta.climate, "boreal");
    const r = validateWorld({ meta: { climate: "乱写" }, nodes: [] });
    assert.strictEqual(r.ok, true, "档外值不是致命错");
    assert.ok(r.warnings.some(x => x.path === "meta.climate"), "但要提示写手");
    assert.ok(!validateWorld({ meta: { climate: "tropical" }, nodes: [] }).warnings.some(x => x.path === "meta.climate"));
  });
});

/* —— 印章池：头注早写着「纯逻辑 poolInsert 走 node:test」，而 tests 里一直零引用 —— */
describe("自定义印章池 poolInsert", () => {
  const A = (id: string) => ({ id, src: "data:" + id }) as Parameters<typeof poolInsert>[1];
  it("新章插到最前；同 id 去重（重传一张即置顶而非留两份）", () => {
    assert.deepStrictEqual(poolInsert([A("a"), A("b")], A("c")).map(x => x.id), ["c", "a", "b"]);
    assert.deepStrictEqual(poolInsert([A("a"), A("b")], A("b")).map(x => x.id), ["b", "a"]);
  });
  it("满容量按 cap 截尾（最老的挤掉），不改入参", () => {
    const pool = ["a", "b", "c"].map(A);
    assert.deepStrictEqual(poolInsert(pool, A("d"), 3).map(x => x.id), ["d", "a", "b"]);
    assert.deepStrictEqual(pool.map(x => x.id), ["a", "b", "c"], "入参须原样");
  });
});

describe("标高点 core/spots：真山顶按突出度、水面按连通块", () => {
  const cols = 60, rows = 40, step = 0.001, bb = { lonMin: 100, lonMax: 100.06, latMin: 30, latMax: 30.04 };
  const cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => "plain"));
  const lake = (c0: number, r0: number, w: number, h: number): void => { for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) cells[r][c] = "water"; };
  lake(40, 10, 8, 6); lake(52, 24, 3, 2); lake(4, 30, 3, 2);   // 两湖同值、一湖异值
  lake(0, 0, 10, 4);                                            // 贴图幅边的海
  const grid: Grid = { bb, step, cols, rows, cells };
  const wsurf = new Float32Array(cols * rows);
  const setWs = (c0: number, r0: number, w: number, h: number, v: number): void => { for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) wsurf[r * cols + c] = v; };
  setWs(40, 10, 8, 6, 0.15); setWs(52, 24, 3, 2, 0.15); setWs(4, 30, 3, 2, 0.2);
  const data = new Float32Array(cols * rows).fill(0.16);
  const cone = (cx: number, cy: number, h: number, rad: number): void => {
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const d = Math.hypot(c - cx, r - cy); if (d < rad) data[r * cols + c] = Math.max(data[r * cols + c], 0.16 + h * (1 - d / rad)); }
  };
  cone(12, 20, 0.14, 8); cone(30, 20, 0.09, 8);                         // A 顶 0.30、B 顶 0.25
  for (let c = 12; c <= 30; c++) data[20 * cols + c] = Math.max(data[20 * cols + c], 0.2);   // 两峰间一道 0.2 的梁＝B 的关键鞍部
  for (let r = 33; r < 36; r++) for (let c = 20; c < 24; c++) data[r * cols + c] = 0.18;     // 平台
  for (let r = 26; r < rows; r++) for (let c = 50; c < cols; c++) data[r * cols + c] = Math.max(data[r * cols + c], 0.16 + (c - 50) * 0.01);   // 贴东边的坡
  for (const [c0, r0, w, h] of [[40, 10, 8, 6], [52, 24, 3, 2], [4, 30, 3, 2]]) for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) data[r * cols + c] = 0;   // 湖床
  for (let r = 0; r < 4; r++) for (let c = 0; c < 10; c++) data[r * cols + c] = -0.3;
  const f: SpotField = { bb, step, cols, rows, data, eroded: false };
  const vf = { ...f, wsurf, gstep: step, gcols: cols, grows: rows };
  const at = (i: number): string => `${i % cols},${Math.floor(i / cols)}`;
  it("峰表只收真山顶：最高者突出度无穷、矮峰＝顶高减关键鞍部；平台一座、贴边的坡与湖岸平地不成峰", () => {
    const t = peakTable(vf);
    assert.deepStrictEqual([...t.idx].map(at), ["12,20", "30,20", "20,33"]);
    assert.strictEqual(t.prom[0], Infinity);
    assert.ok(Math.abs(t.prom[1] - 0.05) < 1e-6, `B 突出度应为 0.25−0.2，实得 ${t.prom[1]}`);
    assert.ok(Math.abs(t.prom[2] - 0.02) < 1e-6, `平台突出度应为 0.18−0.16，实得 ${t.prom[2]}`);
    assert.deepStrictEqual(peakTable({ ...vf, data: new Float32Array(cols * rows).fill(0.2) }).idx.length, 0, "全平＝无峰");
  });
  it("选点：突出度门槛、海拔下限、屏幕窗与地面间距各自能把矮峰筛掉；数字＝制图面高程", () => {
    const t = peakTable(vf), key = (s: { lon: number; lat: number }[]): string[] => s.map(p => `${p.lon.toFixed(4)},${p.lat.toFixed(4)}`);
    const P = (minProm: number, minE: number, win: number, sepC: number, sepR: number, lineM = 0): PickOpts => ({ minProm, minE, win, sepC, sepR, lineM, unitM: 2000 });
    const all = pickPeaks(t, f, P(0.01, 0, 5, 0, 0));
    assert.deepStrictEqual(key(all), ["100.0125,30.0205", "100.0305,30.0205", "100.0205,30.0335"]);
    assert.strictEqual(all[0].e, elevSmooth(data, f, all[0].lon, all[0].lat));
    assert.strictEqual(pickPeaks(t, f, P(0.03, 0, 5, 0, 0)).length, 2, "平台 0.02 不到门槛");
    assert.strictEqual(pickPeaks(t, f, P(0.01, 0.2, 5, 0, 0)).length, 2, "平台低于海拔下限");
    assert.deepStrictEqual(key(pickPeaks(t, f, P(0.03, 0, 20, 0, 0))), key(all.slice(0, 1)), "B 距 A 18 格＜半窗 20＝只留更显著的 A");
    assert.deepStrictEqual(key(pickPeaks(t, f, P(0.03, 0, 5, 19, 19))), key(all.slice(0, 1)), "地面间距椭圆罩住 B");
    assert.strictEqual(pickPeaks(t, f, P(0.03, 0, 5, 17, 17)).length, 2, "间距不足 18 格＝两座都标");
    const eA = Math.round(all[0].e * 2000);
    assert.deepStrictEqual(key(pickPeaks(t, f, P(0.03, 0, 20, 0, 0, eA))), key(all.slice(1, 2)), "A 的数字恰在等高线上＝不标，且不再压住 B");
    assert.strictEqual(pickPeaks(t, f, P(0.03, 0, 20, 0, 0, eA + 1)).length, 1, "不在线上照标");
  });
  it("水面：连通块一块一枚、在湖心；海不标；同值且相近只标大的，异值或相远都标", () => {
    const km = { kmx: 100, kmy: 100 };   // 每格 0.1 km：两块同值湖的标点相距 1～2 km
    const w = waterSpots(grid, wsurf, 2000, km, 0);
    assert.deepStrictEqual(w.map(s => Math.round(s.e * 2000)), [300, 300, 400], "按块大小降序；贴图幅边的海（水面 0）不标");
    assert.ok(w[0].lon > 100.042 && w[0].lon < 100.046 && w[0].lat > 30.012 && w[0].lat < 30.014, `应在湖心一带，实得 ${w[0].lon},${w[0].lat}`);
    assert.deepStrictEqual(waterSpots(grid, wsurf, 2000, km, 2).map(s => Math.round(s.e * 2000)), [300, 400], "同值 2 km 内只标大湖，异值照标");
    assert.deepStrictEqual(waterSpots(grid, wsurf, 2000, km, 1).map(s => Math.round(s.e * 2000)), [300, 300, 400], "同值但相距超过合并距离＝都标");
    const up = wsurf.map(v => v * 2), same = waterSpots(grid, up, 2000, km, 0);
    assert.deepStrictEqual(same, waterSpots({ ...grid, cells: grid.cells.map(r => r.slice()) }, up, 2000, km, 0), "水陆没变、水面变了：数字跟着新水面走，与从头找的一样");
    assert.deepStrictEqual(same.map(s => s.e), w.map(s => s.e * 2));
  });
  it("水面按显示值判：取整为 0 的不标，取整相同即同值（连续值的湖面不靠浮点全等）", () => {
    const km = { kmx: 100, kmy: 100 }, ws = new Float32Array(cols * rows);
    const put = (c0: number, r0: number, w: number, h: number, v: number): void => { for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) ws[r * cols + c] = v; };
    put(40, 10, 8, 6, 0.0004); put(52, 24, 3, 2, 0.0006); put(4, 30, 3, 2, 0.0002);   // 0.8 m、1.2 m、0.4 m
    assert.deepStrictEqual(waterSpots(grid, ws, 2000, km, 2).map(s => Math.round(s.e * 2000)), [1], "0.8 与 1.2 都显示 1＝同值只标大块；0.4 显示 0＝不标");
    assert.deepStrictEqual(waterSpots(grid, ws, 2000, km, 0).map(s => Math.round(s.e * 2000)), [1, 1], "不合并时两块各一枚，显示 0 的仍不标");
  });
  it("水面为负只标画的盆地里的湖（盆地掩码位 1）；掩码外照旧不标（旧图沼泽旁的湖类型高程为负）", () => {
    const km = { kmx: 100, kmy: 100 }, ws = Float32Array.from(wsurf, v => v === 0 ? 0 : -v);   // 两个湖都翻到海面下
    assert.deepStrictEqual(waterSpots(grid, ws, 2000, km, 0), [], "没有盆地掩码：负水面不标");
    const basin = new Uint8Array(cols * rows);
    for (let i = 0; i < basin.length; i++) if (ws[i] < 0) basin[i] = 1;
    const g2 = { ...grid, meso: { base: new Float32Array(cols * rows), env: new Float32Array(cols * rows), cls: new Uint8Array(cols * rows), basin, water: null } };
    assert.deepStrictEqual(waterSpots(g2, ws, 2000, km, 0).map(s => Math.round(s.e * 2000)), [-300, -300, -400]);
  });
});

describe("经向折算 lonCos（平面恒 1、球面 cos 纬度、极区地板 cos 85°）", () => {
  const S: Meta = { worldModel: "sphere" }, F: Meta = { worldModel: "flat" };
  it("|纬度| ≤ 85° 是真 cos，过了才封地板；平面世界任何纬度都是 1", () => {
    assert.strictEqual(lonCos(S, 0), 1);
    assert.ok(Math.abs(lonCos(S, 60) - 0.5) < 1e-12);
    assert.strictEqual(lonCos(S, 85), Math.cos(85 * Math.PI / 180), "85° 恰在地板之上一线，仍是真 cos");
    assert.strictEqual(lonCos(S, 89), COS_LAT_FLOOR);
    assert.strictEqual(lonCos(S, -89), COS_LAT_FLOOR, "南极带同判");
    assert.strictEqual(lonCos(F, 89), 1);
    assert.strictEqual(lonCos(undefined, 89), COS_LAT_FLOOR, "缺 meta 按球面");
  });
  it("kmPerDegXY 的经纬比就是图幅中纬的 lonCos——极带图幅的侵蚀 / 视域格距同吃这块地板", () => {
    const mid = { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 }, polar = { lonMin: 0, lonMax: 10, latMin: 86, latMax: 90 };
    for (const [m, bb] of [[S, mid], [S, polar], [F, polar]] as const) {
      const { kmx, kmy } = kmPerDegXY(m, bb);
      assert.ok(Math.abs(kmx / kmy - lonCos(m, (bb.latMin + bb.latMax) / 2)) < 1e-12, JSON.stringify([m, bb]));
    }
    assert.strictEqual(kmPerDegXY(S, polar).kmx / kmPerDegXY(S, polar).kmy, COS_LAT_FLOOR, "88° 中纬封在地板上，不再是 cos 88° 的 0.035");
  });
});

describe("对象 id 工厂 newId（同毫秒靠序号、跨会话靠随机位）", () => {
  it("同一毫秒内连造一整圈序号（1296 个）也不撞；前缀原样、其余只含 base36 字符", () => {
    const ids = Array.from({ length: 1296 }, () => newId("n"));
    assert.strictEqual(new Set(ids).size, ids.length, "同毫秒撞号——序号位失效");
    for (const id of ids) assert.match(id, /^n[0-9a-z]{10,}$/);
    assert.match(newId("ev"), /^ev[0-9a-z]+$/, "多字符前缀原样");
  });
});

describe("异常文本 errText（报错要说得出是哪一回事）", () => {
  it("Chromium 真配额的 QuotaExceededError：message 是空串，仍须报出错误名", () => {
    /* 形状取自 2026-08-07 的 CDP 实测：把配额压到 1KB 后写 3MB，事务 abort 给出的
       t.error 就是这个——name 有、message 为空串。末尾那条 `|| e` 兜底正是为它而在，
       删掉它这里就变成一句空话（底栏原先直读 .message，退成了「存储异常」）。 */
    const quota = new DOMException("", "QuotaExceededError");
    assert.strictEqual(quota.message, "", "前提：真配额的 message 就是空串");
    assert.strictEqual(errText(quota), "QuotaExceededError");
  });
  it("有 message 的照常取 message；null/undefined 才回落「未知错误」", () => {
    assert.strictEqual(errText(new Error("配额超限")), "配额超限");
    assert.strictEqual(errText({ message: "与另一处的改动冲突——保存已暂停" }), "与另一处的改动冲突——保存已暂停");
    assert.strictEqual(errText(null), "未知错误");
    assert.strictEqual(errText(undefined), "未知错误");
  });
});

/* —— 2026-08 审查修复批：覆盖保证 / 涂域取整同式 / 校验加固 / 折线穿越烘焙 —— */
describe("网格覆盖保证（gridStepDeg 行向项）", () => {
  it("瘦高图幅不再被 2048 行封顶静默截断：行×步长盖满纬跨", () => {
    // 0.01°×10°：行闸 byRows=2 被 60 列下限顶穿，旧步长 ⇒ 5 万行→截断成 4% 覆盖（审查实测）
    const m = { bbox: { lonMin: 0, lonMax: 0.01, latMin: 0, latMax: 10 } };
    const g = buildGridCells(m, [], 3100);
    assert.ok(g.rows <= 2048, `行数在轴护栏内（得 ${g.rows}）`);
    assert.ok(g.rows * g.step >= 10 - 1e-6, `覆盖整个纬跨（${(g.rows * g.step).toFixed(3)}°/10°）`);
    assert.ok(g.cols * g.step >= 0.01 - 1e-9, "经跨同样盖满");
  });
  it("常规图幅步长逐位不变（行向项不咬）", () => {
    const m = { bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } };
    assert.strictEqual(gridStepDeg(m), Math.max(0.0002, 48 / autoGridN(m)), "缺省档＝旧式");
    const tac = { mapKind: "tactical" as const, worldModel: "flat" as const, kmPerDeg: 111.19,
      bbox: { lonMin: 0, lonMax: 1.2592, latMin: 34, latMax: 35.2592 }, gridN: 1400 };
    assert.strictEqual(gridStepDeg(tac), 1.2592 / 1400, "140km 战术盖章档＝旧式（1.26/2048 更小不咬）");
  });
});

describe("涂域行列与地形网格同式（ceil−1e-9）", () => {
  it("跨度÷步长带分数时 paintDims 与 buildGridCells 行列一致（旧 round 少一行＝贴边涂不上）", () => {
    const m = { bbox: { lonMin: 0, lonMax: 48, latMin: 0, latMax: 25 }, gridN: 801 };   // 25/step=417.19
    const g = buildGridCells(m, [], 3100);
    const d = paintDims(m.bbox, paintStep(m));
    assert.strictEqual(d.cols, g.cols, "列一致");
    assert.strictEqual(d.rows, g.rows, `行一致（得 ${d.rows}/${g.rows}）`);
    assert.strictEqual(g.rows, 418, "ceil 把 417.19 收成 418（round 曾给 417）");
  });
  it("黄金域（DEFAULT_BBOX÷0.5 整除）两式同值＝逐位不变", () => {
    const d = paintDims(undefined, 0.5);
    assert.strictEqual(d.cols, 96);
    assert.strictEqual(d.rows, 64);
  });
});

describe("存档校验加固（2026-08 审查批）", () => {
  it("factions[].paint 成员为 null/原始值：不抛、报警告（旧实现 null.runs 直接 TypeError）", () => {
    const r = validateWorld({ meta: {}, nodes: [], factions: [{ id: "f", paint: [null, 5, { cells: [] }] }] });
    assert.strictEqual(r.ok, true);
    assert.ok(r.warnings.filter(i => i.msg.includes("涂域层成员不是对象")).length === 2, "两个坏成员各报一条");
  });
  it("嵌套数组量级闸：超长 track/pts/作战线 pts 报 fatal（逐帧遍历的 DoS 面）", () => {
    const big = new Array(100001).fill(0);
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], units: [{ track: big }] }).ok, false, "航点");
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], edges: [{ type: "river", pts: big }] }).ok, false, "折线");
    assert.strictEqual(validateWorld({ meta: {}, nodes: [{ id: "e", type: "event", lon: 1, lat: 2, ops: [{ kind: "adv", pts: big }] }] }).ok, false, "作战线");
    const okTrack = new Array(200).fill({ t: 1, lon: 1, lat: 2 });
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], units: [{ track: okTrack }] }).ok, true, "常规量级放行");
  });
  it("涂改上限随编辑器能力抬高：31 万条不再被拒（能保存出的档必须能再导入）", () => {
    const ov = { lon: 1, lat: 2, t: "plain", step: 0.001 };
    const r = validateWorld({ meta: {}, nodes: [], terrainOverrides: new Array(310000).fill(ov) });
    assert.strictEqual(r.ok, true);
  });
  it("bbox 坐标量级闸：跨度合法但坐标天文（>1e6°）拒开（浮点格心精度劣化＝渲染乱码）", () => {
    assert.strictEqual(validateWorld({ meta: { bbox: { lonMin: 5e6, lonMax: 5e6 + 10, latMin: 0, latMax: 1 } }, nodes: [] }).ok, false);
    assert.strictEqual(validateWorld({ meta: { bbox: { lonMin: -180, lonMax: 180, latMin: -85, latMax: 85 } }, nodes: [] }).ok, true, "合法球面幅照旧放行");
  });
  it("印章资产外链（非 data:/blob:）报警告——渲染端同判不请求不绘制", () => {
    const r = validateWorld({ meta: {}, nodes: [], assets: [{ id: "a", src: "https://evil.example/x.png" }],
      decor: [{ id: "d", kind: "img:a", lon: 1, lat: 2 }] });
    assert.strictEqual(r.ok, true);
    assert.ok(r.warnings.some(i => i.msg.includes("内嵌数据")), "外链要说话");
  });
});

describe("线段∩矩形（segIntersectsRect）与折线穿越烘焙", () => {
  it("两端都在框外的横贯段＝相交；旁过/NaN＝不相交；端点在框内＝相交", () => {
    assert.strictEqual(segIntersectsRect(-5, 0.5, 5, 0.5, 0, 0, 1, 1), true, "横贯");
    assert.strictEqual(segIntersectsRect(-5, 2, 5, 2, 0, 0, 1, 1), false, "旁过");
    assert.strictEqual(segIntersectsRect(0.5, 0.5, 9, 9, 0, 0, 1, 1), true, "一端在内");
    assert.strictEqual(segIntersectsRect(0.5, 0.5, 0.5, 0.5, 0, 0, 1, 1), true, "退化点在内");
    assert.strictEqual(segIntersectsRect(2, 2, 2, 2, 0, 0, 1, 1), false, "退化点在外");
    assert.strictEqual(segIntersectsRect(NaN, 0.5, 5, 0.5, 0, 0, 1, 1), false, "NaN 不得空放行");
    assert.strictEqual(segIntersectsRect(-5, -5, 5, 5, 0, 0, 1, 1), true, "对角穿越");
  });
  it("烘焙：两端都在战场外的横贯河带入（RDP 直河曾整条消失）；远处河仍剔除", () => {
    const src: World = {
      meta: { 名称: "母", worldModel: "sphere", planetRadiusKm: 10000, terrain: "plain", calendar: { months: 12, dpm: 30 } },
      factions: [], decor: [], terrainOverrides: [], units: [],
      nodes: [],
      edges: [
        { type: "river", pts: [[105, 34.5], [119, 34.5]] },   // 横贯：顶点全在 60km 框外
        { type: "river", pts: [[105, 40], [119, 40]] }        // 远处：不带入
      ]
    } as unknown as World;
    const ev = { id: "e", 名称: "役", type: "event", lon: 112, lat: 34.5, year: 3107 } as WorldNode;
    const w = createTacticalWorld(src, ev, 60, {});
    assert.strictEqual(w.edges.length, 1, "横贯河带入、远河剔除");
    assert.strictEqual(w.edges[0].type, "river");
    const cosc = Math.cos(34.5 * Math.PI / 180);
    assert.strictEqual(w.edges[0].pts![0][0], +(112 + (105 - 112) * cosc).toFixed(4), "折线顶点仍走切平面投影");
  });
});

describe("笔画连续 core/brush（2026-08-19 用户实报「涂域/地形笔刷拖快或笔刷大就断成一个个点」）", () => {
  const CELL = 0.001;   // 格边（度）；断言一律折成「格」来读
  it("落点间距：单格笔不粗于 0.9 格、大笔取 0.75×半径——相邻两盘必相接", () => {
    assert.ok(brushDabStepDeg(CELL, 0) / CELL <= 0.9 + 1e-12, "R=0 时按半径取步长会得 0，必须由 0.9 格兜住");
    for (const R of [1, 2, 5, 40, 256]) {
      const cells = brushDabStepDeg(CELL, R) / CELL;
      assert.ok(cells <= R, `R=${R}：相邻盘心位移 ${cells} 格须 ≤ R，否则两盘脱开＝断线`);
      assert.ok(cells >= 0.9, `R=${R}：步长不得细于 0.9 格（白落一堆同格的笔）`);
    }
  });

  it("插值：相邻落点间距 ≤ step、末点恒是原始末点、原地不动也落一笔", () => {
    const step = 4;
    const raw: [number, number][] = [[10, 10], [23, 44], [23, 44], [80, 12]];
    const out = interpolatePath(raw, 0, 0, step, 10000);
    let px = 0, py = 0;
    for (const [x, y] of out) {
      assert.ok(Math.hypot(x - px, y - py) <= step + 1e-9, "两落点之间不许留缝");
      px = x; py = y;
    }
    assert.deepStrictEqual(out[out.length - 1], [80, 12], "末点恒是这一串的终点");
    assert.deepStrictEqual(interpolatePath([[7, 9]], 7, 9, step, 10000), [[7, 9]], "零位移＝落笔那一下，仍须落一笔");
    assert.deepStrictEqual(interpolatePath([], 7, 9, step, 10000), [], "没有原始点就没有落笔");
  });

  it("上限封顶：极端位移丢尾巴而不是把主线程钉死", () => {
    const out = interpolatePath([[100000, 0]], 0, 0, 1, 400);
    assert.strictEqual(out.length, 400);
  });
});

describe("世界尺寸硬上限 core/world（2026-08-19 用户点单「新建图是不是没有硬上限」）", () => {
  it("球面＝物理域：纬钳 ±90、经跨钳 360", () => {
    const b = clampWorldBBox("sphere", { lonMin: -5000, lonMax: 5000, latMin: -300, latMax: 300 });
    assert.strictEqual(b.latMin, -90); assert.strictEqual(b.latMax, 90);
    assert.ok(b.lonMax - b.lonMin <= 360 + 1e-9, "整颗星球就是 360°，再多是重复自己");
  });
  it("平面＝自由标尺，但收在 validate 的致命线上——建得出来的一定导得回去", () => {
    const b = clampWorldBBox("flat", { lonMin: 0, lonMax: 99999, latMin: 0, latMax: 99999 });
    assert.ok(b.lonMax - b.lonMin <= 3600, "同 validate 的经跨红线");
    assert.ok(b.latMax - b.latMin <= 1700, "同 validate 的纬跨红线");
    /* 这条断言是本节存在的理由：钳之前，面板能建出一张过不了自己导入闸的图 */
    const w = blankWorld({ bbox: { lonMin: 0, lonMax: 99999, latMin: 0, latMax: 99999 }, worldModel: "flat" }, "2026-08-19");
    assert.ok(w.meta.bbox!.lonMax - w.meta.bbox!.lonMin <= 3600, "blankWorld 是真闸门（面板那道只为读数如实）");
  });
  it("球面的图幅收在 ±180° 之内：跨 180° 经线的只留起点那一侧，整个在外头的也还是一块能用的图幅", () => {
    const of = (lonMin: number, lonMax: number) => { const b = clampWorldBBox("sphere", { lonMin, lonMax, latMin: 0, latMax: 10 }); return [b.lonMin, b.lonMax]; };
    assert.deepStrictEqual(of(150, 210), [150, 180]);
    assert.deepStrictEqual(of(-200, -150), [-180, -150]);
    for (const [a, b] of [of(190, 230), of(-230, -190)]) assert.ok(a >= -180 && b <= 180 && b - a >= 1, `${a} ~ ${b}`);
    const flat = { lonMin: 150, lonMax: 210, latMin: 0, latMax: 10 };
    assert.deepStrictEqual(clampWorldBBox("flat", flat), flat, "平面的度只是标尺");
  });
  it("退化/倒置图幅留一条最小跨度（零跨度的图幅网格与投影都不吃）", () => {
    const b = clampWorldBBox("sphere", { lonMin: 10, lonMax: 10, latMin: 20, latMax: 5 });
    assert.ok(b.lonMax > b.lonMin && b.latMax > b.latMin);
  });
  it("半径与每度里程钳到域内（值也是用户数据，同 MAX_R 之规）", () => {
    const big = blankWorld({ bbox: { lonMin: 0, lonMax: 10, latMin: 0, latMax: 10 }, planetRadiusKm: 9e12, kmPerDeg: 9e12 }, "2026-08-19");
    assert.strictEqual(big.meta.planetRadiusKm, WORLD_RADIUS_KM[1]);
    assert.strictEqual(big.meta.kmPerDeg, WORLD_KM_PER_DEG[1]);
    const tiny = blankWorld({ bbox: { lonMin: 0, lonMax: 10, latMin: 0, latMax: 10 }, planetRadiusKm: 1 }, "2026-08-19");
    assert.strictEqual(tiny.meta.planetRadiusKm, WORLD_RADIUS_KM[0]);
  });
  it("域内的图一字不动（钳只咬荒谬值——出厂默认与三张示例图的图幅都在域内）", () => {
    const bb = { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 };
    assert.deepStrictEqual(clampWorldBBox("sphere", bb), bb);
    assert.deepStrictEqual(clampWorldBBox("flat", { lonMin: -0.63, lonMax: 0.63, latMin: 37.4, latMax: 38.6 }),
      { lonMin: -0.63, lonMax: 0.63, latMin: 37.4, latMax: 38.6 });
  });
});

describe("架空历法扩充 core/calendar（月名/不等长月/一日的时与分）", () => {
  /* 总纲：四项全可选，**缺键＝旧行为逐位**（黄金基准锁着等长路径）；新特性只在真配了的历法上生效。 */
  const UNEVEN = calOf({ monthLens: [31, 28, 31, 30], era: "启" });   // 年长 120 日

  it("不等长月：年长＝各月之和，日戳与年月日往返一致", () => {
    assert.strictEqual(UNEVEN.months, 4);
    assert.strictEqual(UNEVEN.dpy, 120);
    assert.deepStrictEqual(UNEVEN.lens, [31, 28, 31, 30]);
    for (const [y, m, d] of [[0, 1, 1], [0, 1, 31], [0, 2, 1], [0, 2, 28], [0, 4, 30], [7, 3, 15], [-3, 2, 4]]) {
      const T = tacT(UNEVEN, y, m, d);
      assert.deepStrictEqual(fromT(UNEVEN, T), { y, m, d }, `${y}-${m}-${d} 往返`);
    }
    assert.strictEqual(tacT(UNEVEN, 0, 2, 1), 31, "二月初一＝正月 31 日之后");
    assert.strictEqual(tacT(UNEVEN, 1, 1, 1), 120, "次年正月初一＝一整年");
  });

  it("不等长月：越界月按整年进位（与等长式同规）", () => {
    assert.strictEqual(tacT(UNEVEN, 0, 5, 1), tacT(UNEVEN, 1, 1, 1), "第 5 月＝次年正月");
    assert.strictEqual(tacT(UNEVEN, 0, 9, 1), tacT(UNEVEN, 2, 1, 1));
  });

  it("全等长的 monthLens 收敛回等长路径——同一份历法只该有一条数学", () => {
    const c = calOf({ monthLens: [30, 30, 30] });
    assert.ok(!c.lens && !c.off, "不落 lens＝走 months×dpm 旧式（越界语义也跟着旧式，golden 的 m=0/m=13 靠它）");
    assert.strictEqual(c.months, 3); assert.strictEqual(c.dpm, 30); assert.strictEqual(c.dpy, 90);
    for (const [y, m, d] of [[3, 1, 1], [3, 2, 15], [3, 3, 30]]) {
      assert.strictEqual(tacT(c, y, m, d), tacT(calOf({ months: 3, dpm: 30 }), y, m, d));
    }
  });

  it("月名：显示走 monthLabel 单一真源，配了名就不再补「月」字", () => {
    const c = calOf({ months: 3, dpm: 10, monthNames: ["霜月", "", "苍月"] });
    assert.strictEqual(monthLabel(c, 1), "霜月");
    assert.strictEqual(monthLabel(c, 2), "2月", "缺项回退「2月」式");
    assert.strictEqual(monthLabel(c, 3), "苍月");
    assert.ok(fmtT(c, tacT(c, 5, 1, 3)).includes("霜月3日"), "fmtT 用月名且不出「霜月月」");
    assert.strictEqual(monthLabel(calOf(), 3), "3月", "没配月名＝与地球历同式");
  });

  it("一日的时与分：缺省 24×60 与地球历同式，进制可配", () => {
    const C0 = calOf();
    assert.strictEqual(fmtDayTime(C0, 0), "00:00");
    assert.strictEqual(fmtDayTime(C0, 0.5), "12:00");
    assert.strictEqual(fmtDayTime(C0, 0.5 + 30 / 1440), "12:30");
    const c = calOf({ months: 12, dpm: 30, hoursPerDay: 10, minutesPerHour: 100 });
    assert.strictEqual(c.hpd, 10); assert.strictEqual(c.mph, 100);
    assert.strictEqual(fmtDayTime(c, 0), "0:00", "位宽随进制走（10 时制＝一位）");
    assert.strictEqual(fmtDayTime(c, 0.5), "5:00");
    const T = parseYMD(c, "3107-3-7 3:45")!;
    assert.strictEqual(fmtYMD(c, T), "3107-3-7 3:45", "解析↔显示往返");
    assert.strictEqual(parseYMD(c, "3107-3-7 10:00"), null, "越出本历法的时数＝解析不出（不静默进位到次日）");
    assert.strictEqual(parseYMD(c, "3107-3-7 3:100"), null, "分同理");
    assert.strictEqual(parseYMD(C0, "3107-3-7 24:00"), null, "缺省 24×60 与旧判据 h>23||mi>59 逐位等价");
  });

  it("防御：不合法的扩充字段一律当没给（历法是存档与模板里的自由数据）", () => {
    const c = calOf({ monthLens: ["x", -3, 0] as never, monthNames: ["", "  "], hoursPerDay: 0, minutesPerHour: "x" as never });
    assert.ok(!c.lens && !c.names);
    assert.strictEqual(c.hpd, 24); assert.strictEqual(c.mph, 60, "非正/非数的一日分法＝回落 24×60");
    assert.strictEqual(c.months, 12); assert.strictEqual(c.dpy, 360);
  });
});

/* 缩放两头：放大到底＝比例尺档位（战术 500 m、战略 50 km），配「任何图至少 10× 可放大」的小图护栏，
   最内层是按图种的物理地板 pxFloorM（战术 1 m/px，战略 5 m/px）。
   ⚠ 夹具自己算 fit（与 host.dppRange 同式），免得拿实现自证。 */
describe("缩放极限 minDppFor（比例尺档位 + 小图护栏 + 物理地板）", () => {
  const W = 1440, H = 900;
  const fitOf = (m: Meta): number => {
    const bb = m.bbox!;
    const cosLat = m.worldModel === "flat" ? 1 : Math.max(0.05, Math.cos((bb.latMin + bb.latMax) / 2 * Math.PI / 180));
    return Math.max((bb.lonMax - bb.lonMin) * cosLat / W, (bb.latMax - bb.latMin) / H) * 1.1;
  };
  const kmPx = (m: Meta, dpp: number): number => dpp * kmPerDeg(m);   // ＝比例尺读数的口径
  const TAC: Meta = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 111.19,
    bbox: { lonMin: 0, lonMax: 1.2591, latMin: 38, latMax: 39.2591 } };          // 140km 战场
  const STRAT: Meta = { worldModel: "sphere", planetRadiusKm: 10000,
    bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 } };                 // 48°×32°
  const SMALL: Meta = { worldModel: "sphere", planetRadiusKm: 6371,
    bbox: { lonMin: 100, lonMax: 103, latMin: 30, latMax: 33 } };                // 3°×3°≈330km

  const TAC20: Meta = { mapKind: "tactical", worldModel: "flat", kmPerDeg: 111.19,
    bbox: { lonMin: 116, lonMax: 116 + 20 / 111.19, latMin: 29, latMax: 29 + 20 / 111.19 } };   // 20km 战场（最小一档）

  it("战术大图：停在「500 m」档＝5 m/px，与旧的物理地板同值", () => {
    const v = minDppFor(TAC, fitOf(TAC));
    assert.ok(fitOf(TAC) / 10 > v, "前提：140km 的图护栏比档位粗，轮不到它");
    assert.ok(Math.abs(kmPx(TAC, v) - 0.005) < 1e-12, "5 m/px ⇒ 比例尺目标 0.55km ⇒ 恰停在「500 m」档");
    assert.ok(Math.abs(v / minDegPerPx(TAC) - 1) < 1e-15);
  });
  it("战术小图：护栏放到整图一屏的 1/10，不再被 5 m/px 挡住", () => {
    const fit = fitOf(TAC20), v = minDppFor(TAC20, fit);
    assert.ok(Math.abs(v - fit / 10) < 1e-15);
    assert.ok(kmPx(TAC20, v) < 0.003, `20km 的图应放到 3 m/px 以内，实得 ${kmPx(TAC20, v) * 1000} m/px`);
  });
  it("战术图的物理地板 1 m/px：可见区再大，护栏也放不过它", () => {
    const fit = 0.003 / kmPerDeg(TAC20);                                          // 整屏 3 m/px ⇒ 护栏要到 0.3 m/px
    assert.ok(Math.abs(kmPx(TAC20, minDppFor(TAC20, fit)) - 0.001) < 1e-12);
  });
  it("无图幅（记号大小的锚）：战术图仍是 5 m/px，不随护栏变", () => {
    for (const m of [TAC, TAC20]) assert.ok(Math.abs(kmPx(m, minDppFor(m, NaN)) - 0.005) < 1e-12);
  });
  it("战略大图：恰停在 50km 档（≈455 m/px）", () => {
    const v = minDppFor(STRAT, fitOf(STRAT));
    assert.ok(Math.abs(kmPx(STRAT, v) - 50 / 110) < 1e-9);
    assert.ok(v < fitOf(STRAT), "放大到底必须严格细于缩小到底");
  });
  it("中小战略图走护栏：档位比全图整屏还粗时不许把相机钉死", () => {
    const fit = fitOf(SMALL), byScale = 50 / (110 * kmPerDeg(SMALL));
    assert.ok(byScale > fit, "前提：3° 的图按 50km 档，放大极限会落在缩小极限之外");
    const v = minDppFor(SMALL, fit);
    assert.ok(Math.abs(v - fit / 10) < 1e-12, "护栏＝至少 10 倍可放大");
    assert.ok(v < fit);
  });
  it("无图幅（fit 非正）＝只按档位与地板定，不产 NaN", () => {
    for (const f of [0, -1, NaN, Infinity]) {
      const v = minDppFor(STRAT, f);
      assert.ok(isFinite(v) && v > 0, `fit=${f} 应有有限正值`);
      assert.ok(Math.abs(kmPx(STRAT, v) - 50 / 110) < 1e-9);
    }
  });

  /* 战略图另按数据封顶：块层最细一档的格（类型格 ÷ TILE_MAX_X）占到 ZOOM_CELL_PX 个 CSS 像素为止。
     期望值由夹具按图幅与列数自己算；上面「战略大图」那条同时锁着出厂格边（6.67 km）的图不受它影响。 */
  const GLOBE: Meta = { worldModel: "sphere", planetRadiusKm: 10000, gridN: 1732,
    bbox: { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 } };              // 整球图：一格 36 km
  const dataCap = (cellDeg: number): number => cellDeg / TILE_MAX_X / ZOOM_CELL_PX;
  it("格边被闸放粗的大图按数据封顶", () => {
    const fit = fitOf(GLOBE), v = minDppFor(GLOBE, fit), cap = dataCap(360 / 1732);
    assert.ok(kmPx(GLOBE, cap) > 50 / 110, "前提：这张图的数据上限比 50km 档粗");
    assert.ok(Math.abs(v - cap) < 1e-12);
    assert.ok(v < fit / 10, "仍有十倍以上可放大");
  });
  it("数据上限让不过小图护栏：格再粗也保十倍可放大", () => {
    const COARSE: Meta = { worldModel: "sphere", planetRadiusKm: 6371, gridN: 4,
      bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } };              // 4° 的图 1°/格
    const fit = fitOf(COARSE);
    assert.ok(dataCap(1) > fit, "前提：只按数据封顶，放大极限会落在缩小极限之外");
    assert.ok(Math.abs(minDppFor(COARSE, fit) - fit / 10) < 1e-12);
  });
  it("数据上限不粗过地点显隐最严一档：大星球的整球图放大到底，每一级地点都出得来", () => {
    const BIG: Meta = { ...GLOBE, planetRadiusKm: 40000 };                       // 一格 145 km
    const strict = Math.min(...RANK_KM_PX), v = minDppFor(BIG, fitOf(BIG));
    assert.ok(kmPx(BIG, dataCap(360 / 1732)) > strict, "前提：只按数据封顶，最小一级地点永远不显示");
    assert.ok(Math.abs(kmPx(BIG, v) - strict) < 1e-9);
  });
});


/* 端点契约（2026-08-31 审查）：A* 的返回是**格心口径**——它的头注就这么写。坏的是消费端
   把格心里程当端到端里程用，故断言分两层：astar 保持格心语义（黄金基准锁着），
   computeRoute/unitLegs 必须把退化情形翻译成用户读得懂的里程。 */
describe("寻路端点契约（起格通行门与同格退化）", () => {
  const META: Meta = { worldModel: "flat", kmPerDeg: 100 };
  const mkGrid = (cells: string[][]): Grid => ({
    bb: { lonMin: 0, latMin: 0, lonMax: cells[0].length, latMax: cells.length },
    step: 1, cols: cells[0].length, rows: cells.length, cells
  });
  const fill = (t: string) => Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => t));
  const LAND = mkGrid(fill("plain"));
  const world = { meta: META, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [] } as unknown as World;
  const cr = (g: Grid, a: [number, number], b: [number, number], arm: "land" | "water" | "air") =>
    computeRoute(META, g, undefined, world, 0, { lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] }, arm);

  it("起讫同格：astar 仍是单点格心 dist=0（格心口径不变）", () => {
    const r = astar(META, LAND, undefined, [1.1, 1.1], [1.9, 1.9], "land")!;
    assert.deepStrictEqual(r.path, [[1.5, 1.5]]);
    assert.strictEqual(r.dist, 0);
  });
  it("起讫同格：computeRoute 报端点直线而非 0（0 km/0 日/迂回 ×0 是谎报）", () => {
    const c = cr(LAND, [1.1, 1.1], [1.9, 1.9], "land");
    assert.ok(c.dist != null && c.dist > 100, `同格里程应≈113km，实得 ${c.dist}`);
    assert.strictEqual(c.dist, c.straight);
  });
  it("起讫同格：unitLegs 不把同格行军记成零里程，route 仍记可达", () => {
    const u = { id: "u", kind: "infantry", speed: 30, track: [{ t: 0, lon: 1.1, lat: 1.1 }, { t: 5, lon: 1.9, lat: 1.9 }] };
    const [leg] = unitLegs(META, LAND, undefined, u as never);
    assert.ok(leg.km > 100, `同格腿里程应≈113km，实得 ${leg.km}`);
    assert.strictEqual(leg.route, true);
  });
  it("完全同一点：里程 0 且不产 NaN（迂回率的 0/0 由读数层守）", () => {
    const c = cr(LAND, [1.5, 1.5], [1.5, 1.5], "land");
    assert.strictEqual(c.dist, 0);
    assert.strictEqual(c.straight, 0);
  });

  const water = fill("plain"); water[5][5] = "water"; water[5][6] = "water";
  const SEA = mkGrid(water);
  it("起格不可通行＝不可达：水军不得自陆格起步（旧码沿 ∞ 松弛给出非法航路）", () => {
    assert.strictEqual(astar(META, SEA, undefined, [4.5, 4.5], [6.5, 5.5], "water"), null);
    assert.strictEqual(cr(SEA, [4.5, 4.5], [6.5, 5.5], "water").fail, true);
  });
  it("终格不可通行＝不可达（邻格代价门本就守着，防回归）", () => {
    assert.strictEqual(astar(META, SEA, undefined, [5.5, 5.5], [4.5, 4.5], "water"), null);
  });
  it("起讫同格且该格不可通行：返回不可达，不是 dist=0", () => {
    assert.strictEqual(astar(META, SEA, undefined, [7.2, 7.2], [7.8, 7.8], "water"), null);
    assert.strictEqual(cr(SEA, [7.2, 7.2], [7.8, 7.8], "water").fail, true);
  });
  it("合法水路不受起格门影响（防守卫把正常航路一起挡了）", () => {
    const r = astar(META, SEA, undefined, [5.5, 5.5], [6.5, 5.5], "water");
    assert.ok(r && r.path.length === 2, "相邻两水格应连通");
  });

  /* 端到端里程（2026-08-31）：格心折线漏掉两端连接段，端点靠近格边时行程会短过直线
     ——迂回率 <1 几何上不可能，而这个里程直接喂耗时档与超速判定。 */
  it("行程恒不短于直线（旧口径在细格上会算出迂回 ×0.69）", () => {
    // 相邻两格、两端各贴一侧格边：格心距 100km，而端点直线接近 200km
    const c = cr(LAND, [1.01, 5.5], [2.99, 5.5], "land");
    assert.ok(c.dist != null && c.dist >= c.straight - 1e-9, `行程 ${c.dist} 短过直线 ${c.straight}`);
  });
  it("路径以精确起点开头、精确终点结束（画布上起终记号与路线不留断口）", () => {
    const c = cr(LAND, [1.01, 5.5], [4.99, 5.5], "land");
    assert.deepStrictEqual(c.path![0], [1.01, 5.5]);
    assert.deepStrictEqual(c.path![c.path!.length - 1], [4.99, 5.5]);
    assert.ok(c.path!.length > 2, "中间仍走格心");
  });
  it("端点恰在格心上时不留零长段", () => {
    const c = cr(LAND, [1.5, 5.5], [4.5, 5.5], "land");
    const dup = c.path!.some((q, i) => i > 0 && q[0] === c.path![i - 1][0] && q[1] === c.path![i - 1][1]);
    assert.strictEqual(dup, false, "折线里不该有重合点");
  });
  it("沿途地形分段恰好铺满全程（连接段也计入）", () => {
    const c = cr(LAND, [1.01, 5.5], [4.99, 5.5], "land");
    const sum = Object.values(c.report!.terr).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - c.dist!) < 1e-9, `分段合计 ${sum} ≠ 全程 ${c.dist}`);
  });
});

/* 时间轴范围（2026-08-31 审查）：原先只看 事件年 / 派系·地点·连线的 since 四样，于是「归属沿革」
   「涂绘疆域」「只写讫点」「战略图部队」四类图的真史料在时间轴上根本走不到（钳在默认 2980–3107）。 */
describe("战略时间轴范围涵盖全部时段来源（strategicExtent）", () => {
  const W = (o: Partial<World>): World =>
    ({ meta: {}, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], ...o }) as World;
  const rangeOf = (o: Partial<World>) => { const r = yearRangeOf(W(o), NaN); return [r.min, r.max]; };

  it("只有归属沿革 owners 的图：范围罩住 100–200，不再落回默认", () => {
    const w = W({ nodes: [{ id: "n", type: "city", lon: 1, lat: 1, owners: [{ faction: "f", since: 100, until: 200 }] }] as WorldNode[] });
    const r = yearRangeOf(w, 150);
    assert.ok(r.min <= 100 && r.max >= 200, `实得 ${r.min}–${r.max}`);
    assert.strictEqual(r.year, 150, "当前年在范围内就不该被弹走");
  });
  it("只有涂绘疆域 paint 时段的图", () => {
    assert.deepStrictEqual(rangeOf({ factions: [{ id: "f", paint: [{ since: 500, until: 600, cells: [] }] }] as never }), [480, 607]);
  });
  it("战略图部队航点撑开范围（原先只有战术分支收航点）", () => {
    assert.deepStrictEqual(rangeOf({ units: [{ id: "u", track: [{ t: 700, lon: 1, lat: 1 }, { t: 800, lon: 2, lat: 2 }] }] as never }), [680, 807]);
  });
  it("只写讫点的地点：范围留出看得见它的余量", () => {
    const w = W({ nodes: [{ id: "n", type: "city", lon: 1, lat: 1, until: 150 }] as WorldNode[] });
    const r = yearRangeOf(w, NaN);
    assert.ok(r.min < 150, `应能拨到 until 之前，实得 min=${r.min}`);
    assert.ok(activeAt(w.nodes[0], r.min), "范围下限上该地点必须真看得见");
  });
  it("作战线时段与涂改时段同样计入", () => {
    assert.deepStrictEqual(rangeOf({ nodes: [{ id: "e", type: "event", lon: 1, lat: 1, ops: [{ kind: "attack", pts: [[0, 0], [1, 1]], since: 900, until: 910 }] }] as never }), [880, 917]);
    assert.deepStrictEqual(rangeOf({ terrainOverrides: [{ lon: 1, lat: 1, t: "water", since: 1200 }] as never }), [1180, 1207]);
  });
  it("「至今」哨兵 until>=9999 不计入上界（否则时间轴撑到近万年）", () => {
    assert.deepStrictEqual(rangeOf({ factions: [{ id: "f", since: 3000, until: 9999 }] as never }), [2980, 3007]);
  });
  it("全无时段＝仍回默认区间（旧档零变化）", () => {
    assert.strictEqual(strategicExtent(W({ nodes: [{ id: "n", type: "city", lon: 1, lat: 1 }] as WorldNode[] })), null);
    assert.deepStrictEqual(rangeOf({ nodes: [{ id: "n", type: "city", lon: 1, lat: 1 }] as WorldNode[] }), [2980, 3107]);
  });
});

/* 嵌套集合形状守卫（2026-08-31 审查）：坏档的一个字符串就能让帧循环每帧抛异常且无法局部恢复。 */
describe("嵌套集合非数组＝删键（normalizeWorld 统一守卫）", () => {
  const BAD = () => ({
    meta: {},
    factions: [{ id: "f", paint: "坏", territory: "坏" }],
    nodes: [{ id: "n", type: "city", lon: 1, lat: 1, owners: "坏", ops: "坏", ranges: [null, { km: 3 }] }],
    units: [{ id: "u", kind: "inf", ranges: "坏" }]
  });
  it("五个嵌套集合非数组一律删键，消费端拿到的形状都是「没有」", () => {
    const w = normalizeWorld(BAD()) as unknown as Record<string, never[]>;
    assert.strictEqual((w.factions[0] as Record<string, unknown>).paint, undefined);
    assert.strictEqual((w.factions[0] as Record<string, unknown>).territory, undefined);
    assert.strictEqual((w.nodes[0] as Record<string, unknown>).owners, undefined);
    assert.strictEqual((w.nodes[0] as Record<string, unknown>).ops, undefined);
    assert.strictEqual((w.units[0] as Record<string, unknown>).ranges, undefined);
  });
  it("防御圈里的 null 成员被剔除（drawRanges 读 null.km 会抛）", () => {
    const w = normalizeWorld(BAD());
    assert.deepStrictEqual(w.nodes[0].ranges, [{ km: 3 }]);
  });
  it("坏档走完 normalize 后，消费端不再抛（原先每帧红条）", () => {
    const w = normalizeWorld(BAD());
    assert.deepStrictEqual(paintLayersAt(w.factions[0], 100), []);
    assert.strictEqual(ownerAt(w.nodes[0], 100), null);
    assert.doesNotThrow(() => (w.nodes[0].ranges || []).forEach(r => void (+r.km || 0)));
  });
  it("一次 normalize 即到位：再跑一遍不再变（这些键的不动点）", () => {
    const a = JSON.parse(JSON.stringify(normalizeWorld(BAD())));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(normalizeWorld(JSON.parse(JSON.stringify(a))))), a);
  });
  it("validate 对这五个都出声（旧版能开的档不许 fatal）", () => {
    const v = validateWorld(BAD());
    assert.strictEqual(v.ok, true, "不许升为 fatal");
    const paths = v.warnings.map(w => w.path);
    for (const k of ["factions[0].paint", "factions[0].territory", "nodes[0].owners", "nodes[0].ops"])
      assert.ok(paths.includes(k), `缺 ${k} 的提示：${paths.join(" / ")}`);
  });
});

describe("派系的范围地点表：写错了要出声", () => {
  const world = (territory: unknown) => ({
    meta: {}, nodes: [{ id: "a", type: "city", lon: 1, lat: 1 }],
    factions: [{ id: "f", territory }]
  });
  const about = (territory: unknown) => validateWorld(world(territory)).warnings.filter(w => w.path === "factions[0].territory").map(w => w.msg);
  it("涂域层写进了范围地点表：报剔除几项，并指到 paint", () => {
    const msgs = about([{ runs: { pd: 0.5, d: [0, 0, 3] } }, { cells: [[1, 1]] }]);
    assert.strictEqual(msgs.length, 1);
    assert.match(msgs[0], /2 项不是地点 id/);
    assert.match(msgs[0], /paint/);
    assert.deepStrictEqual(normalizeWorld(world([{ cells: [[1, 1]] }])).factions[0].territory, [], "校验说的「剔除」要与打开时一致");
  });
  it("别的非 id 成员只报剔除，不提 paint", () => {
    const msgs = about(["a", 7, null, ""]);
    assert.strictEqual(msgs.length, 1);
    assert.match(msgs[0], /3 项不是地点 id/);
    assert.doesNotMatch(msgs[0], /paint/);
  });
  it("指到不存在的地点：逐个点名；都对得上就不出声", () => {
    assert.deepStrictEqual(about(["a", "没有这个"]), ["范围地点表引用了不存在的地点「没有这个」"]);
    assert.deepStrictEqual(about(["a"]), []);
  });
});

describe("更深一层的坏形状：涂域 cells 是对象、旧事件的箭头成员是 null", () => {
  const BAD = (nullEvent = true) => ({
    meta: {}, nodes: [{ id: "a", type: "city", lon: 1, lat: 1 }, { id: "b", type: "city", lon: 2, lat: 2 }],
    factions: [{ id: "f", paint: [{ cells: {} }] }],
    events: [...(nullEvent ? [null] : []), { id: "e", at: "a", arrows: [null, { from: "a", to: "b" }] }]
  });
  it("normalize 后涂域解码与旧事件迁移都不抛，好的箭头照迁", () => {
    const w = normalizeWorld(BAD());
    assert.strictEqual((w.factions[0].paint![0] as Record<string, unknown>).cells, undefined, "非数组 cells 删键");
    assert.deepStrictEqual(territoryLoops(w.factions[0].paint![0], undefined, 0), []);
    const ev = w.nodes.find(n => n.id === "e")!;
    assert.strictEqual(ev.ops!.length, 1, "null 箭头丢弃、好箭头迁成作战线");
  });
  it("validate 对两处都出声且不升 fatal（事件成员本身是 null 仍是既有的 fatal）", () => {
    const v = validateWorld(BAD(false) as never);
    assert.strictEqual(v.ok, true);
    const paths = v.warnings.map(x => x.path);
    assert.ok(paths.includes("factions[0].paint[0].cells"), paths.join(" / "));
    assert.ok(paths.includes("events[0].arrows[0]"), paths.join(" / "));
  });
});

describe("涂域环首算按帧限时（drawFactions 的 LoopBudget）", () => {
  const meta = { bbox: { lonMin: 0, lonMax: 4, latMin: 0, latMax: 4 }, gridN: 8, worldModel: "flat" } as never;
  const cam = { lon0: 2, lat0: 2, degPerPx: 0.01, w: 400, h: 400, flat: true };
  const mkWorld = () => ({ meta, nodes: [], edges: [], factions: [0, 1, 2].map(k =>
    ({ id: "f" + k, 名称: "派" + k, color: "#336699", paint: [{ runs: { pd: 0.5, d: [k * 2, 1, 3, k * 2 + 1, 1, 3] } }] })) }) as never;
  /** 记录画布调用（路径坐标与文字）；属性赋值照收 */
  const recorder = () => {
    const log: string[] = [];
    const ctx = new Proxy({}, { get: (_t, k) => k === "measureText" ? () => ({ width: 10 }) : (...a: unknown[]) => { log.push(String(k) + JSON.stringify(a)); }, set: () => true });
    return { ctx: ctx as never, log };
  };
  it("额度为 0 时每帧恰好前进一层、未算的计入 skipped；算完后不再 skipped", () => {
    const w = mkWorld(), frames: number[][] = [];
    for (let i = 0; i < 4; i++) {
      const b: LoopBudget = { ms: 0, spent: 0, done: 0, skipped: 0 };
      drawFactions(recorder().ctx, cam, meta, w, 0, 2, b);
      frames.push([b.done, b.skipped]);
    }
    assert.deepStrictEqual(frames, [[1, 2], [1, 1], [1, 0], [0, 0]]);
  });
  it("屏内的环逐点等于 project() 的结果；整环在屏外的不进路径；名字的中心照旧是最大环的质心（在不在屏上都算），这里只报不写", () => {
    const w = mkWorld(), near = { lon0: 2, lat0: 0.75, degPerPx: 0.002, w: 400, h: 400, flat: true };   // 400 px 只够看见最下面那个派系
    const r = recorder();
    const names = drawFactions(r.ctx, near, meta, w, 0, 2);
    const ref: string[] = [], labs: [string, number, number][] = [];
    let culled = 0;
    for (const fa of (w as World).factions) {
      let best: [number, number][] = [];
      for (const lp of territoryLoops(fa.paint![0], (meta as Meta).bbox, 2, paintStep(meta as Meta))) {
        const pts = lp.map(p => project(near, p[0], p[1])), xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
        if (pts.length > best.length) best = pts;
        if (Math.max(...xs) < -3 || Math.min(...xs) > 403 || Math.max(...ys) < -3 || Math.min(...ys) > 403) { culled++; continue; }
        pts.forEach((q, i) => ref.push((i ? "lineTo" : "moveTo") + JSON.stringify(q)));
        ref.push("closePath[]");
      }
      labs.push([fa.名称!, best.reduce((t, q) => t + q[0], 0) / best.length, best.reduce((t, q) => t + q[1], 0) / best.length]);
    }
    assert.ok(culled > 0 && ref.length > 0, "前置：这个机位有的环在屏外、有的在屏内");
    assert.deepStrictEqual(r.log.filter(x => /^(moveTo|lineTo|closePath)/.test(x)), ref);
    assert.deepStrictEqual(names.map(q => [q.f.名称, q.x, q.y]), labs);
    assert.ok(!r.log.some(x => x.startsWith("fillText")));
  });
  it("分帧算完后画出的与一次算全逐位相同；额度无限＝一帧算全", () => {
    const a = mkWorld(), b = mkWorld();
    for (let i = 0; i < 3; i++) drawFactions(recorder().ctx, cam, meta, a, 0, 2, { ms: 0, spent: 0, done: 0, skipped: 0 });
    const ra = recorder(), rb = recorder(), full: LoopBudget = { ms: Infinity, spent: 0, done: 0, skipped: 0 };
    drawFactions(ra.ctx, cam, meta, a, 0, 2);
    drawFactions(rb.ctx, cam, meta, b, 0, 2, full);
    assert.strictEqual(full.skipped, 0);
    assert.deepStrictEqual(ra.log, rb.log);
    assert.ok(ra.log.some(x => x.startsWith("lineTo")), "确实画了疆域");
  });
});

describe("高程涂改的幅度上限（DH_MAX_M）：读端钳边、写端存不出超限值、校验出声", () => {
  const meta = { terrain: "plain", worldModel: "flat", kmPerDeg: 1, gridN: 8, erode: "all", bbox: { lonMin: 0, lonMax: 8, latMin: 0, latMax: 8 } } as never;
  it("dhOf：非数＝0、超限钳到 ±DH_MAX_M（按本图 elevUnitM 折算）", () => {
    assert.strictEqual(dhOf({ dh: 1e20 }, meta), DH_MAX_M / 2000);
    assert.strictEqual(dhOf({ dh: -1e20 }, { elevUnitM: 1000 } as never), -DH_MAX_M / 1000);
    assert.strictEqual(dhOf({ dh: 0.3 }, meta), 0.3, "限内原样");
    assert.strictEqual(dhOf({ dh: "x" }, meta), 0);
  });
  it("高程场与侵蚀输入都只见到钳后的幅度", () => {
    const grid = buildGridCells(meta, [], 0), hov = [{ lon: 4, lat: 4, step: 16, dh: 1e20 }];
    const f = buildElevField(meta, hov, grid, 0);
    assert.ok(Math.max(...f) <= DH_MAX_M / 2000 + 1, `场最高 ${Math.max(...f)}`);
    const inp = erodeInput(meta, hov, grid, 0)!;
    assert.strictEqual(Math.max(...inp.hovGrid), DH_MAX_M / 2000, "侵蚀输入的涂改栅格同钳");
    assert.strictEqual(erodeGate(meta, hov, grid, 0), true, "门与输入同判");
  });
  it("validate：超限提示、不升 fatal；无效 elevUnitM 提示且 normalize 剔键", () => {
    const v = validateWorld({ meta, nodes: [], heightOverrides: [{ lon: 1, lat: 1, dh: 1e20 }] });
    assert.strictEqual(v.ok, true);
    assert.ok(v.warnings.some(x => x.path === "heightOverrides[0].dh"), v.warnings.map(x => x.path).join(" / "));
    assert.ok(validateWorld({ meta: { elevUnitM: -2000 }, nodes: [] }).warnings.some(x => x.path === "meta.elevUnitM"));
    assert.strictEqual(normalizeWorld({ meta: { elevUnitM: -2000 }, nodes: [] }).meta.elevUnitM, undefined);
  });
});

/* 数据不变量提示（2026-08-31 审查）：这些原先一声不吭地进库，坏在看不见的地方。 */
describe("导入不变量提示（一律 warning，不拒开）", () => {
  const V = (o: object) => validateWorld({ meta: {}, nodes: [], ...o }).warnings.map(w => `${w.path}|${w.msg}`);
  it("起讫倒置：该对象在任何时刻都不存在", () => {
    assert.ok(V({ nodes: [{ id: "n", type: "city", lon: 1, lat: 1, since: 300, until: 100 }] }).some(m => m.includes("起讫倒置")));
  });
  it("负行军速度：need 会变负并被判成不超速", () => {
    assert.ok(V({ units: [{ id: "u", kind: "inf", speed: -0.1 }] }).some(m => m.includes("speed")));
  });
  it("部队 / 布景 id 重复", () => {
    assert.ok(V({ units: [{ id: "u", kind: "inf" }, { id: "u", kind: "inf" }] }).some(m => m.includes("部队 id")));
    assert.ok(V({ decor: [{ id: "d", kind: "tree" }, { id: "d", kind: "tree" }] }).some(m => m.includes("布景 id")));
  });
  it("同刻多个航点：只有最后一个生效", () => {
    assert.ok(V({ units: [{ id: "u", kind: "inf", track: [{ t: 5, lon: 1, lat: 1 }, { t: 5, lon: 9, lat: 9 }] }] }).some(m => m.includes("只有最后一个生效")));
  });
  it("合法档零噪音（防守卫把正常数据也报一遍）", () => {
    assert.deepStrictEqual(V({ nodes: [{ id: "n", type: "city", lon: 1, lat: 1, since: 100, until: 200 },
        { id: "e", type: "event", lon: 1, lat: 1, ops: [{ kind: "attack", pts: [[1, 1], [2, 2]], side: "f", since: 100, until: 200 }] }],
      factions: [{ id: "f", paint: [{ cells: [[1, 1]], since: 100, until: 200 }, { runs: { pd: 0.5, d: [0, 0, 1] }, since: 200 }] }],
      ops: [{ kind: "trail", pts: [[1, 1], [2, 2]], side: null }],
      units: [{ id: "u", kind: "inf", speed: 30, track: [{ t: 1, lon: 1, lat: 1 }, { t: 2, lon: 2, lat: 2 }] }] }), []);
  });
});

/* 同刻航点的改写与显示同源（2026-08-31 审查）：unitPos 反向扫描取末一个，setUnitPoint 原先用
   findIndex 改首个＝「选中当日拖一下」画面纹丝不动。 */
describe("同刻航点：改写与显示指同一点", () => {
  const mkU = (track: { t: number; lon: number; lat: number }[]) =>
    ({ id: "u", kind: "inf", track }) as unknown as Parameters<typeof setUnitPoint>[0];
  it("拖动改的是 unitPos 显示的那一个", () => {
    const u = mkU([{ t: 5, lon: 1, lat: 1 }, { t: 5, lon: 9, lat: 9 }]);
    assert.deepStrictEqual(unitPos(undefined, u, 5), { lon: 9, lat: 9, i: 1 });
    setUnitPoint(u, 5, 4, 4);
    assert.deepStrictEqual(unitPos(undefined, u, 5), { lon: 4, lat: 4, i: 1 });
  });
  it("无重复时刻时行为不变（异日插入仍按日排序、同日只改坐标）", () => {
    const u = mkU([{ t: 1, lon: 1, lat: 1 }]);
    setUnitPoint(u, 3, 2, 2);
    setUnitPoint(u, 2, 5, 5);
    assert.deepStrictEqual((u.track || []).map(q => q.t), [1, 2, 3]);
    setUnitPoint(u, 1, 7, 7);
    assert.deepStrictEqual((u.track || [])[0], { t: 1, lon: 7, lat: 7 });
  });
});

describe("涂域行程编码的解码工作量与自报 pd 脱钩（校验通过的对象在消费端必须有界完成）", () => {
  const bb = { lonMin: 100, lonMax: 101, latMin: 30, latMax: 31 };
  const count = (runs: unknown): number => { let n = 0; eachPaintCenter({ runs: runs as never }, bb, () => { n++; }); return n; };
  it("一层有多少格：与逐格数的一样，重叠的只算一次；旧式逐格写法与空层也认", () => {
    const d = [1, 5, 3, 0, 0, 4, 1, 2, 4, 0, 2, 1];
    assert.equal(paintCount({ runs: { pd: 0.25, d } }, bb), count({ pd: 0.25, d })); assert.ok(count({ pd: 0.25, d }) < 12);
    assert.deepEqual([paintCount({ cells: [[1, 2], [3, 4]] }, bb), paintCount({ cells: [] }, bb), paintCount({}, undefined)], [2, 0, 0]);
  });
  it("起列超过安全整数（i+1===i）与 pd 极小都不能让循环不终止；行号在网格外的三元组跳过", () => {
    assert.strictEqual(count({ pd: 1e-20, d: [0, 1e16, 4] }), 0, "pd 把图幅切成 1e20 格＝该层按空处理");
    assert.strictEqual(count({ pd: 0.5, d: [0, 1e16, 4] }), 0, "起列在自报网格之外＝钳到上界后长度为零");
    assert.strictEqual(count({ pd: 0.5, d: [0, 0, 1e9] }), 3, "长度钳到自报网格宽（cols+1）");
    assert.strictEqual(count({ pd: 0.5, d: [1e9, 0, 1, -3, 0, 1, 2, 0, 1] }), 1, "行号越界的三元组跳过，只有 j=2（jMax 之内）算数");
    assert.strictEqual(runsDims({ pd: 1 / MAX_RUN_DIM, d: [] }, bb)?.iMax, MAX_RUN_DIM + 1, "恰在上限的 pd 可信");
    assert.strictEqual(runsDims({ pd: 0.9 / MAX_RUN_DIM, d: [] }, bb), null);
    assert.strictEqual(runsDims({ pd: Infinity, d: [] }, bb), null);
  });
  it("重叠段每格只回调一次：20 万条同一整行段＝一行的格数，不按段长重复展开", () => {
    const d: number[] = [];
    for (let k = 0; k < 200000; k++) d.push(0, 0, 4096);
    assert.strictEqual(count({ pd: 1 / 4096, d }), 4096);
  });
  it("乱序与重叠的段按行求并：行优先、行内列递增，与规范写法的格集合一致", () => {
    const seen: [number, number][] = [];
    eachPaintCenter({ runs: { pd: 0.25, d: [1, 5, 3, 0, 0, 4, 1, 2, 4, 0, 2, 1] } }, bb, (lon, lat) => {
      seen.push([Math.round((lon - bb.lonMin) / 0.25 - 0.5), Math.round((lat - bb.latMin) / 0.25 - 0.5)]);
    });
    assert.deepStrictEqual(seen, [[0, 0], [1, 0], [2, 0], [3, 0], [2, 1], [3, 1], [4, 1]], "列上界 iMax＝5：第 1 行 [2,6) 钳成 [2,5)、[5,8) 整段出界");
  });
  it("真消费者 territoryLoops 对同一炸弹立即返回；validateWorld 把荒谬的 pd 判为致命（拒开而不是静默空层）", () => {
    const L = { runs: { pd: 1e-20, d: [0, 1e16, 4] } };
    assert.deepStrictEqual(territoryLoops(L as never, bb, 0, 0.5), []);
    const world = { meta: { bbox: bb }, nodes: [], factions: [{ id: "f", paint: [L] }] };
    const v = validateWorld(world);
    assert.strictEqual(v.ok, false);
    assert.match(v.fatal.map(x => x.msg).join("\n"), /pd/);
    assert.strictEqual(validateWorld({ ...world, factions: [{ id: "f", paint: [{ runs: { pd: 0.5, d: [0, 0, 1] } }] }] }).ok, true, "正常 pd 照旧通过");
  });
});

describe("逐航点速度的合法值域＝任意正数（写端落 0.5，读端与腿账不得按 ≥1 跳过它）", () => {
  it("unitSpeedAt / unitInheritedAt 读到 0.5；0 与负数仍不算声明", () => {
    const u = { id: "u", kind: "linf", track: [{ t: 0, lon: 0, lat: 0, speed: 0.5 }, { t: 1, lon: 0, lat: 0 }, { t: 2, lon: 0, lat: 0, speed: 0 }] } as never;
    assert.strictEqual(unitSpeedAt(u, 0), 0.5);
    assert.strictEqual(unitSpeedAt(u, 1.5), 0.5, "下一航点未声明＝沿用");
    assert.strictEqual(unitSpeedAt(u, 2), 0.5, "0 不是合法声明，继续回溯到 0.5");
    assert.strictEqual(unitInheritedAt(u, 1, "speed"), 0.5);
    assert.strictEqual(unitInheritedAt(u, 0, "speed"), 30, "首航点之前无声明＝兵种表默认");
  });
});

describe("战术烘焙继承母图的图幅外声明（内陆母图切边的湖在子图仍是湖）", () => {
  it("outside=land 随图复制；缺键的海图子图也缺键", () => {
    const mkSrc = (extra: Partial<Meta> = {}): World => ({
      meta: { 名称: "母图", worldModel: "sphere", planetRadiusKm: 6371, terrain: "plain", bbox: { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 }, ...extra },
      nodes: [], edges: [], factions: [], decor: [], terrainOverrides: [], units: []
    } as unknown as World);
    const ev = { id: "e", 名称: "会战", type: "event", evtype: "battle", lon: 112.0, lat: 34.5, year: 3107 } as WorldNode;
    assert.strictEqual(createTacticalWorld(mkSrc({ outside: "land" }), ev, 60, {}).meta.outside, "land");
    assert.strictEqual(createTacticalWorld(mkSrc(), ev, 60, {}).meta.outside, undefined);
  });
});

describe("历法解析覆盖创建器承诺的值域（月 ≤999、日 ≤9999）", () => {
  it("自家 fmtYMD / fmtYearForm 写出的三位月、三四位日能解析回同一个值", () => {
    const C = calOf({ months: 120, dpm: 400 });
    for (const [y, m, d] of [[1, 100, 100], [1, 120, 400], [3107, 3, 7], [2, 99, 1000]] as const) {
      const T = tacT(C, y, m, d);
      assert.strictEqual(parseYMD(C, fmtYMD(C, T)), T, `${y}-${m}-${d}`);
      assert.strictEqual(parseYMD(C, `${y}-${m}-${d} 12:00`), T + 0.5);
    }
    assert.strictEqual(parseYMD(C, "1-1-100"), tacT(C, 1, 1, 100));
    const march100 = yearMonthT(C, 1, 100);
    assert.strictEqual(parseYearForm(C, fmtYearForm(C, march100)), march100, "战略月粒度「1-100」不再落到 parseFloat 丢掉月份");
    assert.strictEqual(parseYearForm(C, "1-121"), null, "越出本历法月数仍是非法");
    assert.strictEqual(parseYearForm(calOf({ months: 12, dpm: 30 }), "3107-13"), null, "两位越界语义不变");
  });
});

describe("标高点 Worker 协议", () => {
  it("peaks 单：未推规则场＝null；推后与直调同", () => {
    const cols = 12, rows = 10, step = 0.001, bb = { lonMin: 100, lonMax: 100.012, latMin: 30, latMax: 30.01 };
    const data = new Float32Array(cols * rows).fill(0.16); data[5 * cols + 6] = 0.3;
    const field = { bb, step, cols, rows, data, wsurf: new Float32Array(cols * rows), gstep: step, gcols: cols, grows: rows, unitM: 2000, kmx: 100, kmy: 100, curvKm: 0 };
    assert.deepStrictEqual(handleRouteMsg({}, { t: "peaks", id: 1 }), { t: "peaks", id: 1, res: null });
    assert.deepStrictEqual(handleRouteMsg({ vfield: field }, { t: "peaks", id: 2 }), { t: "peaks", id: 2, res: peakTable(field) });
  });
});

/* 生成河的数据口径：逐点河宽 ws 随 pts 一起剔、对不上就删键；删改记录 genRiverOff 只留格号、升序去重、空了删键 */
describe("生成河的数据口径（ws 与 genRiverOff）", () => {
  it("normalize：坏点剔掉时逐点宽跟着剔；长度不符、有非正数、挂在 from/to 连线上都删键", () => {
    const n = normalizeWorld({ meta: {}, nodes: [], edges: [
      { type: "river", pts: [[1, 2], ["x", 3], [3, 4], [5, 6]], ws: [10, 20, 30, 40] },
      { type: "river", pts: [[1, 2], [3, 4]], ws: [10] },
      { type: "river", pts: [[1, 2], [3, 4]], ws: [10, -1] },
      { type: "river", from: "a", to: "b", ws: [1, 2] }] });
    assert.deepStrictEqual(n.edges[0].pts, [[1, 2], [3, 4], [5, 6]]);
    assert.deepStrictEqual(n.edges[0].ws, [10, 30, 40], "第二个点坏了，第二个宽一起剔");
    for (const k of [1, 2, 3]) assert.ok(!("ws" in n.edges[k]), `edges[${k}]`);
  });
  it("normalize：曲流强度 mz 同 ws——随坏点一起剔、长度不符或有非数删键、挂在 from/to 上删键；超出 0..MZ_MAX 或带小数的钳成整数", () => {
    const n = normalizeWorld({ meta: {}, nodes: [], edges: [
      { type: "river", pts: [[1, 2], ["x", 3], [3, 4], [5, 6]], mz: [0, 5, 12, -3] },
      { type: "river", pts: [[1, 2], [3, 4]], mz: [1] },
      { type: "river", pts: [[1, 2], [3, 4]], mz: [1, "2"] },
      { type: "river", pts: [[1, 2], [3, 4]], mz: [2.6, null] },
      { type: "river", pts: [[1, 2], [3, 4]], mz: [4.4, 9] },
      { type: "river", from: "a", to: "b", mz: [1, 2] }] });
    assert.deepStrictEqual(n.edges[0].mz, [0, MZ_MAX, 0], "第二个点坏了，第二个强度一起剔；12 钳到满档、−3 钳到 0");
    for (const k of [1, 2, 3, 5]) assert.ok(!("mz" in n.edges[k]), `edges[${k}]`);
    assert.deepStrictEqual(n.edges[4].mz, [4, 9]);
  });
  it("normalize：删改记录剔非整数与负数、升序去重；空了或不是数组删键", () => {
    assert.deepStrictEqual(normalizeWorld({ meta: {}, nodes: [], genRiverOff: [9, 3, 3, -1, 2.5, "7", 5] }).genRiverOff, [3, 5, 9]);
    for (const v of [[], "x", [-1, 0.5]]) assert.ok(!("genRiverOff" in normalizeWorld({ meta: {}, nodes: [], genRiverOff: v })), JSON.stringify(v));
  });
  it("validate：坏的逐点宽与删改记录提示、不升 fatal；超量升 fatal", () => {
    const v = validateWorld({ meta: {}, nodes: [], edges: [{ type: "river", pts: [[1, 2], [3, 4]], ws: [1] }, { type: "river", pts: [[1, 2], [3, 4]], ws: [1, 2] }], genRiverOff: [1, 2.5] });
    assert.strictEqual(v.ok, true);
    assert.deepStrictEqual(v.warnings.map(x => x.path), ["edges[0].ws", "genRiverOff"]);
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], genRiverOff: "x" }).warnings[0].path, "genRiverOff");
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], genRiverOff: new Array(4000001).fill(1) }).ok, false);
  });
  it("validate：曲流强度长度不符或非数提示忽略、越界或带小数提示钳、不升 fatal；超量升 fatal", () => {
    const v = validateWorld({ meta: {}, nodes: [], edges: [{ type: "river", pts: [[1, 2], [3, 4]], mz: [1] }, { type: "river", pts: [[1, 2], [3, 4]], mz: [1, 12] },
      { type: "river", pts: [[1, 2], [3, 4]], mz: [0, 9] }, { type: "river", pts: [[1, 2], [3, 4]], mz: [0.5, 1] }] });
    assert.strictEqual(v.ok, true);
    assert.deepStrictEqual(v.warnings.map(x => x.path), ["edges[0].mz", "edges[1].mz", "edges[3].mz"]);
    assert.strictEqual(validateWorld({ meta: {}, nodes: [], edges: [{ type: "river", pts: [[1, 2], [3, 4]], mz: new Array(100001).fill(1) }] }).ok, false);
  });
});

/* 画抬升（upliftOverrides）的数据口径：缺键不落盘、读端只在 v2 战略图上读、坏项跳过、超限钳边、按年生效 */
describe("画抬升的数据口径（upliftOverrides）", () => {
  const V2M = { terrain: "auto", genVer: 2, genSeed: 7, genStyle: "multi", worldModel: "sphere", gridN: 40, bbox: { lonMin: 100, lonMax: 104, latMin: 30, latMax: 34 } } as Meta;
  it("normalize：非数组删键、剔非对象成员；本无此键者仍无", () => {
    assert.ok(!("upliftOverrides" in normalizeWorld({ meta: {}, upliftOverrides: "x" })));
    assert.ok(!("upliftOverrides" in normalizeWorld({ meta: {} })));
    assert.strictEqual(normalizeWorld({ meta: {}, upliftOverrides: [null, { lon: 1, lat: 2, peakM: 3000 }, 7] }).upliftOverrides!.length, 1);
  });
  it("validate：坏项与超限提示、不升 fatal；非 v2 战略图上提示不生效", () => {
    const v = validateWorld({ meta: V2M, nodes: [], upliftOverrides: [{ lon: 101, lat: 31, peakM: 3000 }, { lon: 101, lat: 31, peakM: -5 }, { lon: "x", lat: 31, peakM: 1 }, { lon: 101, lat: 31, peakM: 1e9 }] });
    assert.strictEqual(v.ok, true);
    assert.deepStrictEqual(v.warnings.map(x => x.path), ["upliftOverrides[1]", "upliftOverrides[2]", "upliftOverrides[3].peakM"]);
    for (const meta of [{ ...V2M, mapKind: "tactical" }, { ...V2M, genVer: 1 }, {}])
      assert.ok(validateWorld({ meta, nodes: [], upliftOverrides: [{ lon: 101, lat: 31, peakM: 3000 }] }).warnings.some(x => x.path === "upliftOverrides"), JSON.stringify(meta));
    assert.ok(upliftOn(V2M) && !upliftOn({ ...V2M, mapKind: "tactical" }) && !upliftOn({ ...V2M, genVer: 1 }));
  });
  it("upliftCells：当年生效、同格取最大、坏项跳过、超限钳到 DH_MAX_M、粗块盖满 stampRect 罩住的格；非 v2 战略图或一格没有＝null", () => {
    const g = buildGridCells(V2M, [], 0), ci = (lon: number, lat: number) => Math.floor((lat - 30) / g.step) * g.cols + Math.floor((lon - 100) / g.step);
    const c = upliftCells(V2M, [
      { lon: 101.05, lat: 31.05, peakM: 3000 }, { lon: 101.05, lat: 31.05, peakM: 2000 }, { lon: 101.05, lat: 31.05, peakM: 9000, since: 50 },
      { lon: 102.05, lat: 32.05, peakM: 1e9 }, { lon: 103.05, lat: 33.05, peakM: NaN }, { lon: 100.55, lat: 33.55, peakM: 500, step: 0.3 }
    ] as never, g, 0)!;
    const at = (i: number) => c.peakM[Array.from(c.idx).indexOf(i)];
    assert.strictEqual(at(ci(101.05, 31.05)), 3000, "同格取最大；未来时段的不生效");
    assert.strictEqual(at(ci(102.05, 32.05)), DH_MAX_M);
    assert.ok(!Array.from(c.idx).includes(ci(103.05, 33.05)), "坏项跳过");
    const rc = stampRect({ lon: 100.55, lat: 33.55, step: 0.3 }, g)!;
    assert.strictEqual(c.idx.length, 2 + (rc.c1 - rc.c0 + 1) * (rc.r1 - rc.r0 + 1), "粗块盖满它罩住的格（同 stampRect）");
    assert.ok(Array.from(c.idx).every((v, k) => k === 0 || v > c.idx[k - 1]), "格号升序");
    assert.strictEqual(upliftCells({ ...V2M, mapKind: "tactical" }, [{ lon: 101, lat: 31, peakM: 3000 }], g, 0), null);
    assert.strictEqual(upliftCells(V2M, [{ lon: 101, lat: 31, peakM: 3000, until: -1 }], g, 0), null);
  });
  it("盆底：upliftCells 同格取最小、可为负、超限钳边，一格既有峰又有盆按盆；validate 认 floorM、峰盆都有或都没有提示", () => {
    const g = buildGridCells(V2M, [], 0), ci = (lon: number, lat: number) => Math.floor((lat - 30) / g.step) * g.cols + Math.floor((lon - 100) / g.step);
    const c = upliftCells(V2M, [
      { lon: 101.05, lat: 31.05, floorM: 300 }, { lon: 101.05, lat: 31.05, floorM: -150 }, { lon: 102.05, lat: 32.05, floorM: -1e9 },
      { lon: 103.05, lat: 33.05, peakM: 2000 }, { lon: 103.05, lat: 33.05, floorM: 50 }, { lon: 101.55, lat: 31.55, peakM: 1000 }
    ] as never, g, 0)!;
    const fat = (i: number) => c.floorM![Array.from(c.fidx!).indexOf(i)];
    assert.strictEqual(fat(ci(101.05, 31.05)), -150, "同格取最小");
    assert.strictEqual(fat(ci(102.05, 32.05)), -DH_MAX_M);
    assert.strictEqual(fat(ci(103.05, 33.05)), 50, "峰盆同格按盆");
    assert.deepStrictEqual(Array.from(c.idx), [ci(101.55, 31.55)], "峰表里不留那格");
    assert.ok(!("fidx" in upliftCells(V2M, [{ lon: 101, lat: 31, peakM: 3000 }], g, 0)!), "没有盆时不带盆表");
    assert.ok(upliftCells(V2M, [{ lon: 101, lat: 31, floorM: 0 }], g, 0)!.fidx!.length === 1, "只有盆也不是 null");
    const v = validateWorld({ meta: V2M, nodes: [], upliftOverrides: [{ lon: 101, lat: 31, floorM: -200 }, { lon: 101, lat: 31, floorM: 100, peakM: 300 }, { lon: 101, lat: 31 }, { lon: 101, lat: 31, floorM: -1e9 }] });
    assert.strictEqual(v.ok, true);
    assert.deepStrictEqual(v.warnings.map(x => x.path), ["upliftOverrides[1]", "upliftOverrides[2]", "upliftOverrides[3].floorM"]);
  });
  it("时间轴范围罩住画抬升的时段", () => {
    const r = yearRangeOf({ meta: {}, factions: [], nodes: [], edges: [], decor: [], terrainOverrides: [], units: [], upliftOverrides: [{ lon: 1, lat: 1, peakM: 1, since: 500, until: 600 }] } as World, NaN);
    assert.ok(r.min <= 500 && r.max >= 600, `实得 ${r.min}–${r.max}`);
  });
});

describe("内置示例", () => {
  for (const kind of ["mono", "multi"] as const) it(`${kind}：过导入校验，是带起伏、盖了网格章的自动生成图，只带生成的河`, () => {
    const w = sampleWorld(kind, "2026-01-01"), m = w.meta;
    const v = validateWorld(JSON.parse(JSON.stringify(w)));
    assert.equal(v.ok, true);
    assert.deepEqual(v.warnings, []);
    assert.deepEqual([m.terrain, m.genVer, m.genStyle, m.genSeed], ["auto", 2, SAMPLE_WORLDS[kind].genStyle, SAMPLE_WORLDS[kind].genSeed]);
    assert.ok((m.relief ?? 0) > 0);
    assert.equal(m.gridN, autoGridN(m));
    assert.deepEqual([w.nodes.length, w.factions.length], [0, 0]);
    assert.ok(w.edges.length > 0 && w.edges.every(e => e.gen === true));
  });
});

describe("放不进纹理的场合并成较粗的一份（shrinkField）", () => {
  const mk = (cols: number, rows: number, fn: (c: number, r: number) => number): ElevField => {
    const data = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) data[r * cols + c] = fn(c, r);
    return { bb: { lonMin: 10, latMin: 20, lonMax: 10 + cols * 0.1, latMax: 20 + rows * 0.1 }, step: 0.1, cols, rows, data, eroded: true };
  };
  it("每个粗格＝它盖住的那一块的均值；原点不变、步长按倍数放大、侵蚀标记照带", () => {
    const f = mk(6, 4, (c, r) => c * 10 + r), s = shrinkField(f, 2);
    assert.deepStrictEqual([s.cols, s.rows, s.step, s.bb, s.eroded], [3, 2, 0.2, f.bb, true]);
    assert.deepStrictEqual(Array.from(s.data), [5.5, 25.5, 45.5, 7.5, 27.5, 47.5]);
    assert.ok(!("src" in s), "不是规则场");
  });
  it("边长不整除时，贴边那一排按有的格平均", () => {
    const s = shrinkField(mk(5, 3, (c, r) => c + r * 100), 2);
    assert.deepStrictEqual([s.cols, s.rows], [3, 2]);
    assert.deepStrictEqual(Array.from(s.data), [50.5, 52.5, 54, 200.5, 202.5, 204]);
  });
  it("线性坡面合并之后，图内各处的双线性读数不变（粗格心落在所盖那一块的正中）", () => {
    const f = mk(12, 8, (c, r) => 3 * c - 2 * r + 7);
    for (const k of [2, 4]) {
      const s = shrinkField(f, k);
      for (const [lon, lat] of [[10.6, 20.4], [10.43, 20.31], [10.77, 20.52], [10.95, 20.25]] as const)
        assert.ok(Math.abs(elevBilinear(s.data, s, lon, lat) - elevBilinear(f.data, f, lon, lat)) < 1e-4, `k=${k} @${lon},${lat}`);
    }
  });
});
