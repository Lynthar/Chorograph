/* 存档 schema 校验。
   定位：导入/打开前置检查，把问题分两级——
   · fatal：旧版导入门槛拒绝的（无 meta/nodes 非数组）+ 会让 normalize/渲染直接崩的（数组成员不是对象）；
   · warning：normalizeWorld 会补齐/改写的、以及悬空引用等数据质量问题——照常打开，仅提示写手。
   注意分级红线：凡旧版能打开的档，这里绝不能报 fatal（"旧档无损打开"是 验收）。 */
import { ALL_KINDS, CERTAINTY, CLIMATE, DECOR, EDGE_STYLE, ERODE_STAMP, EVENT_TYPES, EXAG_RANGE, LEGACY_KIND, LEGACY_TYPE, MZ_MAX, NODE_STYLE, NOTE_MARKS, OP_W, UNIT_KINDS, isValidTerrain } from "./constants.ts";
import { marchKnown, parseStrength, TRACK_OK, type TrackKey } from "./units.ts";
import { LORD_DEPTH, phaseT, spanOk, timeOver, TIME_MAX } from "./time.ts";
import { embeddedSrc, HEX6, hexRGB, noText, overMag, tget } from "./util.ts";
import { ERODE_MODES } from "./erode.ts";
import { MAX_RUN_DIM, runsDims } from "./territory.ts";
import { DH_MAX_M, elevUnitM, upliftOn } from "./elev.ts";
import { DEFAULT_BBOX, type BBox, type Meta, type PaintRuns, type TerrainMode, type World } from "./types.ts";
import { gridGeom, stampRect } from "./grid.ts";
import { snapOk, snapRivOk } from "./snap.ts";
import { lonRefOf } from "./geo.ts";
import { COORD_ABS, KM_ABS, KM_KEYS, POS_KEYS, RIVER_W_MAX, WORLD_KM_PER_DEG, WORLD_RADIUS_KM } from "./world.ts";

export interface Issue { path: string; msg: string }
export interface ValidateResult { ok: boolean; fatal: Issue[]; warnings: Issue[] }

const MAX_ISSUES = 50;                     // 每级上限，超出折叠为一条"从略"
type Rec = Record<string, unknown>;
type Report = (path: string, msg: string) => void;
const isObj = (x: unknown): x is Rec =>
  !!x && typeof x === "object" && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && isFinite(x);

/** 几份涂改加起来最多往网格上盖多少格：正常的图铺满几十遍也远够不到，过线的每重建一次地形要好几秒 */
const STAMP_CELLS_MAX = 5e8;
/** 顶层数组的量级上限（校验闸）。往当前图并入 GeoJSON 也按它预算——能保存出的档必须能再导入。 */
const WORLD_CAPS: Record<string, number> = { factions: 20000, terrainOverrides: 4000000, heightOverrides: 4000000, upliftOverrides: 4000000, upliftDraft: 4000000, climateZones: 64, genRiverOff: 4000000 };
export const worldCap = (k: string): number => WORLD_CAPS[k] ?? 200000;

/** 像不像一份舆图存档：有 meta、nodes 是数组（validateWorld 的门槛同此）。不看里面的内容 */
export const worldish = (w: unknown): w is Pick<World, "meta" | "nodes"> => isObj(w) && !!w.meta && Array.isArray(w.nodes);

/** 时刻写成文字：存档校验照存的数写，界面照表单里的写法写 */
type WhenText = (t: number) => string;
/** 起讫倒置或相同：[since, until) 半开，起 ≥ 讫 ⇒ 任何时刻都不存在。没有这个问题＝null */
export const spanIssue = (o: { since?: unknown; until?: unknown }, when: WhenText): string | null => isNum(o.since) && isNum(o.until) && o.since >= o.until
  ? `起讫倒置（起 ${when(o.since)} ≥ 讫 ${when(o.until)}），该项在任何时刻都不会出现` : null;

/** 航点上各样存量的叫法（校验提示用） */
const TRACK_NAME: Record<TrackKey, string> = { strength: "兵力", gearN: "装备数", speed: "速度", morale: "士气", altM: "飞行高度", frontKm: "正面", depthKm: "纵深", range: "火力半径", vision: "视野半径", radar: "雷达半径" };
const KM_NAME = { ...TRACK_NAME, radiusKm: "范围半径" };
/** 当文本用的键的叫法（校验提示用）；不在表里的照键名写 */
const TEXT_NAME: Record<string, string> = { link: "笔记链接", troop: "作战线的部队", label: "作战线的标注", result: "结果", name: "战术图名" };
const FAR = `经纬度超出 ±${COORD_ABS / 1e4} 万度，打开时钳到边上`, HUGE_KM = `超出 ${KM_ABS / 1e8} 亿 km，打开时按它计`;
const WIDE = `超出 ${RIVER_W_MAX / 1e7} 万 km，打开时按它计`;
const HUGE_T = `超出 ±${TIME_MAX / 1e12} 万亿`;
/** 地形初稿认得的几种（同 core/types.TerrainMode：少写一种编译不过） */
const TERRAIN_MODES: Record<TerrainMode, true> = { auto: true, plain: true, island: true, sample: true, snapshot: true };
const label = (m: Rec) => (typeof m.名称 === "string" && m.名称 ? `「${m.名称}」` : "");
const idsIn = (territory: unknown[]) => territory.filter((t): t is string => typeof t === "string" && !!t);

/** 按对象查问题的一组检查。F 报致命、W 报提示；hasFaction / hasNode 查引用在不在；bbox 定涂域行程编码的解码网格。
    要看整张表的（id 重复、范围地点表的悬空引用）不在这里，由 validateWorld 自己查 */
