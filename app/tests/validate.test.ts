/* 存档校验的逐条底稿：每一类坏档报哪几条、路径与文案怎么写、按什么次序——改 core/validate 的结构时这里一字不变。
   部队的逐条文案不在这里钉，只留两条看次序。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateWorld } from "../src/core/validate.ts";
import { normalizeWorld } from "../src/core/world.ts";

const long = (v: unknown) => new Array(100001).fill(v);
const CASES: Record<string, { w: unknown; fatal?: string[]; warnings?: string[] }> = {
  "meta 各项与母图快照": {
    w: { meta: { worldModel: "cube", climate: "乱写", erode: "x", erodeVer: 9, marchVer: 9, exag: 1000, lonRef: { lon: 4, k: 0 }, span: [9, 2], bbox: { lonMin: 5, lonMax: 1, latMin: 0, latMax: 1 }, planetRadiusKm: -1, kmPerDeg: "x", elevUnitM: 0 },
      nodes: [], terrainSnap: 3 },
    warnings: [
      "meta.worldModel|未知世界模型 \"cube\"（按球面处理）",
      "meta.climate|未知气候档 \"乱写\"（按未设定处理：出厂配色与雪线、无林线、不随纬度）",
      "meta.erode|未知侵蚀计算档 \"x\"（按「自动」处理）",
      "meta.erodeVer|未知侵蚀版本 9（按没有这一项的旧图处理）",
      "meta.marchVer|未知行程账版本 9（按没有这一项的旧图处理）",
      "meta.exag|晕渲夸张须在 0.5–256 之间（现为 1000），按「自动」处理",
      "meta.lonRef|经度换算无效（中心经度须在 ±360° 内、压缩比在 0.087–1 之间），读数与导入按图上经度处理",
      "meta.span|时间轴的起止须是两个数、起早于止（现为 [9,2]），打开时将被丢弃，范围按内容定",
      "meta.bbox|范围无效（需 lonMin<lonMax、latMin<latMax 的数字），将按默认范围处理",
      "meta.planetRadiusKm|须为正数（现为 -1），将按默认值处理",
      "meta.kmPerDeg|须为正数（现为 \"x\"），将按默认值处理",
      "meta.elevUnitM|须为正数（现为 0），将按默认值处理",
      "terrainSnap|地形底稿的数据坏了（这张图没有用它，按没有处理）"
    ]
  },
  "派系：范围地点表里悬空的引用排在地点之后": {
    w: { meta: {}, nodes: [{ 名称: "甲", type: "city", lon: 1, lat: 1 }], factions: [
      { 名称: "无号", color: "红", since: "x", until: 5 },
      { id: "f", since: 300, until: 100, territory: 7, paint: "坏" },
      { id: "f", territory: ["没有", 7, { runs: { pd: 1, d: [] } }, { cells: [] }] },
      { id: "g", territory: [null], paint: [null, { runs: { pd: 0, d: [1] } }, { cells: {} }, { runs: { pd: 0.5, d: [0, 0, 1] }, cells: [[1, 1]] }] }
    ] },
    warnings: [
      "factions[0]|派系「无号」缺 id，涂域/归属将无法关联",
      "factions[0].color|颜色 \"红\" 不是 #rgb/#rrggbb 格式，打开时改用缺省色",
      "factions[0].since|不是数字，时段过滤将失准",
      "factions[1]|起讫倒置（起 300 ≥ 讫 100），该项在任何时刻都不会出现",
      "factions[1].territory|范围地点表不是数组，打开时将被丢弃",
      "factions[1].paint|涂域层不是数组，打开时将被丢弃",
      "factions[2]|派系 id「f」重复",
      "factions[2].territory|范围地点表有 3 项不是地点 id，打开时将被剔除——其中有涂域层（runs / cells），涂域层应写在 paint",
      "factions[3].territory|范围地点表有 1 项不是地点 id，打开时将被剔除",
      "factions[3].paint[0]|涂域层成员不是对象，打开时将被剔除",
      "factions[3].paint[1].runs|涂域行程编码形状无效（pd>0 且 d 为三元组数组），该层将按空处理",
      "factions[3].paint[2].cells|涂域格坐标不是数组，打开时将被丢弃",
      "nodes[0]|地点「甲」缺 id，连线/事件将无法引用它",
      "factions[2].territory|范围地点表引用了不存在的地点「没有」"
    ]
  },
  "地点连同它的归属沿革、作战线与防御圈": {
    w: { meta: {}, factions: [{ id: "f" }], nodes: [
      { 名称: "甲", type: "city", lon: "x", lat: 1 },
      { id: "a", type: "怪", lon: 1, lat: 1, faction: "没有", certainty: "存疑", owners: 3, ops: {}, ranges: "x", since: 9, until: 9 },
      { id: "a", type: "event", evtype: "乱", lon: 1, lat: 1, ranges: [null, { km: 0 }, { km: 3 }],
        owners: [null, { faction: "无", since: 5, until: 2 }, { faction: "f", since: "x" }],
        ops: [null, { kind: "attack", pts: [[1, 1]] }, { kind: "attack", pts: [[1, 1], [2, 2]] }], since: 8, until: 2 }
    ] },
    warnings: [
      "nodes[0]|地点「甲」缺 id，连线/事件将无法引用它",
      "nodes[0]|地点「甲」经纬度无效，将不可见",
      "nodes[1].type|未知地点类型「怪」",
      "nodes[1].faction|引用了不存在的派系「没有」",
      "nodes[1].certainty|未知可靠性档「存疑」（将按确证渲染）",
      "nodes[1].owners|归属沿革不是数组，打开时将被丢弃",
      "nodes[1].ops|作战线不是数组，打开时将被丢弃",
      "nodes[1].ranges|防御圈不是数组，打开时将被丢弃",
      "nodes[1]|起讫倒置（起 9 ≥ 讫 9），该项在任何时刻都不会出现",
      "nodes[2]|地点 id「a」重复",
      "nodes[2].evtype|未知事件子类「乱」（将按\"战役\"处理）",
      "nodes[2].owners[0]|归属沿革成员不是对象",
      "nodes[2].owners[1].faction|引用了不存在的派系「无」",
      "nodes[2].owners[1]|起讫倒置（起 5 ≥ 讫 2），该项在任何时刻都不会出现",
      "nodes[2].owners[2].since|不是数字，时段过滤将失准",
      "nodes[2].ranges[0]|防御圈成员不是对象，打开时将被剔除",
      "nodes[2].ranges[1].km|防御圈需要正数半径 km，该圈不会绘制",
      "nodes[2].ops[0]|作战线成员不是对象，打开时将被剔除",
      "nodes[2].ops[1]|作战线需要至少 2 个有效 [经,纬] 坐标点，打开时将被剔除",
      "nodes[2]|起讫倒置（起 8 ≥ 讫 2），该项在任何时刻都不会出现"
    ]
  },
  "连线": {
    w: { meta: {}, nodes: [{ id: "a", type: "city", lon: 1, lat: 1 }], edges: [
      { from: "a", to: "无", type: "路", certainty: "x", since: 5, until: 5 },
      { type: "road", pts: [[1, 1], [2, 2]] },
      { type: "river", pts: [[1, 1], [2, 2]], ws: [1], mz: [1] },
      { type: "river", pts: [[1, 1], [2, 2]], ws: [1, 0], mz: [1, 99], until: null, since: NaN },
      { type: "rail", pts: [[1, 1], [2, 2]], faction: "没有" }
    ] },
    warnings: [
      "edges[0].to|连线引用了不存在的地点「无」",
      "edges[0].type|未知连线类型「路」",
      "edges[0].certainty|未知可靠性档「x」（将按确证渲染）",
      "edges[0]|起讫倒置（起 5 ≥ 讫 5），该项在任何时刻都不会出现",
      "edges[2].ws|逐点河宽与折线点数不符或有非正数，打开时忽略、按整条河宽画",
      "edges[2].mz|逐点曲流强度与折线点数不符或有非数，打开时忽略、不画弯",
      "edges[3].ws|逐点河宽与折线点数不符或有非正数，打开时忽略、按整条河宽画",
      "edges[3].mz|逐点曲流强度应是 0–9 的整数，打开时钳到范围内",
      "edges[3].since|不是数字，时段过滤将失准",
      "edges[4].faction|引用了不存在的派系「没有」"
    ]
  },
  "坐标与公里量大得离谱、星球标定越出值域：各说各的，按边上算": {
    w: { meta: { planetRadiusKm: 1e12, kmPerDeg: 1e-9 }, nodes: [{ id: "a", type: "city", 名称: "甲", lon: 1e20, lat: 1, radiusKm: 2e9, ranges: [{ km: 3 }, { km: 1e300 }] }, { id: "b", type: "event", lon: 1e6, lat: -1e6, radiusKm: 1e9,
        ops: [{ kind: "attack", pts: [[1e7, 1], [2, -1e9], [3, 3]] }] }],
      edges: [{ type: "wall", pts: [[1, 1], [2, 1e30]] }], units: [{ id: "u", kind: "army", vision: 1e10, track: [{ t: 1, lon: -1e8, lat: 1, frontKm: 1e10 }] }] },
    warnings: [
      "meta.planetRadiusKm|星球半径须在 100–500000 km 之间（现为 1000000000000），按 500000 km 计",
      "meta.kmPerDeg|每度里程须在 1–100000 km 之间（现为 1e-9），按 1 km 计",
      "nodes[0]|经纬度超出 ±100 万度，打开时钳到边上",
      "nodes[0].radiusKm|范围半径超出 10 亿 km，打开时按它计",
      "nodes[0].ranges[1].km|圈的半径超出 10 亿 km，打开时按它计",
      "nodes[1].ops[0].pts|有 2 个点的经纬度超出 ±100 万度，打开时钳到边上",
      "edges[0].pts|有 1 个点的经纬度超出 ±100 万度，打开时钳到边上",
      "units[0].vision|视野半径超出 10 亿 km，打开时按它计",
      "units[0].track[0]|经纬度超出 ±100 万度，打开时钳到边上",
      "units[0].track[0].frontKm|正面超出 10 亿 km，打开时按它计"
    ]
  },
  "时刻大得离谱：时段钳到边上，别的当没写": {
    w: { meta: { battleYear: -1e300, tacSpan: [0, 1e300], span: [0, 1e300], phases: [{ t: 1e300 }, { t: "10", 名称: "二" }, { t: null }, { t: "" }, 7, { t: 3 }] }, factions: [{ id: "f", paint: [{ cells: [], until: 1e300 }] }],
      nodes: [{ id: "a", type: "event", lon: 1, lat: 1, year: 1e300, owners: [{ since: -1e300, until: 9999 }], ops: [{ kind: "attack", pts: [[1, 1], [2, 2]], since: 2e13 }] }], edges: [],
      units: [{ id: "u", kind: "army", track: [{ t: "1e300", lon: 1, lat: 1 }, { t: 1e13, lon: 1, lat: 1 }] }], heightOverrides: [{ lon: 1, lat: 1, dh: 1, until: 1e300 }],
      baseOverrides: { terrain: [{ lon: 1, lat: 1, t: "hill", since: -2e13 }, { lon: 1, lat: 1, t: 3 }] } },
    warnings: [
      "meta.span|时间轴的起止超出 ±10 万亿，打开时将被丢弃，范围按内容定",
      "meta.tacSpan|战术图时间轴的缺省范围超出 ±10 万亿，打开时将被丢弃，范围按战役年份定",
      "meta.battleYear|战役年份超出 ±10 万亿，打开时将被丢弃",
      "meta.phases[0]|相位的时刻超出 ±10 万亿，打开时将被剔除",
      "meta.phases[1].t|相位的时刻存成了文本（现为 \"10\"），打开时转成数",
      "meta.phases[2]|相位需要数字时刻 t，打开时将被剔除",
      "meta.phases[3]|相位需要数字时刻 t，打开时将被剔除",
      "meta.phases[4]|相位需要数字时刻 t，打开时将被剔除",
      "factions[0].paint[0].until|时刻超出 ±10 万亿，打开时钳到边上",
      "nodes[0].year|时刻超出 ±10 万亿，打开时将被丢弃",
      "nodes[0].owners[0].since|时刻超出 ±10 万亿，打开时钳到边上",
      "nodes[0].ops[0].since|时刻超出 ±10 万亿，打开时钳到边上",
      "heightOverrides[0].until|时刻超出 ±10 万亿，打开时钳到边上",
      "baseOverrides.terrain|有 2 项的地形不是文本或时刻超出 ±10 万亿，打开时剔除或钳到边上",
      "units[0].track[0]|航点的时刻超出 ±10 万亿，打开时将被剔除"
    ]
  },
  "该是文本的不是文本": {
    w: { meta: { phases: {} }, factions: [{ id: "f", 名称: 3, link: {} }], nodes: [{ id: "a", type: "city", lon: 1, lat: 1, 名称: 1812, link: true }], edges: [{ type: "wall", pts: [[1, 1], [2, 2]], 名称: ["x"] }],
      units: [{ id: "u", kind: "army", 名称: 20 }], decor: [{ id: "d", lon: 1, lat: 1 }, { id: "e", kind: 7, lon: 1, lat: 1 }, { kind: "怪", lon: 1e20, lat: 1 }],
      terrainOverrides: [{ lon: 1, lat: 1, t: 3 }, { lon: 1, lat: 1, t: ["hill"] }, { lon: 1, lat: 1 }] },
    warnings: [
      "meta.phases|相位不是数组，打开时将被丢弃",
      "factions[0].名称|名称不是文本（现为 3），打开时转成文本",
      "factions[0].link|笔记链接不是文本（现为 {}），打开时将被丢弃",
      "nodes[0].名称|名称不是文本（现为 1812），打开时转成文本",
      "nodes[0].link|笔记链接不是文本（现为 true），打开时将被丢弃",
      "edges[0].名称|名称不是文本（现为 [\"x\"]），打开时将被丢弃",
      "decor[0].kind|布景印章不是文本（现为 空），打开时将被剔除",
      "decor[1].kind|布景印章不是文本（现为 7），打开时将被剔除",
      "decor[2].kind|未知布景印章「怪」",
      "decor[2]|经纬度超出 ±100 万度，打开时钳到边上",
      "terrainOverrides[0].t|地形不是文本（现为 3），该项打开时将被剔除",
      "terrainOverrides[1].t|地形不是文本（现为 [\"hill\"]），该项打开时将被剔除",
      "terrainOverrides[2].t|未知地形「undefined」",
      "units[0].名称|名称不是文本（现为 20），打开时转成文本"
    ]
  },
  "会直接画成字的不是文本": {
    w: { meta: {}, nodes: [{ id: "a", type: "event", lon: 1, lat: 1, result: 7, ranges: [{ km: 3, 名称: {} }], tacmap: { name: {} }, 字段: { 人口: 5000, 守将: { 名: "甲" } } }],
      ops: [{ kind: "defense", pts: [[1, 1], [2, 2]], troop: { a: 1 }, label: 6 }], events: [{ id: "e", 名称: {}, result: 5, arrows: [{ from: "a", to: "a", label: {} }] }] },
    warnings: [
      "nodes[0].result|结果不是文本（现为 7），打开时转成文本",
      "nodes[0].tacmap.name|战术图名不是文本（现为 {}），打开时将被丢弃",
      "nodes[0].字段.守将|属性「守将」写成了对象，打开时将被丢弃",
      "nodes[0].ranges[0].名称|名称不是文本（现为 {}），打开时将被丢弃",
      "events[0].名称|名称不是文本（现为 {}），打开时将被丢弃",
      "events[0].result|结果不是文本（现为 5），打开时转成文本",
      "events[0].arrows[0].label|作战线的标注不是文本（现为 {}），打开时将被丢弃",
      "ops[0].troop|作战线的部队不是文本（现为 {\"a\":1}），打开时将被丢弃",
      "ops[0].label|作战线的标注不是文本（现为 6），打开时转成文本"
    ]
  },
  "认不得的地形初稿": { w: { meta: { terrain: "volcano", genVer: 3 }, nodes: [] }, warnings: ["meta.terrain|未知地形初稿 \"volcano\"（可能出自更新的版本），按示例大陆处理"] },
  "认不得的生成器版本": { w: { meta: { terrain: "auto", genVer: 3 }, nodes: [] }, warnings: ["meta.genVer|未知生成器版本 3（可能出自更新的版本），按第一版生成，地形与原图不同"] },
  "标注的战场记号": {
    w: { meta: {}, nodes: [{ id: "a", type: "label", 名称: "", lon: 1, lat: 1, mark: "death" }, { id: "b", type: "label", 名称: "字", lon: 1, lat: 1, mark: "toString" }], edges: [] },
    warnings: ["nodes[1].mark|未知战场记号「toString」，只画文字"]
  },
  "资产与布景": {
    w: { meta: {}, nodes: [], assets: [{ id: "a", src: "https://x.example/a.png" }, { id: "b", src: "data:x" }], decor: [
      { id: "d", kind: "img:没有", lon: 1, lat: 1 }, { id: "d", kind: "img:a", lon: 1, lat: 1 }, { id: "e", kind: "怪", lon: 1, lat: 1, since: 4, until: 3 }
    ] },
    warnings: [
      "assets[0].src|印章资产不是内嵌数据（data:/blob:），将不显示",
      "decor[0].kind|自定义印章缺资产「img:没有」",
      "decor[1]|布景 id「d」重复",
      "decor[2].kind|未知布景印章「怪」",
      "decor[2]|起讫倒置（起 4 ≥ 讫 3），该项在任何时刻都不会出现"
    ]
  },
  "地貌、高程与抬升三种涂改": {
    w: { meta: {}, nodes: [], terrainOverrides: [{ lon: 1, lat: 1, t: "怪" }, { lon: "x", lat: 1, t: "plain", since: 4, until: 3 }],
      heightOverrides: [{ lon: 1, lat: 1 }, { lon: 1, lat: 1, dh: 1e9, since: 4, until: 3 }],
      upliftOverrides: [{ lon: 1, lat: 1 }, { lon: 1, lat: 1, peakM: 1e9 }, { lon: 1, lat: 1, floorM: -1e9, since: 4, until: 3 }],
      upliftDraft: [{ lon: 1, lat: 1, peakM: 5, floorM: 5 }], baseOverrides: { terrain: 3, height: [], uplift: "x" } },
    warnings: [
      "terrainOverrides[0].t|未知地形「怪」",
      "terrainOverrides[1]|涂改块经纬度无效",
      "terrainOverrides[1]|起讫倒置（起 4 ≥ 讫 3），该项在任何时刻都不会出现",
      "heightOverrides[0]|高程涂改需要数字 lon/lat/dh，该项不生效",
      "heightOverrides[1].dh|高程涂改幅度超出 ±30 km，按 ±30 km 计",
      "heightOverrides[1]|起讫倒置（起 4 ≥ 讫 3），该项在任何时刻都不会出现",
      "upliftOverrides[0]|画抬升需要数字 lon/lat，以及正的 peakM 或数字 floorM 两者之一，该项不生效",
      "upliftOverrides[1].peakM|目标峰高超出 30 km，按 30 km 计",
      "upliftOverrides[2].floorM|目标盆底超出 ±30 km，按 ±30 km 计",
      "upliftOverrides[2]|起讫倒置（起 4 ≥ 讫 3），该项在任何时刻都不会出现",
      "upliftDraft[0]|画抬升需要数字 lon/lat，以及正的 peakM 或数字 floorM 两者之一，该项不生效",
      "upliftOverrides|画抬升只在第二版生成器的战略图上生效，这张图上不显示",
      "baseOverrides.terrain|不是数组，打开时这一轴按现状处理",
      "baseOverrides.uplift|不是数组，打开时这一轴按现状处理"
    ]
  },
  "删改记录、气候分区与旧事件表": {
    w: { meta: { mapKind: "tactical" }, nodes: [], genRiverOff: [1, -1],
      climateZones: [null, { climate: "乱", runs: { pd: 0.5, d: [0, 0, 1] } }, { climate: "arid", runs: { pd: 0, d: [] } }],
      events: [{ id: "e", arrows: [null, {}] }] },
    warnings: [
      "genRiverOff|生成河的删改记录含不是格号的值，打开时剔除",
      "climateZones|战术图不用气候分区（继承母图在战场中心处那一档），该键不生效",
      "climateZones[0]|气候分区成员不是对象，打开时将被剔除",
      "climateZones[1].climate|未知气候档 \"乱\"，该层不生效",
      "climateZones[2].runs|气候分区行程编码形状无效（pd>0 且 d 为三元组数组），该层将按空处理",
      "events[0].arrows[0]|箭头成员不是对象，迁移时将被丢弃"
    ]
  },
  "部队与独立的线（线排在部队之后）": {
    w: { meta: {}, nodes: [], units: [{ id: "u", kind: "army", faction: "无" }, { id: "u", kind: "army" }],
      ops: [{ kind: "trail", pts: "x" }, { kind: "trail", pts: [[1, 1], [2, 2]] }] },
    warnings: [
      "units[0].faction|引用了不存在的派系「无」",
      "units[1]|部队 id「u」重复",
      "ops[0]|作战线需要至少 2 个有效 [经,纬] 坐标点，打开时将被剔除"
    ]
  },
  "顶层字段不是数组": {
    w: { meta: "x", nodes: [], factions: "坏", edges: 3, units: {}, events: {}, genRiverOff: "x", climateZones: 3, baseOverrides: 3 },
    warnings: [
      "meta|meta 不是对象，打开时将被重置为空",
      "factions|factions 不是数组，打开时其内容将被丢弃",
      "edges|edges 不是数组，打开时其内容将被丢弃",
      "units|units 不是数组，打开时其内容将被丢弃",
      "baseOverrides|侵蚀看到的涂改不是对象，打开时将被丢弃",
      "genRiverOff|生成河的删改记录不是数组，打开时将被丢弃",
      "climateZones|气候分区不是数组，打开时将被丢弃"
    ]
  },
  "致命：不是存档、成员不是对象": {
    w: { nodes: "x", edges: [null], units: [3], ops: [null] },
    fatal: [
      "meta|缺少 meta（不是舆图存档？）",
      "nodes|nodes 不是数组",
      "edges[0]|成员不是对象",
      "units[0]|成员不是对象",
      "ops[0]|成员不是对象"
    ]
  },
  "致命：嵌套数组过长、涂域格边荒谬": {
    w: { meta: {}, factions: [{ id: "f", paint: [{ runs: { pd: 1e-9, d: [0, 0, 1] } }] }],
      nodes: [{ id: "a", type: "event", lon: 1, lat: 1, ops: [{ kind: "attack", pts: long(0) }] }],
      edges: [{ type: "river", pts: long(0), ws: long(1), mz: long(1) }], ops: [{ kind: "trail", pts: long(0) }],
      climateZones: [{ climate: "arid", runs: { pd: 1e-9, d: [0, 0, 1] } }] },
    fatal: [
      "factions[0].paint[0].runs|涂域行程编码的格边 pd 把图幅切成超过 4096 格（疑损坏或恶意档）",
      "nodes[0].ops[0].pts|折线点数过多（疑损坏或恶意档）",
      "edges[0].pts|折线点数过多（疑损坏或恶意档）",
      "edges[0].ws|逐点河宽过长（疑损坏或恶意档）",
      "edges[0].mz|逐点曲流强度过长（疑损坏或恶意档）",
      "climateZones[0].runs|气候分区行程编码的格边 pd 把图幅切成超过 4096 格（疑损坏或恶意档）",
      "ops[0].pts|折线点数过多（疑损坏或恶意档）"
    ]
  },
  "致命：图幅跨度过大": {
    w: { meta: { bbox: { lonMin: 0, lonMax: 9000, latMin: 0, latMax: 1 } }, nodes: [] },
    fatal: ["meta.bbox|范围跨度或坐标量级过大，无法生成地形网格（疑损坏或恶意档）"]
  }
};

describe("存档校验逐条钉死：路径、文案、次序", () => {
  const lines = (list: { path: string; msg: string }[]) => list.map(i => `${i.path}|${i.msg}`);
  for (const [name, c] of Object.entries(CASES)) it(name, () => {
    const v = validateWorld(c.w);
    assert.deepStrictEqual({ fatal: lines(v.fatal), warnings: lines(v.warnings) }, { fatal: c.fatal ?? [], warnings: c.warnings ?? [] });
    assert.strictEqual(v.ok, !c.fatal);
  });
  it("每级最多 50 条，其余合成一句", () => {
    const w = validateWorld({ meta: {}, nodes: new Array(60).fill({ type: "city", lon: 1, lat: 1 }) }).warnings;
    assert.strictEqual(w.length, 51);
    assert.strictEqual(lines(w)[50], "|……另有 10 条提示从略");
    const f = validateWorld({ meta: {}, nodes: new Array(60).fill(null) }).fatal;
    assert.strictEqual(lines(f)[50], "|……另有 10 条致命问题从略");
  });
});

describe("涂域层与作战线的时段、作战线的派系、部队火力圈的形状", () => {
  const V = (o: object) => { const v = validateWorld({ meta: {}, nodes: [], ...o }); assert.strictEqual(v.ok, true, "一律只提示、不拒开"); return v.warnings.map(i => `${i.path}|${i.msg}`); };
  const pts = [[1, 1], [2, 2]];
  const span = (a: number, b: number) => `起讫倒置（起 ${a} ≥ 讫 ${b}），该项在任何时刻都不会出现`;
  it("涂域层：起讫倒置、相同、不是数字各报一条；正常与留空不出声", () => {
    const paint = (L: object[]) => V({ factions: [{ id: "f", paint: L }] });
    assert.deepStrictEqual(paint([{ cells: [], since: 5, until: 3 }, { cells: [], since: 5, until: 5 }, { runs: { pd: 0.5, d: [0, 0, 1] }, since: "x" }]),
      ["factions[0].paint[0]|" + span(5, 3), "factions[0].paint[1]|" + span(5, 5), "factions[0].paint[2].since|不是数字，时段过滤将失准"]);
    assert.deepStrictEqual(paint([{ cells: [], since: 3, until: 5 }, { cells: [], until: 5 }, { cells: [], since: null }]), []);
  });
  it("作战线：事件点上的与独立的都查起讫与派系；将被剔除的线只报那一条", () => {
    const at = (op: object) => V({ factions: [{ id: "f" }], nodes: [{ id: "e", type: "event", lon: 1, lat: 1, ops: [op] }], ops: [op] });
    assert.deepStrictEqual(at({ kind: "defense", pts, side: "没有", since: 8, until: 2 }), ["nodes[0].ops[0].side|引用了不存在的派系「没有」", "nodes[0].ops[0]|" + span(8, 2),
      "ops[0].side|引用了不存在的派系「没有」", "ops[0]|" + span(8, 2)]);
    for (const ok of [{ side: "f", since: 2, until: 8 }, { side: null }, { side: "" }, {}]) assert.deepStrictEqual(at({ kind: "defense", pts, ...ok }), [], JSON.stringify(ok));
    assert.strictEqual(at({ kind: "defense", pts: [[1, 1]], side: "没有", since: 8, until: 2 }).length, 2);
  });
  it("部队火力圈不是数组：说一声会被丢弃；是数组就不出声", () => {
    const about = (ranges: unknown) => V({ units: [{ id: "u", kind: "ballista", ranges }] }).filter(m => m.startsWith("units[0].ranges|"));
    assert.deepStrictEqual(about("x"), ["units[0].ranges|火力圈不是数组，打开时将被丢弃"]);
    assert.strictEqual((normalizeWorld({ meta: {}, nodes: [], units: [{ id: "u", ranges: "x" }] }).units[0] as { ranges?: unknown }).ranges, undefined, "校验说的「丢弃」要与打开时一致");
    assert.deepStrictEqual(about([{ km: 3 }]), []);
  });
  it("时间轴的起止：不成形的打开时丢弃，成形的原样留下、不出声", () => {
    assert.strictEqual("span" in normalizeWorld({ meta: { span: [9, 2] }, nodes: [] }).meta, false);
    assert.deepStrictEqual([V({ meta: { span: [-300, -200] } }), normalizeWorld({ meta: { span: [-300, -200] }, nodes: [] }).meta.span], [[], [-300, -200]]);
  });
});
