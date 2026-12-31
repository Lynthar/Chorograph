/* 存档每一种对象认得的键：校验按它查错别字，docs/format.md 的表由它生成，cli.test 拿它与 core/types 的声明逐键对账。
   说明里的「程序写」＝由程序生成，手写容易对不上，不写就行 */
export type KeyRow = [type: string, note: string];
export type KeyTable = Record<string, KeyRow>;

const TIMED: KeyTable = {
  since: ["数", "从这一刻起存在；不写＝一直都在"],
  until: ["数", "到这一刻为止，不含这一刻；不写＝到最后"]
};
const NOTE_PROG = "程序写";

export const KEYS = {
  world: {
    meta: ["meta", "图的设置，必填"], factions: ["faction[]", "派系与疆域"], nodes: ["node[]", "地点、事件点、文字标注，必填（可以是空数组）"],
    edges: ["edge[]", "道路、河流、商路、工事"], decor: ["decor[]", "布景印章"], terrainOverrides: ["terrain[]", "逐块改地貌与生态"],
    heightOverrides: ["height[]", "逐块加减高程"], units: ["unit[]", "部队"], ops: ["op[]", "战术图上独立的线（防线、轨迹、补给线、开火线）"],
    assets: ["asset[]", "自定义印章的图片"], climateZones: ["zone[]", "气候分区，只用在战略图上，只影响配色与雪线"],
    terrainSnap: ["对象", `${NOTE_PROG}：导入的高程或战场模板的地形底稿`], upliftOverrides: ["数组", `${NOTE_PROG}：已应用的造山、造盆地目标`],
    upliftDraft: ["数组", `${NOTE_PROG}：还没应用的目标`], baseOverrides: ["对象", `${NOTE_PROG}：上次侵蚀时的涂改`], genRiverOff: ["数组", `${NOTE_PROG}：删改过的自动生成的河`]
  },
  meta: {
    名称: ["文本", "图名"], 说明: ["文本", "一段话，写在设置里"], 版本: ["文本", NOTE_PROG], 更新: ["文本", "YYYY-MM-DD"],
    mapKind: ["\"tactical\"", "战术图写它；战略图不写这个键"], worldModel: ["\"sphere\" | \"flat\"", "球面或平面；战术图恒为 flat"],
    planetRadiusKm: ["数", "球面的半径，地球 6371"], kmPerDeg: ["数", "平面图一度合多少公里"], bbox: ["bbox", "图幅，坐标都要落在里面"],
    terrain: ["文本", "地形初稿：plain 空白平原、auto 自动生成、snapshot 有底稿（要有 terrainSnap）；island、sample 是旧图用的"],
    genSeed: ["整数", "自动生成的种子"], genStyle: ["文本", "mono 单块大陆、multi 多块大陆、isles 群岛（配 genVer 2）；continent、archipelago 是第一版的两种"],
    genVer: ["2", "自动生成的版本，新图写 2"], genLand: ["0–1", "陆地占比"], genMtn: ["0–1", "山地多少"], genIsl: ["0–1", "近岸岛多少"], genRiv: ["0–1", "河流多少"], genWater: ["0–1", "河的水量"],
    reliefSeed: ["整数", "起伏的种子"], relief: ["0–1", "起伏的强弱；不写＝没有起伏"], tpl: ["文本", `${NOTE_PROG}：战场模板 pass / valley / hills`], tplSeed: ["整数", NOTE_PROG],
    gridN: ["整数", `${NOTE_PROG}：地形网格的列数`], erode: ["\"base\" | \"none\"", "侵蚀计算：base 手动、none 关闭、不写＝每次改地形都重算"], erodeVer: ["2", NOTE_PROG],
    marchVer: ["3", "行军按折合里程算、路线拉直；2＝绕弯的路偏长约 6%，不写＝难走的地不多算时间"], calendar: ["calendar", "历法；不写＝12 个月、每月 30 天、纪元前缀 SE"],
    span: ["[数, 数]", "时间轴的起止（战略图是年，战术图是日戳）"], tacSpan: ["[数, 数]", "战术图时间轴的缺省范围（日戳）"], battleYear: ["整数", "战术图的年份"], phases: ["phase[]", "战术图上有名字的时刻"],
    lonRef: ["{ lon, k }", "经度换算，见「坐标」一节"], outside: ["\"land\"", "图幅外是陆地：碰到图廓的水按湖算；不写＝按海算"],
    waters: ["water[]", "指定过海湖、或起过名的水"], frontStyle: ["\"zone\"", "填了正面的部队画成防区（方框）；不写＝前沿线"],
    climate: ["文本", "气候档，决定配色、林线与雪线"], elevUnitM: ["数", "1 个高程单位合多少米，缺省 2000"], contourM: ["数", "最细等高距（米）"], exag: ["数", "晕渲夸张；不写＝自动"],
    markPx: ["整数", "部队记号的大小（像素）；不写＝自动"], markNames: ["{ sq, ci, tri }", "三种记号形状各代表什么，写进图例"], view: ["{ lon0, lat0, degPerPx0 }", "头一次打开时的中心与缩放"],
    parent: ["对象", `${NOTE_PROG}：从哪张战略图生成的`], vault: ["文本", "笔记库的名字，配合各对象的 link"]
  },
  bbox: { lonMin: ["数", "西"], lonMax: ["数", "东"], latMin: ["数", "南"], latMax: ["数", "北"] },
  calendar: {
    kind: ["\"custom\" | \"earth\"", "earth＝真实公历（1582 年以前按儒略历），日戳是儒略日"], era: ["文本", "纪元前缀，earth 不看"], months: ["整数", "一年几个月"], dpm: ["整数", "每月几天"],
    monthLens: ["整数[]", "每月天数不等时逐月写"], monthNames: ["文本[]", "月名"], hoursPerDay: ["整数", "一天几时，缺省 24"], minutesPerHour: ["整数", "一时几分，缺省 60"]
  },
  water: { lon: ["数", "必填；落在哪片水里就管哪片（四邻连着的算一片）"], lat: ["数", "必填"], kind: ["\"sea\" | \"lake\"", "海的水面是 0，湖的水面取岸上最低处；不写＝照地形数据或图廓推"], 名称: ["文本", "写在水面上"] },
  phase: { t: ["数", "日戳，必填"], 名称: ["文本", "名字"], note: ["文本", "说明"] },
  faction: {
    id: ["文本", "必填，不能重复"], 名称: ["文本", "写在疆域中间"], color: ["#rrggbb", "颜色"], 阵营: ["文本", "自由填写"], owners: ["owner[]", "宗主：这段时间归哪个派系管，疆域填它的颜色；同一个宗主下的不算敌方"], paint: ["paint[]", "疆域，一层一个时段"], noName: ["true", "名字不写在图上"],
    territory: ["文本[]", "影响范围：地点 id 的列表，画成虚线圈"], link: ["文本", "笔记链接"], ...TIMED
  },
  paint: { runs: ["runs", "行程编码的格子，推荐"], cells: ["[lon, lat][]", "逐格的格心坐标，旧写法"], ...TIMED },
  runs: { pd: ["数", "格边（度），用这张图地形网格的格边"], d: ["整数[]", "[行, 起列, 长度, 行, 起列, 长度, …]，行 0 在最南，列 0 在最西"] },
  node: {
    id: ["文本", "必填，不能重复"], 名称: ["文本", "写在图上"], type: ["文本", "见「地点类型」"], lon: ["数", "必填"], lat: ["数", "必填"], faction: ["文本", "归属的派系 id"],
    owners: ["owner[]", "归属随时间变时用它，代替 faction"], certainty: ["文本", "不写＝确证"], radiusKm: ["数", "范围圈的半径"], 字段: ["{ 文本: 文本 }", "自己加的属性，一项一行显示在卡片里"], note: ["文本", "说明"], link: ["文本", "笔记链接"],
    mark: ["文本", "只给标注：战场记号"], fs: ["数", "只给标注：字号，缺省 13"], pin: ["文本", "只给标注：钉在屏幕角 nw / ne / sw / se"],
    evtype: ["文本", "只给事件点：battle / politics / disaster / anomaly / other"], year: ["数", "只给事件点：发生的时刻"], sides: ["文本", "只给战役：对阵双方"], result: ["文本", "只给战役：结果"], ops: ["op[]", "只给战略图的战役：作战线"],
    tacmap: ["对象", `${NOTE_PROG}：它的战术图`], ranges: ["range[]", "战术图：防御火力圈"], vision: ["数", "战术图：视野半径（公里）"], eyeM: ["数", "观察高度（米）"], tgtM: ["数", "视野看的目标离地多高（米）；不写＝地面上的人，雷达看飞机就写飞机的高度"], ...TIMED
  },
  owner: { faction: ["文本", "派系 id；空＝无主（写在派系上＝独立）"], ...TIMED },
  range: { 名称: ["文本", "名字"], km: ["数", "半径（公里），必填"], fire: ["\"direct\" | \"arc\"", "直射按视线裁，曲射按弹道裁；不写＝曲射"], arcDeg: ["数", "曲射的射角"] },
  edge: {
    id: ["文本", "可以不写，打开时补"], type: ["文本", "road / rail / river / trade / wall，必填"], from: ["文本", "起点地点 id，和 to 一起用"], to: ["文本", "终点地点 id"], pts: ["[lon, lat][]", "折线；有它就不看 from / to"],
    名称: ["文本", "写在卡片里，不画在图上"], faction: ["文本", "只给轨道：换成派系色"], widthM: ["数", "河的水面宽（米）"], reverse: ["true", "工事的齿翻到另一侧；缺省在画线方向的左侧"], certainty: ["文本", "不写＝确证"],
    字段: ["{ 文本: 文本 }", "自己加的属性"], note: ["文本", "说明"], ws: ["数[]", "河逐点的宽（米），与 pts 等长"], mz: ["整数[]", `${NOTE_PROG}：逐点的曲流强度`], mzs: ["整数", `${NOTE_PROG}：曲流的种子`], gen: ["true", `${NOTE_PROG}：自动生成的河`], ...TIMED
  },
  op: {
    id: ["文本", "可以不写，打开时补"], kind: ["文本", "attack / defense / trail / supply / fire，必填"], pts: ["[lon, lat][]", "至少两点，必填"], side: ["文本", "派系 id，决定颜色"], troop: ["文本", "哪支部队"], label: ["文本", "写在线旁"], w: ["数", "粗细，1–8"],
    dash: ["true", "虚线：佯动、撤退、推断"], reverse: ["true", "掉头：防线的齿、补给与开火的方向"], ...TIMED
  },
  unit: {
    id: ["文本", "必填，不能重复"], 名称: ["文本", "写在记号旁"], kind: ["文本", "见「兵种」，必填"], faction: ["文本", "派系 id"], track: ["track[]", "航点，至少一个，否则不出现；必填"], strength: ["数", "兵力（人）"], full: ["数", "满编，记号按 当前 ÷ 满编 填色"],
    speed: ["数", "每天走多少公里；不写＝陆行按兵种，水行与飞行不核对行程"], morale: ["0–100", "士气"], org: ["文本", "上级；同派系同名的算一组"], arm: ["文本", "移动方式 land / water / air，只给侦察、指挥、后勤；不写＝陆行"], shape: ["文本", "记号形状 sq / ci / tri"], color: ["#rrggbb", "不写＝派系色"],
    frontKm: ["数", "阵形的正面（公里）"], depthKm: ["数", "纵深（公里）"], range: ["数", "火力半径（公里）；不写＝没有"], fire: ["\"direct\" | \"arc\"", "直射或曲射；不写＝曲射，飞行恒直射"], arcDeg: ["数", "曲射的射角"], vision: ["数", "视野半径（公里），哨探与雷达都算"], eyeM: ["数", "观察高度（米）"], tgtM: ["数", "视野看的目标离地多高（米）；不写＝地面上的人，雷达看飞机就写飞机的高度"], altM: ["数", "飞行高度（海拔，米）"],
    gearT: ["文本", "装备类型，见「装备」"], gear: ["文本", "装备型号，如「T-34」；不写＝只报类型"], gearN: ["数", "装备数"], gearFull: ["数", "装备满编"], lead: ["\"gear\"", "记号以装备数为主"],
    note: ["文本", "说明"], ranges: ["数组", "旧写法，用 range"], ...TIMED
  },
  track: {
    t: ["数", "时刻：战术图是日戳，战略图是年，必填"], lon: ["数", "必填"], lat: ["数", "必填"], st: ["文本", "从这个航点起的状态：march / hold / battle / rout / burn；不写＝在走算行进"], facing: ["数", "朝向：度，正北 0、顺时针；不写＝行进方向"],
    strength: ["数", "从这里起的兵力；不写＝沿用上一次"], gearN: ["数", "装备数，同上"], speed: ["数", "速度，同上"], morale: ["0–100", "士气，同上"], altM: ["数", "飞行高度，同上"], org: ["文本", "改隶；空文本＝脱离上级"], faction: ["文本", "改属；空文本＝无所属"],
    frontKm: ["数", "正面；0＝收起阵形"], depthKm: ["数", "纵深"], range: ["数", "火力半径；0＝没有"], vision: ["数", "视野半径；0＝没有"], arrL: ["0.5–3", "朝向箭头的长短"], arrW: ["1–3", "朝向箭头的粗细"]
  },
  terrain: { lon: ["数", "格心，必填"], lat: ["数", "格心，必填"], t: ["文本", "「地貌」或「地貌/生态」，必填"], step: ["数", "这一块的边长（度）；不写＝1 度"], up: ["true", NOTE_PROG], ...TIMED },
  height: { lon: ["数", "格心，必填"], lat: ["数", "格心，必填"], dh: ["数", "加减多少，单位是 elevUnitM（缺省 2000 米），必填"], step: ["数", "这一块的边长（度）；不写＝1 度"], ...TIMED },
  zone: { climate: ["文本", "气候档，必填"], runs: ["runs", "格子，必填"] },
  decor: { id: ["文本", "必填，不能重复"], lon: ["数", "必填"], lat: ["数", "必填"], kind: ["文本", "见「布景」；自定义印章写 img:资产 id"], size: ["数", "大小"], ...TIMED },
  asset: { id: ["文本", "必填"], name: ["文本", "名字"], src: ["文本", "data: 开头的内嵌图片，外链不画"], w: ["数", "宽（像素）"], h: ["数", "高（像素）"] }
} satisfies Record<string, KeyTable>;