function objectChecks(F: Report, W: Report, factionOf: (id: string) => Rec | undefined, hasNode: (id: string) => boolean, bbox: BBox, when: WhenText) {
  const checkTimed = (path: string, m: Rec) => {
    for (const k of ["since", "until"]) {
      if (timeOver(m[k])) W(`${path}.${k}`, `时刻${HUGE_T}，打开时钳到边上`);
      else if (m[k] != null && !isNum(m[k])) W(`${path}.${k}`, "不是数字，时段过滤将失准");
    }
    const span = spanIssue(m, when);
    if (span) W(path, span);
  };
  /* 可靠性档位：未知值按「确证」渲染——只提示，不改数据（同未知地形/兵种之规） */
  const checkCertainty = (path: string, m: Rec) => {
    if (m.certainty != null && !tget(CERTAINTY, String(m.certainty)))
      W(`${path}.certainty`, `未知可靠性档「${String(m.certainty)}」（将按确证渲染）`);
  };
  /** 当文本用的键：normalize 把数字转成文本、别的类型删键 */
  const checkText = (path: string, m: Rec, keys: readonly string[]) => {
    for (const k of keys) if (m[k] != null && typeof m[k] !== "string")
      W(`${path}.${k}`, `${tget(TEXT_NAME, k) ?? k}不是文本（现为 ${JSON.stringify(m[k])}），打开时${typeof m[k] === "number" ? "转成文本" : "将被丢弃"}`);
  };
  /* 量级闸：与 core/world.normalizeWorld 同一批键、同一个判据（overMag），那边钳、这边说 */
  const checkPos = (path: string, m: Rec) => { if (POS_KEYS.some(k => overMag(m[k], COORD_ABS))) W(path, FAR); };
  const checkPts = (path: string, pts: unknown[]) => {
    const n = pts.filter(q => Array.isArray(q) && (overMag(q[0], COORD_ABS) || overMag(q[1], COORD_ABS))).length;
    if (n) W(path, `有 ${n} 个点的${FAR}`);
  };
  const checkKm = (path: string, m: Rec) => { for (const k of KM_KEYS) if (overMag(m[k], KM_ABS)) W(`${path}.${k}`, KM_NAME[k] + HUGE_KM); };
  const checkRanges = (path: string, rs: unknown) => {
    if (Array.isArray(rs)) rs.forEach((r, j) => { if (isObj(r) && overMag(r.km, KM_ABS)) W(`${path}.ranges[${j}].km`, "圈的半径" + HUGE_KM); });
  };
  const refFaction = (path: string, id: unknown) => {
    if (id != null && id !== "" && !factionOf(String(id))) W(path, `引用了不存在的派系「${String(id)}」`);
  };
  /** 归属沿革（地点）与宗主沿革（派系）的各段 */
  const checkOwners = (path: string, owners: unknown, what: string) => {
    if (Array.isArray(owners)) owners.forEach((ow, j) => {
      if (isObj(ow)) { refFaction(`${path}.owners[${j}].faction`, ow.faction); checkTimed(`${path}.owners[${j}]`, ow); }
      else W(`${path}.owners[${j}]`, `${what}成员不是对象`);
    });
    else if (owners != null) W(`${path}.owners`, `${what}不是数组，打开时将被丢弃`);
  };
  /** 沿宗主往上走，有没有哪段时间又走回自己 */
  const lordLoop = (f: Rec): boolean => {
    let left = 1000;   // 坏档里的段可以多到走不完：每走一段先扣，空段、坏段也算，扣完整趟停下
    const up = (x: Rec | undefined, lo: number, hi: number, depth: number): boolean => {
      if (!x || depth > LORD_DEPTH || !Array.isArray(x.owners)) return false;
      for (const o of x.owners) {
        if (--left < 0) return false;
        if (!isObj(o) || !o.faction) continue;
        const a = Math.max(lo, isNum(o.since) ? o.since : -Infinity), b = Math.min(hi, isNum(o.until) ? o.until : Infinity);
        if (a < b && (o.faction === f.id || up(factionOf(String(o.faction)), a, b, depth + 1))) return true;
      }
      return false;
    };
    return up(f, -Infinity, Infinity, 1);
  };
  /** 作战线：normalize 会剔坏成员/坏折线，这里仅提示（红线：不 fatal） */
  const checkOp = (p: string, op: unknown): void => {
    if (!isObj(op)) { W(p, "作战线成员不是对象，打开时将被剔除"); return; }
    if (Array.isArray(op.pts) && (op.pts as unknown[]).length > 100000) { F(`${p}.pts`, "折线点数过多（疑损坏或恶意档）"); return; }
    const usable = Array.isArray(op.pts)
      && (op.pts as unknown[]).filter(q => Array.isArray(q) && isFinite(Number(q[0])) && isFinite(Number(q[1]))).length >= 2;
    if (!usable) { W(p, "作战线需要至少 2 个有效 [经,纬] 坐标点，打开时将被剔除"); return; }
    checkPts(`${p}.pts`, op.pts as unknown[]);
    checkText(p, op, ["troop", "label"]);
    if (op.w != null && !(Number(op.w) > 0)) W(`${p}.w`, `线的粗细须是正数（现为 ${JSON.stringify(op.w)}），打开时改用缺省粗细`);
    else if (overMag(op.w, OP_W[1])) W(`${p}.w`, `线的粗细至多 ${OP_W[1]}（现为 ${JSON.stringify(op.w)}），打开时按 ${OP_W[1]} 画`);
    refFaction(`${p}.side`, op.side);
    checkTimed(p, op);
  };
  const checkFaction = (p: string, f: Rec): void => {
    checkText(p, f, ["名称", "link"]);
    if (f.color != null && !(typeof f.color === "string" && hexRGB(f.color)))
      W(`${p}.color`, `颜色 ${JSON.stringify(f.color)} 不是 #rgb/#rrggbb 格式，打开时改用缺省色`);
    checkTimed(p, f);
    checkOwners(p, f.owners, "宗主沿革");
    if (lordLoop(f)) W(`${p}.owners`, "宗主绕了一圈又回到自己：绕上的那段时间按没有宗主算");
    if (f.territory != null && !Array.isArray(f.territory)) W(`${p}.territory`, "范围地点表不是数组，打开时将被丢弃");
    else if (Array.isArray(f.territory)) {
      /* 成员只认地点 id：别的一律被 normalizeWorld 剔掉，涂域层写错到这里时整片控制区不出现 */
      const all = f.territory as unknown[], ids = idsIn(all);
      if (ids.length < all.length) W(`${p}.territory`, `范围地点表有 ${all.length - ids.length} 项不是地点 id，打开时将被剔除`
        + (all.some(t => isObj(t) && (t.runs != null || t.cells != null)) ? "——其中有涂域层（runs / cells），涂域层应写在 paint" : ""));
    }
    if (f.paint != null && !Array.isArray(f.paint)) W(`${p}.paint`, "涂域层不是数组，打开时将被丢弃");
    else (f.paint || []).forEach((L, k) => {
      /* 层成员可为 null/原始值（normalizeWorld 会剔除）：先挡再取 runs，否则 null.runs 直接抛 TypeError */
      if (!isObj(L)) { W(`${p}.paint[${k}]`, "涂域层成员不是对象，打开时将被剔除"); return; }
      /* runs 行程编码：形状不对只警告——渲染端 eachPaintCenter 自带防御（非数跳过、长度钳制），坏 runs 顶多不显示；
         量级闸同顶层数组之规 */
      const R = (L as { runs?: unknown }).runs as { pd?: unknown; d?: unknown } | null | undefined;
      if (R != null && !(typeof R === "object" && +(R.pd as number) > 0 && Array.isArray(R.d) && (R.d as unknown[]).length % 3 === 0))
        W(`${p}.paint[${k}].runs`, "涂域行程编码形状无效（pd>0 且 d 为三元组数组），该层将按空处理");
      else if (R && Array.isArray(R.d) && (R.d as unknown[]).length > 12000000)
        F(`${p}.paint[${k}].runs`, "涂域行程编码过大（疑损坏或恶意档）");
      else if (R && Array.isArray(R.d) && !runsDims(R as PaintRuns, bbox))
        F(`${p}.paint[${k}].runs`, `涂域行程编码的格边 pd 把图幅切成超过 ${MAX_RUN_DIM} 格（疑损坏或恶意档）`);
      const cells = (L as { cells?: unknown }).cells;
      if (cells != null && !Array.isArray(cells)) W(`${p}.paint[${k}].cells`, "涂域格坐标不是数组，打开时将被丢弃");
      else if (Array.isArray(cells) && cells.length > 4000000)
        F(`${p}.paint[${k}].cells`, "涂域格坐标过多（疑损坏或恶意档）");
      checkTimed(`${p}.paint[${k}]`, L);
    });
  };
  const checkNode = (p: string, n: Rec): void => {
    checkText(p, n, ["名称", "link", "result"]);
    if (isObj(n.tacmap)) checkText(`${p}.tacmap`, n.tacmap, ["name"]);
    if (isObj(n.字段)) for (const [k, v] of Object.entries(n.字段)) if (noText(v)) W(`${p}.字段.${k}`, `属性「${k}」写成了对象，打开时将被丢弃`);
    if (timeOver(n.year)) W(`${p}.year`, `时刻${HUGE_T}，打开时将被丢弃`);
    if (!isNum(n.lon) || !isNum(n.lat)) W(p, `地点${label(n)}经纬度无效，将不可见`);
    else checkPos(p, n);
    checkKm(p, n); checkRanges(p, n.ranges);
    const t = tget(LEGACY_TYPE as Record<string, string>, n.type) ?? n.type;
    if (t != null && !tget(NODE_STYLE, t)) W(`${p}.type`, `未知地点类型「${String(n.type)}」`);
    if (t === "event" && n.evtype != null && !tget(EVENT_TYPES, String(n.evtype)))
      W(`${p}.evtype`, `未知事件子类「${String(n.evtype)}」（将按"战役"处理）`);
    if (n.mark != null && !tget(NOTE_MARKS, String(n.mark))) W(`${p}.mark`, `未知战场记号「${String(n.mark)}」，只画文字`);
    refFaction(`${p}.faction`, n.faction);
    checkCertainty(p, n);
    /* 嵌套集合非数组时 normalizeWorld 统一删键，故一律 warning（不 fatal：旧版能开的档不许拒） */
    checkOwners(p, n.owners, "归属沿革");
    for (const k of ["ops", "ranges"] as const)
      if (n[k] != null && !Array.isArray(n[k])) W(`${p}.${k}`, `${{ ops: "作战线", ranges: "防御圈" }[k]}不是数组，打开时将被丢弃`);
    if (Array.isArray(n.ranges)) n.ranges.forEach((rg, j) => {
      if (!isObj(rg)) { W(`${p}.ranges[${j}]`, "防御圈成员不是对象，打开时将被剔除"); return; }
      checkText(`${p}.ranges[${j}]`, rg, ["名称"]);
      if (!(+(rg.km as number) > 0)) W(`${p}.ranges[${j}].km`, "防御圈需要正数半径 km，该圈不会绘制");
    });
    if (Array.isArray(n.ops)) n.ops.forEach((op, j) => checkOp(`${p}.ops[${j}]`, op));
    checkTimed(p, n);
  };
  const checkEdge = (p: string, e: Rec): void => {
    checkText(p, e, ["名称"]);
    const free = Array.isArray(e.pts) && (e.pts as unknown[]).length >= 2;   // 自由折线：pts 折线、无端点
    if (Array.isArray(e.pts) && (e.pts as unknown[]).length > 100000) F(`${p}.pts`, "折线点数过多（疑损坏或恶意档）");   // 逐帧遍历的嵌套数组同吃量级闸
    else if (free) checkPts(`${p}.pts`, e.pts as unknown[]);
    if (!free) for (const end of ["from", "to"]) if (!hasNode(String(e[end]))) W(`${p}.${end}`, `连线引用了不存在的地点「${String(e[end])}」`);
    if (overMag(e.widthM, RIVER_W_MAX)) W(`${p}.widthM`, `水面宽${WIDE}`);
    if (e.ws != null) {   // 逐点河宽：normalize 同判（随 pts 一起剔，对不上就删键、按整条河宽画）
      if (Array.isArray(e.ws) && (e.ws as unknown[]).length > 100000) F(`${p}.ws`, "逐点河宽过长（疑损坏或恶意档）");
      else if (!Array.isArray(e.ws) || !Array.isArray(e.pts) || (e.ws as unknown[]).length !== (e.pts as unknown[]).length || !(e.ws as unknown[]).every(v => isNum(v) && v > 0))
        W(`${p}.ws`, "逐点河宽与折线点数不符或有非正数，打开时忽略、按整条河宽画");
      else if ((e.ws as unknown[]).some(v => overMag(v, RIVER_W_MAX))) W(`${p}.ws`, `逐点河宽有几处${WIDE}`);
    }
    if (e.mz != null) {   // 逐点曲流强度：normalize 同判（随 pts 一起剔，对不上就删键、不画弯；值钳成 0..MZ_MAX 的整数）
      const z = e.mz as unknown[];
      if (Array.isArray(z) && z.length > 100000) F(`${p}.mz`, "逐点曲流强度过长（疑损坏或恶意档）");
      else if (!Array.isArray(z) || !Array.isArray(e.pts) || z.length !== (e.pts as unknown[]).length || !z.every(isNum))
        W(`${p}.mz`, "逐点曲流强度与折线点数不符或有非数，打开时忽略、不画弯");
      else if (!z.every(v => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MZ_MAX)) W(`${p}.mz`, `逐点曲流强度应是 0–${MZ_MAX} 的整数，打开时钳到范围内`);
    }
    if (!tget(EDGE_STYLE, String(e.type))) W(`${p}.type`, `未知连线类型「${String(e.type)}」`);
    refFaction(`${p}.faction`, e.faction);
    checkCertainty(p, e);
    checkTimed(p, e);
  };
  /** 部队（id 重复要看整张表，由 validateWorld 查） */
  const checkUnit = (p: string, u: Rec): void => {
    checkText(p, u, ["名称"]);
    // 负速度会让 unitLegs 的 need 变负、再被「need <= days」判成不超速——负的行军耗时无意义
    if (u.speed != null && !(isFinite(+(u.speed as number)) && +(u.speed as number) > 0))
      W(`${p}.speed`, `行军速度须为正数（现为 ${JSON.stringify(u.speed)}），耗时账将失准`);
    const uk = tget(LEGACY_KIND as Record<string, { to: string }>, String(u.kind));
    if (u.kind != null && !uk && !tget(ALL_KINDS, String(u.kind))) W(`${p}.kind`, `未知兵种「${String(u.kind)}」（移动方式按陆行处理）`);
    /* 兵力已是数值字段：非数值的旧文本照常打开，但要说清它会被 normalizeWorld 挪走（同上「会补齐/改写的」之级） */
    if (u.strength != null && String(u.strength).trim() && parseStrength(u.strength) == null)
      W(`${p}.strength`, `兵力「${String(u.strength).trim()}」不是数值，将移入「说明」`);
    /* 无远程投射能力的兵种带着火力半径：数据留着但一律不画（unitFireKm 判据），说一声免得写手以为图坏了 */
    const nk = tget(ALL_KINDS, uk ? uk.to : String(u.kind));
    if (nk && nk.noFire && (u.range != null || u.ranges != null))
      W(`${p}.range`, `「${nk.名}」无远程投射能力，火力圈不会绘制`);
    refFaction(`${p}.faction`, u.faction);
    if (u.org != null && typeof u.org !== "string") W(`${p}.org`, "上级不是文本，将被忽略");
    if (u.shape != null && u.shape !== "ci" && u.shape !== "tri" && u.shape !== "sq") W(`${p}.shape`, `未知记号形状「${String(u.shape)}」，按方块画`);
    for (const [k, 名] of [["full", "满编"], ["gearN", "装备数"], ["gearFull", "装备满编"]] as const) if (u[k] != null && parseStrength(u[k]) == null) W(`${p}.${k}`, `${名}不是正数，将被忽略`);
    if (u.gear != null && typeof u.gear !== "string") W(`${p}.gear`, "装备名不是文本，将被忽略");
    if (u.lead != null && u.lead !== "gear") W(`${p}.lead`, "认不得以哪个数为主，按人数算");
    if (u.color != null && !(typeof u.color === "string" && HEX6.test(u.color))) W(`${p}.color`, "部队颜色不是 #rrggbb，按派系色画");
    checkKm(p, u); checkRanges(p, u.ranges);
    if (u.ranges != null && !Array.isArray(u.ranges)) W(`${p}.ranges`, "火力圈不是数组，打开时将被丢弃");
    if (u.track != null && !Array.isArray(u.track)) W(`${p}.track`, "航点不是数组，将被清空");
    if (Array.isArray(u.track) && u.track.length > 100000) F(`${p}.track`, "航点数过多（疑损坏或恶意档）");   // 位置插值逐帧遍历航点
    else if (Array.isArray(u.track)) {
      const seen = new Set<number>();
      u.track.forEach((pt, j) => {
        if (isObj(pt) && timeOver(pt.t)) { W(`${p}.track[${j}]`, `航点的时刻${HUGE_T}，打开时将被剔除`); return; }
        if (!isObj(pt) || !isNum(pt.t) || !isNum(pt.lon) || !isNum(pt.lat)) { W(`${p}.track[${j}]`, "航点需要数字 t/lon/lat"); return; }
        checkPos(`${p}.track[${j}]`, pt); checkKm(`${p}.track[${j}]`, pt);
        // 同刻两点＝位置不唯一：显示取末一个、编辑也取末一个（已同源），但写手多半不是有意的
        if (seen.has(pt.t as number)) W(`${p}.track[${j}]`, `时刻 ${pt.t} 上有多个航点，只有最后一个生效`);
        else seen.add(pt.t as number);
        /* 航点上的上级与阵营：空串＝明写成没有，不算悬空 */
        if (typeof pt.faction === "string" && pt.faction) refFaction(`${p}.track[${j}].faction`, pt.faction);
        for (const k of Object.keys(TRACK_OK) as TrackKey[]) if (pt[k] != null && !(isNum(+(pt[k] as number)) && TRACK_OK[k](+(pt[k] as number))))
          W(`${p}.track[${j}].${k}`, `航点上的${TRACK_NAME[k]}不是合法的数（现为 ${JSON.stringify(pt[k])}），按没声明处理、沿用上一次`);
        for (const k of ["org", "faction"] as const) if (pt[k] != null && typeof pt[k] !== "string") W(`${p}.track[${j}].${k}`, `航点上的${k === "org" ? "上级" : "阵营"}不是文本，将被忽略`);
      });
    }
    checkTimed(p, u);
  };
  return { checkText, checkTimed, checkPos, refFaction, checkOp, checkFaction, checkNode, checkEdge, checkUnit };
}

