/* 世界数据的规范化与构造（自 v0.14 index.html 原样迁移，黄金基准平价锁定）。
   normalizeWorld 是"单点迁移"哲学的载体：外部导入/旧存档缺什么补什么、旧字段就地升级，
   改这里的任何分支都是行为变更——旧档打开后的内容会跟着变，先想兼容。 */
import { ALL_KINDS, ARR_L, ARR_W, LEGACY_KIND, LEGACY_TYPE, ERODE_STAMP, EVENT_TYPES, MARK_PX, MARK_SHAPES, MZ_MAX, OP_W, UNIT_KINDS } from "./constants.ts";
import { autoGridN, gridGeom, segInGrid, turnCol, wrapsRound } from "./grid.ts";
import { gen2Params, gen2Rivers, isGen2, type GenRiver } from "./gen2.ts";
import { MARCH_STAMP, marchKnown, parseStrength } from "./units.ts";
import { phasesOf, spanOk, timeOver, TIME_MAX } from "./time.ts";
import { HEX6, hexRGB, noText, overMag, tget } from "./util.ts";
import { DEFAULT_BBOX, type BBox, type CalendarCfg, type Climate, type Edge, type GenStyle, type Meta, type TerrainMode, type World, type WorldModel } from "./types.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- 入参是任意外部 JSON，宽松索引即语义 */

/** 存档里的坐标（度）与公里量最大认到这里：再大的数，叠加层按格、按像素数过去的循环停不下来。坐标与平面图幅同一条线；
    公里量盖得住建得出来的最大的图（3600° × 每度 10 万 km） */
export const COORD_ABS = 1e6, KM_ABS = 1e9;
/** 水面宽（米）的上限：生成器在建得出来的最大的图上画的河有一万多公里宽，逐点宽在河口再加倍，都要在线内——钳到它们，存档每次打开都会被改 */
export const RIVER_W_MAX = 1e8;
/** 过量级闸的键：对象的位置，与地点、部队、航点上的公里量（core/validate 同读，报的与钳的是同一批；圈的 km 另点名） */
export const POS_KEYS = ["lon", "lat"] as const, KM_KEYS = ["radiusKm", "range", "vision", "radar", "frontKm", "depthKm"] as const;

/** 数据规范化：缺字段补齐 + 旧格式就地迁移（与旧实现一致：原地修改并返回同一对象）。
    另附防御性过滤（净新，合法世界零影响）：剔除各数组里非对象/畸形的成员——
    validate 会放行这些为 warning，但 normalize/渲染前提是「成员皆对象」，
    加载他人分享的坏档若不过滤则开图即崩（且旧档迁移/撤销恢复不经 validate）。 */