export type Kind = keyof typeof KEYS;

const PLACE: KeyTable = {
  poly: ["[经, 纬][]", "一圈顶点，给个大概就行，边会自动揉碎"], at: ["[经, 纬]", "不写 poly 时：中心"], km: ["数", "不写 poly 时：直径（公里）"]
};
/** 地形描述文件（shape 命令）每一项认得的键；docs/format.md 的表也由它生成 */
export const SHAPE_KEYS = {
  shape: {
    land: ["shapeLand[]", "陆地，别处都是海；不写＝整张图都是陆地"], sea: ["shapeSea[]", "从陆地里再挖掉的海"], seabed: ["shapeSeabed[]", "哪一片海多深：礁滩、深水道"], plain: ["数", "平地多高（米）；不写＝战略图 120、战术图 40"],
    mountains: ["shapeMountain[]", "山脉与山"], areas: ["shapeArea[]", "一片地面：高原、盆地、沙漠、森林"], rivers: ["shapeRiver[]", "河"], lakes: ["shapeLake[]", "湖"],
    seed: ["整数", "换一个数，细部换一个样子，大局不变"], rough: ["0–1", "海岸与山脚揉得多碎；不写＝0.5"]
  },
  shapeLand: { ...PLACE, height: ["数", "岛中间的山多高（米）；不写＝平的"] },
  shapeSea: { ...PLACE },
  shapeSeabed: { ...PLACE, line: ["[经, 纬][]", "或者写一条水道的走向"], width: ["数", "水道宽（公里）；不写＝三格"], depth: ["数", "水深（米），必填"] },
  shapeMountain: {
    名称: ["文本", "写了就在图上添一个同名标注"], line: ["[经, 纬][]", "山脊的走向；某一点想要别的高度就写成 [经, 纬, 米]"], width: ["数", "从这边山脚到那边山脚（公里）；不写＝战略图 200、战术图 5"],
    height: ["数", "最高峰的海拔（米），必填"], ...PLACE, gaps: ["shapeGap[]", "山里的关口"], cover: ["文本", "山上长什么：forest grassland desert marsh"]
  },
  shapeGap: {
    名称: ["文本", "只用在提示里；关城本身另加一个 pass 地点"], at: ["[经, 纬]", "关口在山脊上的位置，通道自动横穿过去"], line: ["[经, 纬][]", "或者自己写通道怎么走"],
    width: ["数", "通道宽（公里）；不写＝两格多一点"], height: ["数", "垭口的海拔（米）；不写＝比山脚高两成多"]
  },
  shapeArea: { 名称: ["文本", "写了就添一个同名标注"], ...PLACE, height: ["数", "这一片地面的海拔（米）；不写＝不动高低"], cover: ["文本", "forest grassland desert marsh"] },
  shapeRiver: {
    名称: ["文本", "必填。图里有同名的河就换掉它的走向"], line: ["[经, 纬][]", "从源头到河口，给几个拐点就行，必填"], widthM: ["数", "河口处的水面宽（米）；不写＝战略图 500、战术图 120。往上游自动收窄"], source: ["数", "源头的海拔（米）；不写＝照地面"]
  },
  shapeLake: { 名称: ["文本", "写了就添一个同名标注"], ...PLACE, level: ["数", "湖面的海拔（米）；不写＝照地面"] }
} satisfies Record<string, KeyTable>;
export type ShapeKind = keyof typeof SHAPE_KEYS;