/** 界面逐个提交的几类对象 */
export type ObjKind = "faction" | "node" | "edge" | "op" | "unit";
/** 一个对象自己的问题：与 validateWorld 同一组检查，只要文案、不带路径；引用按 w 里现有的查 */
export function objectIssues(w: World, kind: ObjKind, o: object, when: WhenText): string[] {
  const out: string[] = [], put: Report = (_path, msg) => { out.push(msg); };
  const c = objectChecks(put, put, id => w.factions.find(f => f.id === id) as Rec | undefined, id => w.nodes.some(n => n.id === id), w.meta.bbox || DEFAULT_BBOX, when);
  ({ faction: c.checkFaction, node: c.checkNode, edge: c.checkEdge, op: c.checkOp, unit: c.checkUnit })[kind]("", o as Rec);
  return out;
}

/** 校验一份外部 JSON 是否能作为世界打开；不修改入参。 */
export function validateWorld(w: unknown): ValidateResult {
  const fatal: Issue[] = [], warnings: Issue[] = [];
  let fOver = 0, wOver = 0;
  const F = (path: string, msg: string) => { fatal.length < MAX_ISSUES ? fatal.push({ path, msg }) : fOver++; };
  const W = (path: string, msg: string) => { warnings.length < MAX_ISSUES ? warnings.push({ path, msg }) : wOver++; };

  if (!isObj(w)) {
    F("", "不是有效的世界对象（应为 JSON 对象）");
    return { ok: false, fatal, warnings };
  }
  const o = w as Record<string, unknown>;

  /* —— 旧版导入门槛：meta 存在、nodes 是数组 —— */
  if (!o.meta) F("meta", "缺少 meta（不是舆图存档？）");
  else if (!isObj(o.meta)) W("meta", "meta 不是对象，打开时将被重置为空");
  if (!("nodes" in o)) F("nodes", "缺少 nodes 数组（不是舆图存档？）");
  else if (!Array.isArray(o.nodes)) F("nodes", "nodes 不是数组");

  /* —— 数组字段成员必须是对象（否则打开即崩=fatal）；字段本身非数组则会被清空补齐=warning —— */
  const listFields = ["factions", "nodes", "edges", "decor", "terrainOverrides", "heightOverrides", "upliftOverrides", "upliftDraft", "units", "events", "assets", "ops"];
  /* 涂改上限 400 万（2026-08 审查修正，原 30 万）：闸的前提是「正常世界远够不到」，而编辑器
     自身已够得到——140km 战术图 196 万格、20km 笔刷一 dab ≈3.1 万条，重涂几分钟即破 30 万，
     导出的图再导入反被自己的闸拒掉（能保存出的档必须能再导入）。400 万＝格数上限 260 万 ×
     时段层余量，仍远低于恶意档量级。 */
  for (const k of listFields) {
    const v = o[k];
    if (v == null) continue;
    if (!Array.isArray(v)) {
      if (k !== "nodes" && k !== "events") W(k, `${k} 不是数组，打开时其内容将被丢弃`);
      continue;
    }
    // 量级闸：超大数组=损坏/恶意分享档（正常世界远够不到），拒开以免 validate/normalize/建网格冻结或 OOM
    if (v.length > worldCap(k)) { F(k, `${k} 含 ${v.length} 项，超出可处理上限（疑损坏或恶意档）`); continue; }
    v.forEach((m, i) => { if (!isObj(m)) F(`${k}[${i}]`, "成员不是对象"); });
  }
  if (fatal.length || fOver) {             // 结构已坏：细则检查建立在成员是对象的前提上
    if (fOver) fatal.push({ path: "", msg: `……另有 ${fOver} 条致命问题从略` });
    return { ok: false, fatal, warnings };
  }

  const meta = isObj(o.meta) ? o.meta : {};

  /* —— meta —— */
  if (meta.worldModel != null && meta.worldModel !== "sphere" && meta.worldModel !== "flat")
    W("meta.worldModel", `未知世界模型 ${JSON.stringify(meta.worldModel)}（按球面处理）`);
  if (meta.terrain && !tget(TERRAIN_MODES, String(meta.terrain)))
    W("meta.terrain", `未知地形初稿 ${JSON.stringify(meta.terrain)}（可能出自更新的版本），按示例大陆处理`);
  if (meta.terrain === "auto" && meta.genVer != null && meta.genVer !== 1 && meta.genVer !== 2)
    W("meta.genVer", `未知生成器版本 ${JSON.stringify(meta.genVer)}（可能出自更新的版本），按第一版生成，地形与原图不同`);
  if (meta.climate != null && !tget(CLIMATE, meta.climate as string))
    W("meta.climate", `未知气候档 ${JSON.stringify(meta.climate)}（按未设定处理：出厂配色与雪线、无林线、不随纬度）`);
  if (meta.erode != null && !tget(ERODE_MODES, meta.erode as string))
    W("meta.erode", `未知侵蚀计算档 ${JSON.stringify(meta.erode)}（按「自动」处理）`);
  if (meta.erodeVer != null && meta.erodeVer !== ERODE_STAMP)
    W("meta.erodeVer", `未知侵蚀版本 ${JSON.stringify(meta.erodeVer)}（按没有这一项的旧图处理）`);
  if (meta.marchVer != null && !marchKnown(meta.marchVer))
    W("meta.marchVer", `未知行程账版本 ${JSON.stringify(meta.marchVer)}（按没有这一项的旧图处理）`);
  if (meta.exag != null && !(isNum(meta.exag) && meta.exag >= EXAG_RANGE[0] && meta.exag <= EXAG_RANGE[1]))
    W("meta.exag", `晕渲夸张须在 ${EXAG_RANGE[0]}–${EXAG_RANGE[1]} 之间（现为 ${JSON.stringify(meta.exag)}），按「自动」处理`);
  if (meta.lonRef != null && !lonRefOf(meta as Meta))
    W("meta.lonRef", "经度换算无效（中心经度须在 ±360° 内、压缩比在 0.087–1 之间），读数与导入按图上经度处理");
  if (meta.span != null && !spanOk(meta.span))
    W("meta.span", [meta.span].flat().some(timeOver) ? `时间轴的起止${HUGE_T}，打开时将被丢弃，范围按内容定` : `时间轴的起止须是两个数、起早于止（现为 ${JSON.stringify(meta.span)}），打开时将被丢弃，范围按内容定`);
  if (meta.bbox != null) {
    const b = meta.bbox as Record<string, unknown>;
    if (!isObj(b) || !isNum(b.lonMin) || !isNum(b.lonMax) || !isNum(b.latMin) || !isNum(b.latMax)
      || b.lonMin >= b.lonMax || b.latMin >= b.latMax)
      W("meta.bbox", "范围无效（需 lonMin<lonMax、latMin<latMax 的数字），将按默认范围处理");
    /* 跨度上界＝球面合法值（360/170）的 10 倍宽容：平面世界的「度」是自由标尺（kmPerDeg 自定），
       跨度合法域天然大于球面，收紧到 360/170 会误拒合法平面档；量级项防天文坐标（浮点在
       1e300 处格心精度归零＝渲染乱码）。 */
    else if (b.lonMax - b.lonMin > 3600 || b.latMax - b.latMin > 1700
      || [b.lonMin, b.lonMax, b.latMin, b.latMax].some(v => overMag(v, COORD_ABS)))
      F("meta.bbox", "范围跨度或坐标量级过大，无法生成地形网格（疑损坏或恶意档）");
  }
  const bb = meta.bbox as Record<string, unknown> | null;   // 涂域行程编码的解码网格按它算；无效＝按默认范围（同消费端）
  const bbox: BBox = bb && isObj(bb) && isNum(bb.lonMin) && isNum(bb.lonMax) && isNum(bb.latMin) && isNum(bb.latMax)
    && (bb.lonMin as number) < (bb.lonMax as number) && (bb.latMin as number) < (bb.latMax as number)
    ? { lonMin: bb.lonMin as number, lonMax: bb.lonMax as number, latMin: bb.latMin as number, latMax: bb.latMax as number } : DEFAULT_BBOX;
  // 物理标定须为正数（normalizeWorld 对无效值剔键回默认，此处仅提示写手——负半径=负距离）
  for (const k of ["planetRadiusKm", "kmPerDeg", "elevUnitM"] as const) {
    const v = meta[k];
    if (v != null && !(isFinite(+(v as number)) && +(v as number) > 0))
      W(`meta.${k}`, `须为正数（现为 ${JSON.stringify(v)}），将按默认值处理`);
  }
  for (const [k, 名, [lo, hi]] of [["planetRadiusKm", "星球半径", WORLD_RADIUS_KM], ["kmPerDeg", "每度里程", WORLD_KM_PER_DEG]] as const) {
    const v = +(meta[k] as number);
    if (v > 0 && isFinite(v) && (v < lo || v > hi)) W(`meta.${k}`, `${名}须在 ${lo}–${hi} km 之间（现为 ${JSON.stringify(meta[k])}），按 ${v < lo ? lo : hi} km 计`);
  }

  for (const [k, 名] of [["battleYear", "战役年份"], ["tacSpan", "时间轴范围"]] as const) if ([meta[k]].flat().some(timeOver)) W(`meta.${k}`, `${名}${HUGE_T}，打开时将被丢弃`);
  if (meta.phases != null && !Array.isArray(meta.phases)) W("meta.phases", "相位不是数组，打开时将被丢弃");
  else ((meta.phases as unknown[]) || []).forEach((q, i) => {
    const p = `meta.phases[${i}]`, t = isObj(q) ? q.t : null;
    if (timeOver(t)) W(p, `相位的时刻${HUGE_T}，打开时将被剔除`);
    else if (!isFinite(phaseT(q))) W(p, "相位需要数字时刻 t，打开时将被剔除");
    else if (typeof t === "string") W(`${p}.t`, `相位的时刻存成了文本（现为 ${JSON.stringify(t)}），打开时转成数`);
  });

  if (meta.waters != null && !Array.isArray(meta.waters)) W("meta.waters", "记着的水不是数组，打开时将被丢弃");
  else ((meta.waters as unknown[]) || []).forEach((q, i) => {
    const p = `meta.waters[${i}]`;
    if (!isObj(q) || !isNum(q.lon) || !isNum(q.lat)) { W(p, "没有数字的经纬度，认不出是哪片水，打开时将被剔除"); return; }
    if (POS_KEYS.some(k => overMag(q[k], COORD_ABS))) W(p, FAR);
    if (q.名称 != null && typeof q.名称 !== "string") W(`${p}.名称`, `名称不是文本（现为 ${JSON.stringify(q.名称)}），打开时${typeof q.名称 === "number" ? "转成文本" : "将被丢弃"}`);
    if (q.kind != null && q.kind !== "sea" && q.kind !== "lake") W(`${p}.kind`, `只认 "sea" 与 "lake"（现为 ${JSON.stringify(q.kind)}），将按没写处理`);
  });

  if (o.terrainSnap != null && !snapOk(o.terrainSnap)) {
    if (meta.terrain === "snapshot") F("terrainSnap", "地形底稿的数据坏了，读不出来：照开就是一整幅平原");
    else W("terrainSnap", "地形底稿的数据坏了（这张图没有用它，按没有处理）");
  } else if (o.terrainSnap != null && !snapRivOk(o.terrainSnap, gridGeom(meta as Meta)))
    W("terrainSnap.riv", "母图快照里的河道数据不合理（顶点隔得太远、格边太小或谷坡太平），这些河道不刻进地形");

  const factionById = new Map<string, Rec>(), nodeIds = new Set<string>();
  const { checkText, checkTimed, checkPos, refFaction, checkOp, checkFaction, checkNode, checkEdge, checkUnit } = objectChecks(F, W, id => factionById.get(id), id => nodeIds.has(id), bbox, String);

  /* —— 派系 —— */
  const terrRefs: [string, string[]][] = [];
  const factions = Array.isArray(o.factions) ? (o.factions as Rec[]) : [];
  for (const f of factions) if (typeof f.id === "string" && f.id && !factionById.has(f.id)) factionById.set(f.id, f);   // 先认全 id：宗主可以排在后面
  factions.forEach((f, i) => {
    const p = `factions[${i}]`;
    if (typeof f.id !== "string" || !f.id) W(p, `派系${label(f)}缺 id，涂域/归属将无法关联`);
    else if (factionById.get(f.id) !== f) W(p, `派系 id「${f.id}」重复`);
    checkFaction(p, f);
    if (Array.isArray(f.territory)) terrRefs.push([`${p}.territory`, idsIn(f.territory)]);
  });
  /* —— 地点 —— */
  (Array.isArray(o.nodes) ? (o.nodes as Rec[]) : []).forEach((n, i) => {
    const p = `nodes[${i}]`;
    if (typeof n.id !== "string" || !n.id) W(p, `地点${label(n)}缺 id，连线/事件将无法引用它`);
    else if (nodeIds.has(n.id)) W(p, `地点 id「${n.id}」重复`);
    else nodeIds.add(n.id);
    checkNode(p, n);
  });
  for (const [p, ids] of terrRefs) for (const id of ids) if (!nodeIds.has(id)) W(p, `范围地点表引用了不存在的地点「${id}」`);

  /* —— 连线 —— */
  (Array.isArray(o.edges) ? (o.edges as Rec[]) : []).forEach((e, i) => checkEdge(`edges[${i}]`, e));

  /* —— 布景 / 地形涂改 —— */
  const assetIds = new Set((Array.isArray(o.assets) ? o.assets as { id?: unknown }[] : []).map(a => String(a && a.id)));
  (Array.isArray(o.assets) ? (o.assets as Record<string, unknown>[]) : []).forEach((a, i) => {
    if (typeof a.src === "string" && a.src && !embeddedSrc(a.src))   // 渲染端与印章列表同判（util.embeddedSrc）：外链不请求不绘制
      W(`assets[${i}].src`, "印章资产不是内嵌数据（data:/blob:），将不显示");
  });
  const decorIds = new Set<string>();
  (Array.isArray(o.decor) ? (o.decor as Record<string, unknown>[]) : []).forEach((d, i) => {
    if (typeof d.kind !== "string") { W(`decor[${i}].kind`, `布景印章不是文本（现为 ${JSON.stringify(d.kind) ?? "空"}），打开时将被剔除`); return; }
    const k = d.kind;
    if (typeof d.id === "string" && d.id) { if (decorIds.has(d.id)) W(`decor[${i}]`, `布景 id「${d.id}」重复`); else decorIds.add(d.id); }
    if (k.startsWith("img:")) { if (!assetIds.has(k.slice(4))) W(`decor[${i}].kind`, `自定义印章缺资产「${k}」`); }   // 悬空引用
    else if (!tget(DECOR, k)) W(`decor[${i}].kind`, `未知布景印章「${k}」`);
    checkPos(`decor[${i}]`, d);
    checkTimed(`decor[${i}]`, d);
  });
  (Array.isArray(o.terrainOverrides) ? (o.terrainOverrides as Record<string, unknown>[]) : []).forEach((t, i) => {
    const p = `terrainOverrides[${i}]`;
    if (t.t && typeof t.t !== "string") W(`${p}.t`, `地形不是文本（现为 ${JSON.stringify(t.t)}），该项打开时将被剔除`);
    else if (!isValidTerrain(String(t.t))) W(`${p}.t`, `未知地形「${String(t.t)}」`);
    if (!isNum(t.lon) || !isNum(t.lat)) W(p, "涂改块经纬度无效");
    checkTimed(p, t);
  });
  const unitM = isNum(meta.elevUnitM) && (meta.elevUnitM as number) > 0 ? (meta.elevUnitM as number) : elevUnitM(undefined);   // 无效标定按缺省（同 normalize 剔键）
  (Array.isArray(o.heightOverrides) ? (o.heightOverrides as Record<string, unknown>[]) : []).forEach((h, i) => {
    const p = `heightOverrides[${i}]`;   // 同 terrainOverrides 之规；应用端对非数字自会跳过，这里仅提示写手
    if (!isNum(h.lon) || !isNum(h.lat) || !isNum(h.dh)) W(p, "高程涂改需要数字 lon/lat/dh，该项不生效");
    else if (Math.abs(h.dh as number) * unitM > DH_MAX_M) W(`${p}.dh`, `高程涂改幅度超出 ±${DH_MAX_M / 1000} km，按 ±${DH_MAX_M / 1000} km 计`);
    checkTimed(p, h);
  });
  for (const key of ["upliftOverrides", "upliftDraft"]) (Array.isArray(o[key]) ? (o[key] as Record<string, unknown>[]) : []).forEach((u, i) => {
    const p = `${key}[${i}]`;   // 读端（core/elev.upliftCells）同判：坏项跳过、超限钳边；没应用的草稿同一形状
    const pk = isNum(u.peakM) && (u.peakM as number) > 0, fl = isNum(u.floorM);
    if (!isNum(u.lon) || !isNum(u.lat) || pk === fl) W(p, "画抬升需要数字 lon/lat，以及正的 peakM 或数字 floorM 两者之一，该项不生效");
    else if (pk && (u.peakM as number) > DH_MAX_M) W(`${p}.peakM`, `目标峰高超出 ${DH_MAX_M / 1000} km，按 ${DH_MAX_M / 1000} km 计`);
    else if (fl && Math.abs(u.floorM as number) > DH_MAX_M) W(`${p}.floorM`, `目标盆底超出 ±${DH_MAX_M / 1000} km，按 ±${DH_MAX_M / 1000} km 计`);
    checkTimed(p, u);
  });
  if (Array.isArray(o.upliftOverrides) && o.upliftOverrides.length && !upliftOn(meta as Meta))
    W("upliftOverrides", "画抬升只在第二版生成器的战略图上生效，这张图上不显示");

  /* —— 手动档下侵蚀看到的涂改（三轴数组；量级闸同各自的顶层数组，成员由 normalize 剔非对象）—— */
  const bo = o.baseOverrides;
  if (bo != null) {
    if (!isObj(bo)) W("baseOverrides", "侵蚀看到的涂改不是对象，打开时将被丢弃");
    else for (const [k, top] of [["terrain", "terrainOverrides"], ["height", "heightOverrides"], ["uplift", "upliftOverrides"]] as const) {
      const a = bo[k];
      if (a == null) continue;
      if (!Array.isArray(a)) W(`baseOverrides.${k}`, "不是数组，打开时这一轴按现状处理");
      else if (a.length > worldCap(top)) F(`baseOverrides.${k}`, `含 ${a.length} 项，超出可处理上限（疑损坏或恶意档）`);
      else {
        const bad = a.filter(m => isObj(m) && ((k === "terrain" && m.t && typeof m.t !== "string") || timeOver(m.since) || timeOver(m.until))).length;
        if (bad) W(`baseOverrides.${k}`, `有 ${bad} 项的地形不是文本或时刻${HUGE_T}，打开时剔除或钳到边上`);
      }
    }
  }

  /* —— 涂改一共要往网格上盖多少格：条数过得了闸、每条却都盖满整幅的，几百条就能把页面卡死 —— */
  const G = gridGeom(meta as Meta), one = G.step * 1.001;
  let laid = 0;
  for (const list of [o.terrainOverrides, o.heightOverrides, o.upliftOverrides, o.upliftDraft, ...(isObj(bo) ? [bo.terrain, bo.height, bo.uplift] : [])]) for (const m of Array.isArray(list) ? list : []) {
    if (!isObj(m) || !(+(m.step as number) > one)) { laid++; continue; }
    const q = stampRect(m as unknown as Parameters<typeof stampRect>[0], G);
    if (q) laid += (q.r1 - q.r0 + 1) * (q.c1 - q.c0 + 1);
  }
  if (laid > STAMP_CELLS_MAX) F("terrainOverrides", `地形涂改叠起来要盖 ${(laid / 1e8).toFixed(1)} 亿格，超出可处理上限（疑损坏或恶意档）`);

  /* —— 生成河的删改记录（格号；normalize 剔非整数、升序去重）—— */
  const off = o.genRiverOff;
  if (off != null) {
    if (!Array.isArray(off)) W("genRiverOff", "生成河的删改记录不是数组，打开时将被丢弃");
    else if (off.length > worldCap("genRiverOff")) F("genRiverOff", `生成河的删改记录含 ${off.length} 项，超出可处理上限（疑损坏或恶意档）`);
    else if (!off.every(x => Number.isInteger(x) && (x as number) >= 0)) W("genRiverOff", "生成河的删改记录含不是格号的值，打开时剔除");
  }

  /* —— 气候分区（战略图专有；每档一份 runs，形状同涂域层）—— */
  const cz = o.climateZones;
  if (cz != null && !Array.isArray(cz)) W("climateZones", "气候分区不是数组，打开时将被丢弃");
  else if (Array.isArray(cz)) {
    if (cz.length > worldCap("climateZones")) F("climateZones", `气候分区含 ${cz.length} 层，超出可处理上限（疑损坏或恶意档）`);
    else if (meta.mapKind === "tactical" && cz.length) W("climateZones", "战术图不用气候分区（继承母图在战场中心处那一档），该键不生效");
    cz.slice(0, worldCap("climateZones")).forEach((L, k) => {
      const p = `climateZones[${k}]`;
      if (!isObj(L)) { W(p, "气候分区成员不是对象，打开时将被剔除"); return; }
      if (!tget(CLIMATE, L.climate as string)) W(`${p}.climate`, `未知气候档 ${JSON.stringify(L.climate)}，该层不生效`);
      const R = L.runs as { pd?: unknown; d?: unknown } | null | undefined;
      if (!(R != null && typeof R === "object" && +(R.pd as number) > 0 && Array.isArray(R.d) && (R.d as unknown[]).length % 3 === 0))
        W(`${p}.runs`, "气候分区行程编码形状无效（pd>0 且 d 为三元组数组），该层将按空处理");
      else if ((R.d as unknown[]).length > 12000000) F(`${p}.runs`, "气候分区行程编码过大（疑损坏或恶意档）");
      else if (!runsDims(R as PaintRuns, bbox)) F(`${p}.runs`, `气候分区行程编码的格边 pd 把图幅切成超过 ${MAX_RUN_DIM} 格（疑损坏或恶意档）`);
    });
  }

  /* —— 旧版事件表（打开时迁成事件点）：箭头成员不是对象的，迁移时丢弃 —— */
  (Array.isArray(o.events) ? (o.events as Record<string, unknown>[]) : []).forEach((ev, i) => {
    checkText(`events[${i}]`, ev, ["名称", "result"]);
    if (Array.isArray(ev.arrows)) ev.arrows.forEach((a, j) => {
      if (isObj(a)) checkText(`events[${i}].arrows[${j}]`, a, ["label"]); else W(`events[${i}].arrows[${j}]`, "箭头成员不是对象，迁移时将被丢弃");
    });
  });

  /* —— 部队（战术图） —— */
  const unitIds = new Set<string>();
  (Array.isArray(o.units) ? (o.units as Record<string, unknown>[]) : []).forEach((u, i) => {
    const p = `units[${i}]`;
    if (typeof u.id === "string" && u.id) { if (unitIds.has(u.id)) W(p, `部队 id「${u.id}」重复`); else unitIds.add(u.id); }
    checkUnit(p, u);
  });

  if (Array.isArray(o.ops)) (o.ops as unknown[]).forEach((op, j) => checkOp(`ops[${j}]`, op));

  if (fOver) fatal.push({ path: "", msg: `……另有 ${fOver} 条致命问题从略` });
  if (wOver) warnings.push({ path: "", msg: `……另有 ${wOver} 条提示从略` });
  return { ok: fatal.length === 0, fatal, warnings };
}

/** 问题清单 → 多行文本（导入对话框/控制台用） */
export function formatIssues(list: Issue[]): string {
  return list.map(i => (i.path ? `${i.path}：${i.msg}` : i.msg)).join("\n");
}