export function normalizeWorld(w: unknown): World {
  let o: any = w;
  if (!o || typeof o !== "object") o = {};
  if (!o.meta || typeof o.meta !== "object") o.meta = {};
  // 防御过滤只剔「非对象成员」——这类成员会让 activeAt/sort/渲染对 null 求属性直接崩；
  // 有值但字段不全的成员保留（渲染得 NaN 但不崩，且与旧 normalize 不删任何成员的行为最接近）。
  const isRec = (m: any) => !!m && typeof m === "object" && !Array.isArray(m);
  ["factions", "nodes", "edges", "decor", "terrainOverrides", "units"].forEach(k => {
    o[k] = Array.isArray(o[k]) ? o[k].filter(isRec) : [];
  });
  /* 当文本用的键（名称要取短写、搜索要转小写）：数字转成文本，别的类型删键——留着就每帧抛，且说不出是哪个对象 */
  const text = (m: any, keys: readonly string[]): void => {
    for (const k of keys) if (m[k] != null && typeof m[k] !== "string") { if (typeof m[k] === "number") m[k] = String(m[k]); else delete m[k]; }
  };
  const okTerr = (m: any): boolean => !m.t || typeof m.t === "string";   // 地貌涂改的 t 要拆串；没写的照旧读作平原
  o.terrainOverrides = o.terrainOverrides.filter(okTerr);
  /** 没有 id 的按次序补一个（同一份档每次打开都一样）；uniq＝写重了的，后一个也另给 */
  const giveIds = (list: any[], pre: string, uniq = false): void => {
    const used = new Set(list.map(d => d.id)), seen = new Set();
    let floor = 0;   // 只进不退：从次序 i 到它之前的号都已占用，往后的不必再从头找
    list.forEach((d, i) => {
      text(d, ["id"]);
      if (d.id && !(uniq && seen.has(d.id))) { seen.add(d.id); return; }
      let k = Math.max(i, floor); while (used.has(pre + k)) k++;
      d.id = pre + k; used.add(d.id); floor = k + 1;
    });
  };
  /* 布景的形状与散布都从 kind、id 的字符取：没有印章的画不出，剔除 */
  o.decor = o.decor.filter((d: any) => typeof d.kind === "string");
  giveIds(o.decor, "d_m");
  /* 嵌套集合的形状守卫（2026-08-31 审查）：顶层数组早有此门，嵌套的没有——消费端却一律直接
     .filter/.map/.forEach（paintLayersAt / drawFactions 的 territory / drawRanges），一个字符串
     就让每帧抛异常、红条常驻，且帧循环每帧重新踩进同一份坏数据＝无法局部恢复。
     删键＝按「这一项没有」处理，是所有消费端都已支持的形状。 */
  const dropIfNotArray = (m: any, keys: readonly string[]): void => {
    for (const k of keys) if (m[k] != null && !Array.isArray(m[k])) delete m[k];
  };
  // meta.bbox 防御：形状/序无效（非对象、含非有限数、min≥max）则剔键——消费方一律 `bbox || 默认`，
  // 键在而值坏会 NaN 网格；剔键才真正「按默认范围处理」（validate 的 warning 文案以此为实）。
  const bb = o.meta.bbox, num = (x: any) => typeof x === "number" && isFinite(x);
  if (bb != null && !(isRec(bb) && num(bb.lonMin) && num(bb.lonMax) && num(bb.latMin) && num(bb.latMax)
    && bb.lonMin < bb.lonMax && bb.latMin < bb.latMax)) delete o.meta.bbox;
  // 物理标定同规（2026-08 审查）：半径/每度里程/高程标定非有限或 ≤0 剔键回默认——负值会产出负距离与倒置的高程，
  // 消费端 `+(x) || 10000` 的兜底只挡 0/NaN、挡不住负数与 Infinity。合法档零影响。
  for (const k of ["planetRadiusKm", "kmPerDeg", "elevUnitM"]) {
    const v = o.meta[k];
    if (v != null && !(isFinite(+v) && +v > 0)) delete o.meta[k];
  }
  // 侵蚀的版本章只收认得的值：别的删键＝按没盖章的旧图处理
  if (o.meta.erodeVer != null && o.meta.erodeVer !== ERODE_STAMP) delete o.meta.erodeVer;
  if (o.meta.marchVer != null && !marchKnown(o.meta.marchVer)) delete o.meta.marchVer;   // 行程账的版本章同理
  // 半径与每度里程再钳进新建面板的值域：每度里程极小时按公里定的模糊半径有几亿格，极大时公里网有几亿条线
  for (const [k, [lo, hi]] of [["planetRadiusKm", WORLD_RADIUS_KM], ["kmPerDeg", WORLD_KM_PER_DEG]] as const) {
    const v = o.meta[k];
    if (v != null && !(+v >= lo && +v <= hi)) o.meta[k] = cl(+v, lo, hi);
  }
  const capAbs = (v: unknown, cap: number): number => Math.max(-cap, Math.min(cap, +(v as number)));
  const capKeys = (m: any, keys: readonly string[], cap: number): void => { for (const k of keys) if (overMag(m[k], cap)) m[k] = capAbs(m[k], cap); };
  /* 时段钳到边上：意思不变（自古就有、一直都在） */
  const capSpans = (arr: unknown): void => { if (Array.isArray(arr)) for (const m of arr) if (isRec(m)) capKeys(m, ["since", "until"], TIME_MAX); };
  const capPts = (q: any): [number, number] => [capAbs(q[0], COORD_ABS), capAbs(q[1], COORD_ABS)];
  // heightOverrides / upliftOverrides 保持「缺键不落盘」（旧档形状不变）：仅当存在时清理，非数组则删键
  for (const k of ["heightOverrides", "upliftOverrides", "upliftDraft"]) if (o[k] != null) {
    if (Array.isArray(o[k])) o[k] = o[k].filter(isRec);
    else delete o[k];
  }
  // baseOverrides（手动档下侵蚀看到的涂改）：非对象删键；三轴各自非数组删轴（＝那一轴按现状）、剔非对象成员
  if (o.baseOverrides != null) {
    if (!isRec(o.baseOverrides)) delete o.baseOverrides;
    else for (const k of ["terrain", "height", "uplift"]) {
      const a = o.baseOverrides[k];
      if (a == null) continue;
      if (Array.isArray(a)) o.baseOverrides[k] = a.filter(k === "terrain" ? (m: any) => isRec(m) && okTerr(m) : isRec); else delete o.baseOverrides[k];
    }
  }
  for (const a of [o.factions, o.nodes, o.edges, o.decor, o.units, o.ops, o.terrainOverrides, o.heightOverrides, o.upliftOverrides, o.upliftDraft, ...Object.values(o.baseOverrides || {})]) capSpans(a);
  for (const d of o.decor) capKeys(d, POS_KEYS, COORD_ABS);
  /* 别的时刻量级离谱就当没写：钳到边上的话，时间轴会被它拉到天边 */
  if (timeOver(o.meta.battleYear)) delete o.meta.battleYear;
  if (o.meta.phases != null) {
    o.meta.phases = phasesOf(o.meta);
    for (const p of o.meta.phases) text(p, ["名称"]);
    if (!o.meta.phases.length) delete o.meta.phases;
  }
  if (o.meta.waters != null) {   // 记着的水：没有落点的认不出是哪一片，海湖只认两个词
    const ws = (Array.isArray(o.meta.waters) ? o.meta.waters : []).filter((q: any) => isRec(q) && isFinite(q.lon) && isFinite(q.lat) && q.lon != null && q.lat != null);
    for (const q of ws) { capKeys(q, POS_KEYS, COORD_ABS); q.lon = +q.lon; q.lat = +q.lat; text(q, ["名称"]); if (q.kind !== "sea" && q.kind !== "lake") delete q.kind; }
    if (ws.length) o.meta.waters = ws; else delete o.meta.waters;
  }
  // climateZones（气候分区）同「缺键不落盘」：非数组删键、剔非对象成员（档名与 runs 的坏值由解码端跳过）
  if (o.climateZones != null) {
    if (Array.isArray(o.climateZones)) o.climateZones = o.climateZones.filter(isRec);
    if (!Array.isArray(o.climateZones) || !o.climateZones.length) delete o.climateZones;
  }
  if (o.terrainSnap != null && !isRec(o.terrainSnap)) delete o.terrainSnap;   // 撤销栈按对象引用记快照，数与文本会让它抛错、图打不开
  // assets（自定义印章资产）同「缺键不落盘」：保 {id,src} 合法记录，空/非数组删键
  if (o.assets != null) {
    o.assets = Array.isArray(o.assets) ? o.assets.filter((a: any) => isRec(a) && a.id && typeof a.src === "string") : null;
    if (!Array.isArray(o.assets) || !o.assets.length) delete o.assets;
  }
  // v0.14 部队（战术图兵棋）：航点数组补齐、剔除非对象航点（防 sort 对 null 崩）、按日戳排序
  o.units.forEach((u: any) => {
    dropIfNotArray(u, ["ranges"]);
    text(u, ["名称"]);
    u.track = Array.isArray(u.track) ? u.track.filter((q: any) => isRec(q) && !timeOver(q.t)) : [];
    capKeys(u, KM_KEYS, KM_ABS);
    if (u.ranges) for (const r of u.ranges) if (isRec(r)) capKeys(r, ["km"], KM_ABS);
    for (const q of u.track) { capKeys(q, POS_KEYS, COORD_ABS); capKeys(q, KM_KEYS, KM_ABS); }
    u.track.sort((a: any, b: any) => a.t - b.t);
    /* 旧兵种键就地升级（2026-07-30 整表换代，同上面 LEGACY_TYPE 之例）：旧速度/军种与新键不同者
       落成显式 speed/arm——否则旧档的行军里程账会因换表凭空变快变慢。 */
    const lg = tget(LEGACY_KIND, u.kind);
    if (lg) {
      if (!(+u.speed > 0) && lg.v !== UNIT_KINDS[lg.to].v) u.speed = lg.v;
      if (!u.arm) u.arm = lg.arm;
      u.kind = lg.to;
    }
    if (!u.arm) u.arm = (tget(ALL_KINDS, u.kind) || {}).arm || "land";
    if (u.org != null) { const o = typeof u.org === "string" ? u.org.trim() : ""; if (o) u.org = o; else delete u.org; }   // 上级只收非空文本
    for (const q of u.track) for (const k of ["org", "faction"] as const)   // 航点上的上级与阵营只收文本（空串＝明写成没有，留着）
      if (q[k] != null) { if (typeof q[k] === "string") q[k] = q[k].trim(); else delete q[k]; }
    /* 记号三键缺省不落盘：方块是缺省形状、满编只收正数、颜色只收 #rrggbb；认不得的删键＝按缺省画 */
    if (u.shape != null && u.shape !== "ci" && u.shape !== "tri") delete u.shape;
    for (const k of ["full", "gearN", "gearFull"] as const) if (u[k] != null) { const v = parseStrength(u[k]); if (v != null) u[k] = v; else delete u[k]; }
    /* 装备名只收非空文本；以谁为主只认「gear」 */
    if (u.gear != null) { const g = typeof u.gear === "string" ? u.gear.trim() : ""; if (g) u.gear = g; else delete u.gear; }
    if (u.lead != null && u.lead !== "gear") delete u.lead;
    if (u.color != null && !(typeof u.color === "string" && HEX6.test(u.color))) delete u.color;
    for (const q of u.track) for (const [k, r] of [["arrL", ARR_L], ["arrW", ARR_W]] as const) if (q[k] != null) {
      const v = +q[k];
      if (v > 0 && isFinite(v)) q[k] = Math.min(r[1], Math.max(r[0], v)); else delete q[k];
    }
    /* 兵力归一为「人」数值（2026-07-30）：旧的自由文本多是史料注记（「号称二十万（实数无定论）」
       「中军·大将旗」），换成数值字段不能把它们凭空丢掉——挪进「说明」保住内容再删键。 */
    const sv = parseStrength(u.strength);
    if (sv != null) u.strength = sv;
    else {
      const raw = u.strength == null ? "" : String(u.strength).trim();
      if (raw) u.note = (typeof u.note === "string" && u.note ? u.note + "\n" : "") + `兵力：${raw}`;
      delete u.strength;
    }
  });
  o.factions.forEach((f: any) => {
    /* 派系色会写进界面的 CSS background：别的写法一律删，url(…) 会让打开别人的图时向外发请求 */
    if (f.color != null && !(typeof f.color === "string" && hexRGB(f.color))) delete f.color;
    text(f, ["名称", "link"]);
    dropIfNotArray(f, ["paint", "territory", "owners"]);
    capSpans(f.paint); capSpans(f.owners);
    if (Array.isArray(f.owners)) f.owners = f.owners.filter(isRec);
    if (Array.isArray(f.territory)) f.territory = f.territory.filter((t: any) => typeof t === "string" && t);
    if (Array.isArray(f.paint)) f.paint = f.paint.filter(isRec).map((L: any) => {
      dropIfNotArray(L, ["cells"]);   // 非数组的 cells（如 {}）让涂域解码 for-of 抛异常，每帧红条
      if (Array.isArray(L.cells)) L.cells = L.cells.filter((c: any) => Array.isArray(c));   // 剔除非数组格（territory 对 c[0] 崩）
      return L;
    });
  });
  /** 作战线折线净化（同 edges.pts；渲染/拾取对 null 成员会崩）：op 无 from/to 可回退，有效点不足 2 剔整条 */
  const okOp = (op: any): boolean => {
    if (!isRec(op) || !Array.isArray(op.pts)) return false;
    text(op, ["troop", "label"]);
    op.pts = op.pts.filter((q: any) => Array.isArray(q) && isFinite(+q[0]) && isFinite(+q[1])).map(capPts);
    if (op.w != null) { if (+op.w > 0) op.w = Math.min(+op.w, OP_W[1]); else delete op.w; }   // 齿与方向标的大小跟着线宽走
    return op.pts.length >= 2;
  };
  o.nodes.forEach((n: any) => {
    text(n, ["名称", "link", "result"]);
    if (isRec(n.tacmap)) text(n.tacmap, ["name"]);
    if (isRec(n.字段)) for (const k of Object.keys(n.字段)) if (noText(n.字段[k])) delete n.字段[k];   // 属性的值数字与文本混用是常态，只丢写不成字的
    dropIfNotArray(n, ["owners", "ops", "ranges"]);
    capSpans(n.owners); capSpans(n.ops);
    if (timeOver(n.year)) delete n.year;
    if (Array.isArray(n.ranges)) n.ranges = n.ranges.filter(isRec);   // 含 null 的防御圈会让 drawRanges 读 null.km 抛
    capKeys(n, POS_KEYS, COORD_ABS); capKeys(n, KM_KEYS, KM_ABS);
    if (n.ranges) for (const r of n.ranges) { capKeys(r, ["km"], KM_ABS); text(r, ["名称"]); }
    const lt = tget(LEGACY_TYPE, n.type); if (lt) n.type = lt;                  // 旧地点类型自动升级
    if (n.type === "event" && !tget(EVENT_TYPES, n.evtype)) n.evtype = "battle";   // v0.11：旧事件点默认=战役
    if (Array.isArray(n.owners)) n.owners = n.owners.filter(isRec);
    if (Array.isArray(n.ops)) n.ops = n.ops.filter(okOp);
  });
  // 独立的线（战术图）同「缺键不落盘」：非数组或剔完为空删键
  if (o.ops != null) {
    if (Array.isArray(o.ops)) o.ops = o.ops.filter(okOp);
    if (!Array.isArray(o.ops) || !o.ops.length) delete o.ops;
  }
  for (const k of ["span", "tacSpan"]) if (o.meta[k] != null && !spanOk(o.meta[k])) delete o.meta[k];   // 时间轴起止不成形＝没设
  // 记号大小只收 MARK_PX 内的整数；形状含义只收三种形状的非空文本——认不得的删，都删光就删键
  if (o.meta.markPx != null) { const v = Math.round(+o.meta.markPx); if (isFinite(v)) o.meta.markPx = Math.min(MARK_PX[1], Math.max(MARK_PX[0], v)); else delete o.meta.markPx; }
  if (o.meta.markNames != null) {
    const src = isRec(o.meta.markNames) ? o.meta.markNames : {}, keep: Record<string, string> = {};
    for (const k of Object.keys(MARK_SHAPES)) { const v = typeof src[k] === "string" ? src[k].trim() : ""; if (v) keep[k] = v; }
    if (Object.keys(keep).length) o.meta.markNames = keep; else delete o.meta.markNames;
  }
  /* 旧档里带 branch 的生成河（河口分汊线）生成器已不再产，载入即丢：只读分享不重抽河，留着会画在海上 */
  o.edges = o.edges.filter((e: any) => !(isRec(e) && e.gen === true && e.branch === true));
  o.edges.forEach((e: any) => {   // 自由画河道折线 pts 净化（同 ops.pts 防御）：剔非法坐标、不足 2 点删键；旧 from/to 边无 pts 零影响
    text(e, ["名称"]);
    capKeys(e, ["widthM"], RIVER_W_MAX);
    if (!Number.isInteger(e.mzs)) delete e.mzs;
    if (e.pts == null) { delete e.ws; delete e.mz; return; }
    /* 逐点河宽与曲流强度随 pts 一起剔；长度对不上或有坏值就删键（整条退回 widthM、不弯）——留着错位的值，渲染与拾取会读到别的点。
       曲流强度钳成 0..MZ_MAX 的整数 */
    const same = (a: unknown): any[] | null => Array.isArray(a) && Array.isArray(e.pts) && a.length === e.pts.length ? a : null;
    const ws = same(e.ws), mz = same(e.mz), kept: number[] = [], keptZ: number[] = [];
    e.pts = Array.isArray(e.pts)
      ? e.pts.filter((p: any, k: number) => {
          const ok = Array.isArray(p) && isFinite(+p[0]) && isFinite(+p[1]);
          if (ok && ws) kept.push(+ws[k]);
          if (ok && mz) keptZ.push(typeof mz[k] === "number" ? mz[k] : NaN);
          return ok;
        }).map(capPts)
      : null;
    if (!Array.isArray(e.pts) || e.pts.length < 2) { delete e.pts; delete e.ws; delete e.mz; return; }
    if (ws && kept.every(v => isFinite(v) && v > 0)) e.ws = kept.map(v => Math.min(RIVER_W_MAX, v)); else delete e.ws;
    if (mz && keptZ.every(v => isFinite(v))) e.mz = keptZ.map(v => Math.max(0, Math.min(MZ_MAX, Math.round(v)))); else delete e.mz;
  });
  // genRiverOff（生成河的删改记录）同「缺键不落盘」：只留非负整数、升序去重，空或非数组删键（越界格号由读端自然落空）
  if (o.genRiverOff != null) {
    const v = Array.isArray(o.genRiverOff) ? [...new Set<number>(o.genRiverOff.filter((x: any) => Number.isInteger(x) && x >= 0))].sort((a, b) => a - b) : [];
    if (v.length) o.genRiverOff = v; else delete o.genRiverOff;
  }
  // v0.9 迁移：旧 events[](挂靠地点的战役) → 独立"事件点"地点(type:event)；arrows(两端=地点) → 自由折线 ops
  if (Array.isArray(o.events) && o.events.length) {
    const ids = new Map<unknown, any>(), add = (n: any): void => { if (!ids.has(n.id)) ids.set(n.id, n); }, byId = (id: unknown) => ids.get(id);   // 重号取头一个
    (o.nodes || []).forEach(add);
    o.events.forEach((ev: any, k: number) => {
      if (!isRec(ev) || byId(ev.id)) return;        // 非对象成员跳过（旧档迁移不经 validate）；已迁移过则跳过＝幂等
      text(ev, ["名称", "result"]);
      const at = byId(ev.at);
      const base = at ? [at.lon, at.lat] : [106 + (k % 5), 38];
      const nd: any = { id: ev.id || ("ev_m" + k), 名称: ev.名称 || "事件",
        lon: +((base[0] + 0.4)).toFixed(3), lat: +((base[1] + 0.3)).toFixed(3),
        type: "event", year: timeOver(ev.year) ? undefined : ev.year, note: ev.note };
      if (ev.sides) nd.sides = ev.sides;
      if (ev.result) nd.result = ev.result;
      if (Array.isArray(ev.arrows)) {
        const ops = ev.arrows.map((a: any) => {
          const A = isRec(a) && byId(a.from), B = isRec(a) && byId(a.to); if (!A || !B) return null;
          text(a, ["label"]);
          return { kind: "attack", pts: [[A.lon, A.lat], [B.lon, B.lat]], side: a.side || null, troop: "", label: a.label || "", w: 3 };
        }).filter(Boolean);
        if (ops.length) nd.ops = ops;
      }
      o.nodes.push(nd); add(nd);
    });
  }
  delete o.events;
  giveIds(o.edges, "e_m", true);
  giveIds([...o.nodes.flatMap((n: any) => n.ops || []), ...(o.ops || [])], "op_m", true);   // 事件点上的与独立的合着编：选中一条线只记它的 id
  return o as World;
}