/** 常写错的键 → 该写的键。按意思猜的，编辑距离够不着；一个键在不同对象上可以指不同的键 */
export const ALIAS: Partial<Record<Kind, Record<string, string>>> = {
  world: { armies: "units", troops: "units", forces: "units", cities: "nodes", places: "nodes", locations: "nodes", points: "nodes", events: "nodes", labels: "nodes", roads: "edges", rivers: "edges", lines: "edges", countries: "factions", nations: "factions", states: "factions", territories: "factions", terrain: "terrainOverrides", arrows: "ops", settings: "meta" },
  meta: { name: "名称", title: "名称", description: "说明", bounds: "bbox", bounding_box: "bbox", radius: "planetRadiusKm", radiusKm: "planetRadiusKm", seed: "genSeed", style: "genStyle", kind: "mapKind", type: "mapKind", start: "span", year: "battleYear", timeline: "span" },
  faction: { name: "名称", owner: "owners", lord: "owners", overlord: "owners", suzerain: "owners", parent: "owners", colour: "color", territories: "paint", layers: "paint", area: "paint" },
  node: { name: "名称", title: "名称", lng: "lon", long: "lon", longitude: "lon", latitude: "lat", x: "lon", y: "lat", owner: "faction", kind: "type", description: "note", 说明: "note", fields: "字段", attrs: "字段", start: "since", end: "until", time: "year", date: "year", t: "year", size: "fs" },
  edge: { name: "名称", kind: "type", points: "pts", path: "pts", coords: "pts", coordinates: "pts", width: "widthM", source: "from", target: "to", start: "from", end: "to", description: "note", owner: "faction" },
  op: { type: "kind", points: "pts", path: "pts", faction: "side", width: "w", dashed: "dash", name: "label", 名称: "label", unit: "troop" },
  unit: { name: "名称", type: "kind", path: "track", waypoints: "track", route: "track", tracks: "track", owner: "faction", side: "faction", size: "strength", troops: "strength", men: "strength", count: "strength", parent: "org", description: "note", 说明: "note", front: "frontKm", depth: "depthKm" },
  track: { time: "t", date: "t", year: "t", lng: "lon", long: "lon", longitude: "lon", latitude: "lat", x: "lon", y: "lat", status: "st", state: "st", heading: "facing", dir: "facing", bearing: "facing", men: "strength" },
  phase: { time: "t", date: "t", name: "名称", 说明: "note" },
  terrain: { terrain: "t", type: "t", size: "step", lng: "lon", x: "lon", y: "lat" }, height: { height: "dh", h: "dh", m: "dh", size: "step", lng: "lon", x: "lon", y: "lat" },
  decor: { type: "kind", lng: "lon", x: "lon", y: "lat" }, owner: { id: "faction", owner: "faction" }, calendar: { type: "kind", daysPerMonth: "dpm", prefix: "era" }
};