/** 新建空白世界的参数（对应旧版 ⚙ 新建表单收集的字段） */
export interface BlankWorldSpec {
  名称?: string;
  worldModel?: WorldModel;
  planetRadiusKm?: number;
  terrain?: TerrainMode;
  bbox: BBox;
  kmPerDeg?: number | null;
  genSeed?: number;
  genStyle?: GenStyle;
  genVer?: number;          // 生成器版本：2＝core/gen2（风格取 mono/multi/isles）；缺省＝v1
  genLand?: number; genMtn?: number; genIsl?: number;   // v2 三个滑杆 0..1
  genRiv?: number; genWater?: number;                   // v2「河流多少」「水量」0..1（只定画进 edges 的河）
  vault?: string;
  calendar?: CalendarCfg;   // 纪年历法：缺省不落盘（=custom SE 12×30）；earth/自定义纪元才写 meta
  relief?: number;          // 程序化地势起伏幅度 0..1：>0 才写 meta（缺省=无，旧图渲染不变）
  climate?: Climate;        // 气候档（配色、林线与雪线）：定了才写 meta（缺省＝出厂配色与雪线，不随纬度）
  contourM?: number;        // 最细等高距 米：>0 才写 meta（缺省不落盘＝10m）
}

/** 按世界参数生成空白世界。today=今日日期串(YYYY-MM-DD)——旧实现内联 new Date()，
    这里改显式传入以保持纯函数（黄金基准即以占位日期锁定其余全部字段）。 */
/* —— 世界尺寸硬上限（2026-08-19 用户点单「新建图是不是没有硬上限」）——
   此前经纬范围**一个钳都没有**（面板只补了「max≤min 就 +10」）：填 lonMin -5000 / lonMax 5000
   照样建得出来，而建出来的图过不了自己的导入闸（validate 的跨度红线 3600/1700）＝「能建、存得出、
   再也导不回来」。故按图种给两套边界，且平面那套**与 validate 同一条线**——建得出来的一定导得回去。
   ⚠ 这条钳不管网格规模（那是 autoGridN 三道闸的职责，见「尺度定形」节），它管的是尺寸本身荒谬；
   ⚠ 战术战场另有自己的红线 core/tactical.tacDiaClamp（边长范围 TAC_DIA_KM），两处各管一个图种。 */
export const WORLD_RADIUS_KM: readonly [number, number] = [100, 500_000];
export const WORLD_KM_PER_DEG: readonly [number, number] = [1, 100_000];
/** 平面世界的度是自由标尺，只收到 validate 的致命线上（同 core/validate 的 3600/1700 与 COORD_ABS） */
const FLAT_SPAN: readonly [number, number] = [3600, 1700];
const cl = (v: number, lo: number, hi: number): number => v < lo ? lo : (v > hi ? hi : v);