/** 地形描述里常写错的键 */
export const SHAPE_ALIAS: Record<string, string> = {
  name: "名称", ranges: "mountains", mountain: "mountains", islands: "land", continent: "land", coast: "land", shoals: "seabed", reefs: "seabed", channels: "seabed", passes: "gaps", pass: "gaps", deserts: "areas", forests: "areas", plateaus: "areas", basins: "areas",
  path: "line", pts: "line", points: "line", ridge: "line", polygon: "poly", center: "at", lonlat: "at", radius: "km", size: "km", diameter: "km", peak: "height", elevation: "height", 高度: "height", wide: "width", t: "cover", terrain: "cover", surface: "level"
};

function dist(a: string, b: string): number {
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const q = [i];
    for (let j = 1; j <= b.length; j++) q[j] = Math.min(q[j - 1] + 1, p[j] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = q;
  }
  return p[b.length];
}
/** 最像 k 的那个：先不分大小写比，再容一两个字母的出入；都不像＝null */
export function nearest(k: string, list: readonly string[]): string | null {
  let best: string | null = null, d = Math.min(3, Math.ceil(k.length / 3) + 1);
  for (const x of list) { const e = dist(k.toLowerCase(), x.toLowerCase()); if (e < d) { d = e; best = x; } }
  return best;
}
/** 早先的键：打开时自动换成现在的写法，新图别用 */
const RADAR = { radar: "vision", radarM: "eyeM", radarTgtM: "tgtM" };
export const OLD_KEYS: Partial<Record<Kind, Record<string, string>>> = { meta: { period: "frontStyle" }, node: RADAR, unit: RADAR, track: { radar: "vision" } };
/** 不认得的键该改成哪个；猜不出＝null */
export const keyHint = (kind: Kind, k: string): string | null => {
  const a = ALIAS[kind]; return (a && Object.hasOwn(a, k) ? a[k] : null) ?? nearest(k, Object.keys(KEYS[kind]));
};