export function clampWorldBBox(model: WorldModel | undefined, bb: BBox): BBox {
  /* 球面的经度收在 ±180° 之内：对象的经度存进去时折回 ±180（editops.dataLon），跨线的图幅有一半笔没反应、地点点不中、里程算错 */
  if (model !== "flat") bb = { ...bb, lonMin: cl(+bb.lonMin || 0, -180, 179), lonMax: cl(+bb.lonMax || 0, -179, 180) };
  const sphere = model !== "flat";
  const [aLon, aLat] = sphere ? [360, 90] : [COORD_ABS, COORD_ABS];
  const [sLon, sLat] = sphere ? [360, 180] : FLAT_SPAN;
  let lonMin = cl(+bb.lonMin || 0, -aLon, aLon), latMin = cl(+bb.latMin || 0, -aLat, aLat);
  if (sphere) latMin = cl(latMin, -90, 90);
  let lonMax = cl(+bb.lonMax || 0, -aLon, aLon), latMax = cl(+bb.latMax || 0, -aLat, aLat);
  /* 退化/倒置留一条最小跨度：网格构造与投影都不吃零跨度的图幅 */
  if (!(lonMax > lonMin)) lonMax = Math.min(sphere ? aLon : COORD_ABS, lonMin + 1);
  if (!(latMax > latMin)) latMax = Math.min(sphere ? 90 : COORD_ABS, latMin + 1);
  if (lonMax - lonMin > sLon) lonMax = lonMin + sLon;
  if (latMax - latMin > sLat) latMax = latMin + sLat;
  return { lonMin, lonMax, latMin, latMax };
}

export function blankWorld(s: BlankWorldSpec, today: string): World {
  s = { ...s, bbox: clampWorldBBox(s.worldModel, s.bbox),
    planetRadiusKm: s.planetRadiusKm == null ? undefined : cl(s.planetRadiusKm, WORLD_RADIUS_KM[0], WORLD_RADIUS_KM[1]),
    kmPerDeg: s.kmPerDeg == null ? s.kmPerDeg : cl(s.kmPerDeg, WORLD_KM_PER_DEG[0], WORLD_KM_PER_DEG[1]) };
  const span = s.bbox.lonMax - s.bbox.lonMin;
  const w: any = {
    meta: { 名称: s.名称, 说明: "（新建地图）", worldModel: s.worldModel, planetRadiusKm: s.planetRadiusKm,
      terrain: s.terrain,
      view: { lon0: (s.bbox.lonMin + s.bbox.lonMax) / 2, lat0: (s.bbox.latMin + s.bbox.latMax) / 2,
              degPerPx0: Math.max(0.004, Math.min(0.5, span / 900)) },
      bbox: s.bbox, 版本: "0.5", 更新: today },
    factions: [], nodes: [], edges: [], decor: [], terrainOverrides: []
  };
  if (s.kmPerDeg != null) w.meta.kmPerDeg = s.kmPerDeg;
  if (s.terrain === "auto") {
    w.meta.genSeed = s.genSeed; w.meta.genStyle = s.genStyle;
    if (s.genVer === 2) {
      w.meta.genVer = 2; if (s.genLand != null) w.meta.genLand = s.genLand; if (s.genMtn != null) w.meta.genMtn = s.genMtn; if (s.genIsl != null) w.meta.genIsl = s.genIsl;
      if (s.genRiv != null) w.meta.genRiv = s.genRiv; if (s.genWater != null) w.meta.genWater = s.genWater;
    }
  }
  else if (s.genSeed) w.meta.reliefSeed = s.genSeed;   // 非自动生成的图也各有一套起伏（缺键＝种子 1，全库同一套山）
  if (s.vault) w.meta.vault = s.vault;
  if (s.calendar) w.meta.calendar = s.calendar;   // 历法创建时定死（改 kind 会重释一切已存日戳）
  if (s.relief != null && s.relief > 0) w.meta.relief = s.relief;
  if (s.climate) w.meta.climate = s.climate;
  if (s.contourM != null && s.contourM > 0) w.meta.contourM = s.contourM;
  /* 尺度身份盖章（2026-08-13 创建定形批）：网格密度在创建时解算并写进存档——尺寸输入（bbox/
     kmPerDeg/半径）创建后冻结,公式却会演进;盖章后旧图永远按建图当天的格边打开,法则常数
     此后只影响新图。⚠ 对黄金基准属 sanctioned 附加键：parity 比对时剥掉此键另断言其值。 */
  w.meta.gridN = autoGridN(w.meta);
  w.meta.erodeVer = ERODE_STAMP;   // 侵蚀的版本章：新图用现行的填洼
  w.meta.marchVer = MARCH_STAMP;   // 行程账的版本章：新图的行程按折合里程算
  w.meta.erode = "base";   // 新图出生即手动档：涂改叠在侵蚀之后、笔落即最终；缺键的旧图仍是自动档，不许改缺省
  w.edges = genRiverEdges(w.meta);   // 网格几何要等 gridN 盖章
  return w as World;
}

/** 内置示例的两张图：出厂缺省参数下选定的种子，纯自动生成、不带地点与派系 */
export const SAMPLE_WORLDS = {
  mono: { 名称: "示例大陆", genStyle: "mono", genSeed: 6 },
  multi: { 名称: "示例大陆 · 多块", genStyle: "multi", genSeed: 6 }
} as const;
export type SampleKind = keyof typeof SAMPLE_WORLDS;

/** 内置示例世界。与「新建地图」走同一个出生点，网格盖章与生成河同新建的图 */
export function sampleWorld(kind: SampleKind, today: string): World {
  const s = SAMPLE_WORLDS[kind];
  const w = blankWorld({ 名称: s.名称, worldModel: "sphere", planetRadiusKm: 10000, terrain: "auto", bbox: { ...DEFAULT_BBOX },
    genVer: 2, genStyle: s.genStyle, genSeed: s.genSeed, genLand: 0.5, genMtn: 0.5, genIsl: 0.5, genRiv: 0.5, genWater: 0.5, relief: 0.7 }, today);
  w.meta.说明 = "（内置示例：自动生成）";
  return w;
}

/** 折线经过的格（这张图的地形网格；每段裁进图幅、按不超过半格的步长取样，升序去重）：删改记录、重抽时的比对与造山绕开河谷同用这一份 */
export function riverCells(meta: Meta, pts: [number, number][]): number[] {
  const geom = gridGeom(meta), { bb, step, cols, rows } = geom, g = { bb, cols, wrap: wrapsRound(meta, geom) || undefined }, set = new Set<number>();
  for (let k = 1; k < pts.length; k++) {
    const s = segInGrid(g, pts[k - 1], pts[k]);
    if (!s) continue;
    const [x0, y0, x1, y1] = s, n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / (0.5 * step)));
    for (let t = 0; t <= n; t++) {
      const c = turnCol(g, Math.floor((x0 + (x1 - x0) * t / n - bb.lonMin) / step)), r = Math.floor((y0 + (y1 - y0) * t / n - bb.latMin) / step);
      if (c >= 0 && r >= 0 && c < cols && r < rows) set.add(r * cols + c);
    }
  }
  return [...set].sort((a, b) => a - b);
}
/** 抽出的河成 edges 条目（带 gen 标记）：一条河过半的格落在删改记录里就不画——删掉的不回来、改过的旁边不再冒一条；改了道的照画 */
export function genRiverEdgesOf(meta: Meta, rivers: GenRiver[], off: number[] | undefined): Edge[] {
  const mute = off && off.length ? new Set(off) : null, out: Edge[] = [];
  for (const r of rivers) {
    if (mute) {
      const cs = riverCells(meta, r.pts);
      let hit = 0;
      for (const c of cs) if (mute.has(c)) hit++;
      if (2 * hit > cs.length) continue;
    }
    const e: Edge = { type: "river", pts: r.pts, widthM: r.widthM, gen: true };
    if (r.ws) e.ws = r.ws;
    if (r.mz) e.mz = r.mz;
    out.push(e);
  }
  return out;
}
/** 宏观河网抽的河（建图时、中尺度没有结果时用）；不是 v2 自动生成的图＝空 */
export function genRiverEdges(meta: Meta, off?: number[]): Edge[] {
  if (!isGen2(meta)) return [];
  return genRiverEdgesOf(meta, gen2Rivers(meta, gridGeom(meta)), off);
}
/** 生成器的地形由哪些参数定（含图幅与网格）：变了就是另一张图，删改记录随之作废；不是 v2 自动生成的图＝空串 */
export function genTerrKey(meta: Meta): string {
  return isGen2(meta) ? JSON.stringify([gen2Params(meta), meta.gridN]) : "";
}
/** 生成器的河由哪些参数定：地形键加两个河流滑杆 */
export function genRiverKey(meta: Meta): string {
  return isGen2(meta) ? JSON.stringify([gen2Params(meta), meta.gridN, meta.genRiv ?? null, meta.genWater ?? null]) : "";
}

/** 图库卡片统计（地点/战役/派系；战术图另记部队数与 ⚔ 徽标） */
export interface MapCounts { nodes: number; events: number; factions: number; tac?: number; units?: number }

export function countsOf(w: unknown): MapCounts {
  const ns: any[] = ((w as any) && (w as any).nodes) || [];
  const c: MapCounts = { nodes: ns.filter(n => n.type !== "event").length, events: ns.filter(n => n.type === "event").length,
    factions: (((w as any) && (w as any).factions) || []).length };
  if ((((w as any) && (w as any).meta) || {}).mapKind === "tactical") { c.tac = 1; c.units = (((w as any) && (w as any).units) || []).length; }
  return c;
}
