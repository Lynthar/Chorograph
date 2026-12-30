/* 舆图数据模型类型（对应 v0.14 存档 schema；键名中英混用是历史现状，保持不变）。
   所有对象可带可选 since/until（时间为基底）：战略图存年份，战术图存日戳 T。 */

export type WorldModel = "sphere" | "flat";
export type TerrainMode = "auto" | "plain" | "island" | "sample" | "snapshot";
export type GenStyle = "continent" | "archipelago" | "mono" | "multi" | "isles";
/** 战场模板（core/battlefield）：独立新建的战术战场按它生成地形底稿 */
export type TplKind = "pass" | "valley" | "hills";
/** 气候档（meta.climate）：定陆地配色、林线与雪线（constants.CLIMATE · render/material.climLook），缺键＝出厂配色与雪线、无林线、不随纬度 */
export type Climate = "polar" | "boreal" | "temperate" | "subtropical" | "tropical" | "arid" | "ice";
export type TerrainId =
  | "plain" | "coast" | "hill" | "forest"
  | "desert" | "marsh" | "mountain" | "water";
/* 两轴地形（重构 A）：地貌 × 生态。grid.cells / terrainOverrides.t 存复合串
   "地貌" 或 "地貌/生态"（生态=none 时省略）。旧 8 元 TerrainId 是兼容子集，迁移/派生见 constants.ts。 */
export type Landform = "plain" | "coast" | "hill" | "mountain" | "alpine" | "water";
export type Ecotype = "none" | "forest" | "grassland" | "marsh" | "desert" | "salt";
/** 复合地形串（如 "plain" / "hill/forest" / "plain/marsh"）；旧 TerrainId 亦为合法复合串 */
export type Composite = string;
export type Arm = "land" | "water" | "air";
/** 部队记号的三种形状：方块 / 圆 / 三角 */
export type MarkShape = "sq" | "ci" | "tri";

export interface BBox { lonMin: number; lonMax: number; latMin: number; latMax: number }

export interface CalendarCfg {
  kind?: "custom" | "earth";  // earth=真实地球历法（儒略/格里高利，日戳=JDN）；缺省 custom
  months?: number; dpm?: number;   // custom 用（等长月）；earth 忽略
  era?: string;               // custom 纪元前缀（默认 "SE"）；earth 固定「公元/公元前」
  /* —— 架空历法扩充（2026-08-19 用户点单；2026-08-20 通用化）：全可选，缺键＝旧行为逐位
     （黄金基准锁着）。⚠ 都是 custom 专用，earth 分支一概不读。 */
  monthLens?: number[];       // 不等长月：每月日数（在场即定 months=长度、年长=总和；全等长时退回 months×dpm 旧式）
  monthNames?: string[];      // 月名（如 霜月/苍月）：缺项按「3月」式回退；显示一律走 calendar.monthLabel
  hoursPerDay?: number;       // 每日几时（缺省 24）：也是时间轴细档的步长 1/它 日
  minutesPerHour?: number;    // 每时几分（缺省 60）；时×分＝日内时刻的显示量子
}

/** 战术图 ↔ 战略图 双向链接（meta.parent / ev.tacmap） */
export interface TacParent { map?: string; mapName?: string; event?: string; eventName?: string }

/** 相位（战术图分帧的命名时刻,2026-07 特化）：t=日戳。旧版打开忽略此键=零迁移；
    读取一律走 core/time.phasesOf（过滤坏项+排序,旧档/手编档防御在消费端） */
export interface Phase { t: number; 名称?: string; note?: string }

/** 战术图的经度压缩：图上经度＝lon + (真实经度 − lon) × k。读写一律经 core/geo 的 geoLon / mapLon */
export interface LonRef { lon: number; k: number }

export interface Meta {
  名称?: string;
  说明?: string;
  版本?: string | number;
  更新?: string;              // YYYY-MM-DD（导出/新建时盖章）
  worldModel?: WorldModel;
  planetRadiusKm?: number;
  kmPerDeg?: number;          // 平面世界每度里程；留空按 2πR/360 换算
  bbox?: BBox;
  terrain?: TerrainMode;
  genSeed?: number;
  reliefSeed?: number;        // 起伏种子（core/relief.reliefSeedOf）：缺键＝genSeed，再缺＝1
  genStyle?: GenStyle;
  genVer?: number;            // 生成器版本（缺键＝v1；2＝core/gen2，风格取 mono/multi/isles）
  genLand?: number;           // v2「陆地占比」滑杆 0..1（在所选风格的区间内取；缺键＝中值）
  genMtn?: number;            // v2「山地多少」滑杆 0..1（抬升带的条数与强度；缺键＝中值）
  genIsl?: number;            // v2「近岸岛多少」滑杆 0..1（单块、多块大陆外的近岸岛带强度，群岛不读；缺键＝中值）
  genRiv?: number;            // v2「河流多少」滑杆 0..1（起画水量；只定建图时画进 edges 的河，不进地形键；缺键＝中值）
  genWater?: number;          // v2「水量」滑杆 0..1（河宽按水量乘的倍数；同上）
  vault?: string;
  tpl?: TplKind;              // 战场模板：这张战术图的地形底稿建图时按它生成（存在 terrainSnap 里，之后不重算）；缺键＝不是模板图
  tplSeed?: number;           // 战场模板的种子（同上；「以此参数新建」照它预填）
  mapKind?: "tactical";
  outside?: "land";           // 图幅外是陆地：碰到图幅边、没指定过的水按内陆湖定水面，图幅外铺纸色（缺键=海）
  waters?: WaterMark[];       // 图上指定过海湖、或起过名的水，一片一条（core/waters.seaOf）
  period?: "modern";          // 时代（战术图）：现代解锁雷达等近现代账目；缺键＝古代＝既有图一字不变。⚠ 与 calendar.era（纪元前缀）无关
  climate?: Climate;          // 气候档：陆地配色、林线与雪线，球面图再随纬度在图幅内变化（缺键=出厂配色、2050 m 雪线、无林线，旧图观感不变）
  erode?: "base" | "none";    // 侵蚀计算档（core/erode.erodeMode）：缺键＝自动（涂改后自动重算，旧图逐位不变）；base＝手动（只侵蚀 world.baseOverrides 记的那份，之后的涂改叠在其上）；none＝不侵蚀
  erodeVer?: number;          // 侵蚀的版本章（core/constants.ERODE_STAMP，建图时盖）：缺键＝没盖章的旧图，侵蚀逐位照旧
  marchVer?: number;          // 行程账的版本章（core/units.MARCH_STAMP，建图时盖）：缺键＝没盖章的旧图，行程照旧口径算
  calendar?: CalendarCfg;     // 战术图历法（默认 12 月 × 30 日）
  parent?: TacParent;
  lonRef?: LonRef;            // 战术图的经度压过（导入高程、从球面母图生成）：读数与键入的经度按它换回真实经度；缺键＝没压过
  battleYear?: number;       // 战术图对应的战役年份
  span?: [number, number];    // 用户在时间轴上设的起止（战略图＝年、战术图＝日戳），压过 tacSpan；缺键＝按内容。读取一律走 core/time.yearRangeOf
  tacSpan?: [number, number]; // 战术图时间轴默认范围（日戳）
  phases?: Phase[];           // 战术图相位（分帧命名时刻;导航与批量出图锚点）
  gridN?: number;             // 地形网格横向列数（创建时按 core/grid.autoGridN 盖章＝图的尺度身份；缺键=自动档；手编值照写、钳到各自域内）
  relief?: number;            // 程序化地势起伏幅度 0..1（缺省=无——旧图高程场逐位不变）
  elevUnitM?: number;         // 1 抽象高程单位 = 多少米（缺省 2000；等高距/光标高程换算用）
  contourM?: number;          // 最细等高距（米）：缩放自适应 ×2 阶梯的锚/下限；缺省 10m
  exag?: number;              // 晕渲夸张：放大看时坡度按真实值的几倍打光（EXAG_RANGE 内）；缺键＝按格边自动（只动观感）
  markPx?: number;            // 部队记号大小（直径 px，MARK_PX 内的整数）：有＝手动定值、不随缩放；缺键＝自动（随缩放在 9–12 px 间）
  markNames?: Partial<Record<MarkShape, string>>;   // 三种记号形状各代表什么（用户约定，填了的才进出图的图例）；缺键＝没约定
  view?: { lon0: number; lat0: number; degPerPx0?: number; degPerPx?: number };   // 世界默认视角（数据惯例用 degPerPx0；会话快照用 degPerPx）
}

export interface Timed { since?: number | null; until?: number | null }

/** 可靠性分级（2026-07 特化柱B）：真史复原的诚实性语汇，只落地点与连线。
    **缺键＝确证＝现渲染逐位不变**（确证不落盘，旧档零迁移）；未知值同确证。 */
export type Certainty = "inferred" | "legend";

export interface Owner extends Timed { faction?: string | null }

/** 涂域行程编码（2026-08-13 涂域与地形同格批）：d=[行 j, 起列 i0, 长 len, …] 三元组，
    行列按**编码时**的涂域格边 pd（自记＝跨密度可重栅格化，与旧坐标对同一性质）。
    存档**读旧写新**：旧档 cells 照读；新落笔/新烘焙的层写 runs——涂域格与地形格同粒后，
    满涂一张 140km 图的坐标对要 ~50MB，runs 只要 ~25KB。 */
export interface PaintRuns { pd: number; d: number[] }

export interface PaintLayer extends Timed { cells?: [number, number][]; runs?: PaintRuns }

/** 气候分区的一档（world.climateZones，战略图专有）：runs 照涂域行程编码；一格只属一档、不带时段 */
export interface ClimateZone { climate: Climate; runs: PaintRuns }

export interface Faction extends Timed {
  id: string; 名称?: string; color?: string; 阵营?: string;
  owners?: Owner[];            // 宗主沿革：这段时间归哪个派系管（与地点的归属沿革同一种，读法 core/time.headsAt）
  territory?: string[];        // 显式影响范围=地点 id 列表（虚线圈；非领土）
  paint?: PaintLayer[];
  noName?: true;               // 名字不写在图上（涂域拿来标别的、不是谁的地盘时）
  link?: string;
  [k: string]: unknown;
}

/** 作战线：攻势线与防线只在战略图上新画（挂在战役事件点上）；防线、轨迹与补给线在战术图上是独立的线（world.ops）。
    旧战术图里挂在事件点上的攻势线照旧显示、能删、不能改 */
export interface Op extends Timed {
  id?: string;      // 同 Edge.id
  kind: "attack" | "defense" | "trail" | "supply" | "fire";   // supply＝补给线：只是标注，画线方向＝补给流向，不判通断；fire＝开火线：画线方向＝射击方向（两种都用 reverse 掉头）
  pts: [number, number][];
  side?: string | null; troop?: string; label?: string; w?: number; reverse?: boolean;
  dash?: boolean;   // 虚线（佯动/隐蔽机动/撤退/复原推断）
  /* since/until（自 Timed）：分相位显隐——挂在事件点上的缺省＝只在事件当年/当日显示（旧语义），独立的线缺省＝一直显示 */
}

/** 标注可带的战场记号（core/constants.NOTE_MARKS 的键） */
export type NoteMark = "fire" | "sunk" | "death" | "strike";

export interface WorldNode extends Timed {
  id: string; 名称?: string;
  lon: number; lat: number;
  type: string;
  faction?: string | null;
  owners?: Owner[];
  certainty?: Certainty;      // 可靠性（柱B）：缺键=确证；推断=虚描、传说=虚描+淡显+「?」
  radiusKm?: number;
  字段?: Record<string, string>;
  note?: string; link?: string;
  /* 标注（type:"label"）专属：自由文本注记（钟点/风向/兵力/史料争议…；名称=文本，可多行） */
  mark?: NoteMark;            // 战场记号：剪影画在锚点上、文字在右边（文字可空）；屏幕角标注不画
  fs?: number;                // 字号 px（缺省 13；11=小注 17=标题）
  pin?: string;               // 屏幕角固定（nw/ne/sw/se）：帧标题/图注块——不随地图平移，按时段轮换
  /* 事件点（type:"event"）专属 */
  evtype?: string; year?: number; sides?: string; result?: string;
  ops?: Op[];
  tacmap?: { id?: string; file?: string; name?: string };
  /* 战术图地点的视域（同部队各键语义；炮台/雷达站只是记号，任何地点都可填） */
  ranges?: NodeRange[];       // 防御火力多圈：每圈各自直射/曲射
  vision?: number;            // 视野半径 km（按视线裁）
  eyeM?: number;              // 观察高度 m；缺键＝core/units.nodeEyeM 按类型
  radar?: number;             // 雷达探测半径 km（现代图）
  radarM?: number;            // 天线高度 m；缺键＝RADAR_M
  radarTgtM?: number;         // 假定目标高度 m；缺键＝RADAR_TGT_M
  [k: string]: unknown;
}

/** 地点的一个火力圈：fire 缺键＝曲射（按射角弹道裁），arcDeg 缺键＝ARC_DEG */
export interface NodeRange { 名称?: string; km: number; fire?: "direct" | "arc"; arcDeg?: number }

export interface Edge extends Timed {
  id?: string;                 // 存档里可以不写，打开与入库时补（core/world.normalizeWorld）；选中、撤销后找回与删改都按它认
  from?: string; to?: string;  // 连两个地点的边必填；自由折线用 pts、两端皆无
  pts?: [number, number][];    // 自由折线（[lon,lat]…，各线型都能用，有它就不看 from/to）：河流经 Chaikin 柔化，其余原样折线
  type: "road" | "rail" | "river" | "trade" | "wall";   // rail=轨道（铁路一类）、wall=工事（壁垒/长城/堑壕/岸线）；只有 road 进寻路
  名称?: string;
  faction?: string | null;    // 轨道归谁：黑白相间的深色换成派系色（别的线型不看它）
  widthM?: number;            // 河流真实水面宽（米）：按地理尺度渲染线宽（缺省=样式底宽 2.6px）
  ws?: number[];              // 逐点水面宽（米，与 pts 等长）：生成的河沿程变宽；表单改了 widthM 就删（改成整条一个宽）
  mz?: number[];              // 逐点曲流强度（整数 0..MZ_MAX，与 pts 等长）：渲染端照它在折线上合成弯道（生成的河不合成）；表单的曲流档改它、改宽不删
  mzs?: number;               // 曲流的种子（整数）：没写按首点坐标定；动过首点的河记下原来的，免得整条河的弯换一套
  gen?: true;                 // 生成器画的河：改了生成参数时只替换带它的；用户一改就删（改过的河归用户）
  reverse?: boolean;          // 工事齿面翻转：缺省齿在画线方向左侧（同作战线防线齿之例；岸线惯例＝齿朝水）
  certainty?: Certainty;      // 可靠性（柱B）：缺键=确证；推断/传说走虚线+淡显（同地点之规）
  字段?: Record<string, string>;
  note?: string;
  [k: string]: unknown;
}

export interface Decor extends Timed {
  id: string; lon: number; lat: number; kind: string; size?: number;   // kind="img:<assetId>"=自定义印章，否则内置矢量
}

/** 自定义印章资产（每图内嵌 base64；上传即降采样 ≤256px WebP-alpha）。decor 以 kind:"img:<id>" 引用；
    浏览器印章池（localStorage 跨图复用）见 app/stamps.ts。 */
export interface Asset { id: string; name?: string; src: string; w: number; h: number }

export interface TerrainOverride extends Timed {
  lon: number; lat: number; t: Composite;   // 复合串（"地貌"/"地貌/生态"；旧 TerrainId 是兼容子集，建格时经 canonComposite 归一）
  step?: number;              // 涂改块尺寸（战术图继承的战略图涂改=1°粗块）
  up?: true;                  // 造山顺带改的地貌：「擦回原样」擦掉这一格的手雕高程时一起退回去
}

/** 记着的一片水：lon / lat 落在哪片水里就管哪片，落在陆上的不起作用。kind 缺键＝没指定，照地形数据或图廓推；两样都没有的不存 */
export interface WaterMark { lon: number; lat: number; kind?: "sea" | "lake"; 名称?: string }

/** 高程涂改（渲染层专用；不影响地形类型/寻路）：图章盒内加性叠加 dh（抽象单位，elevUnitM 换算米） */
export interface HeightOverride extends Timed {
  lon: number; lat: number; dh: number;
  step?: number;              // 图章尺寸（同 TerrainOverride 语义；战术图继承的战略图涂改=1°粗块）
}

/** 画抬升（v2 战略图的高程笔，core/gen2.gen2Uplift）：这一格要长成多高的山或压成多低的盆，地形由中尺度稳态与收尾解出。
    只记输入不记结果——解随求解过程变，存档存了结果就再也对不上同一份输入。peakM 与 floorM 恰有一个 */
export interface UpliftOverride extends Timed {
  lon: number; lat: number;
  peakM?: number;             // 目标峰高（米，> 0）：所在连通涂抹区的最高点标定到区内最大的这个值
  floorM?: number;            // 目标盆底（米，可为负）：所在连通涂抹区的最低点标定到区内最小的这个值
  step?: number;              // 图章尺寸（同 HeightOverride）
}

/** 侵蚀看到的涂改（手动档才读，读端只有 core/erode.erodeBasis）：三轴各一份上次侵蚀时的涂改，缺哪一轴＝那一轴与现状相同。
    整个键缺＝地貌取现状、高程与抬升不进侵蚀（这个键出现之前存的手动档图就是这样读的）。数组写进来之后不许原地改——host 按引用认它 */
export interface BaseOverrides { terrain?: TerrainOverride[]; height?: HeightOverride[]; uplift?: UpliftOverride[] }

export interface TrackPt {
  t: number; lon: number; lat: number;
  st?: string;                // 状态（UNIT_STATUS 键）：自该航点起生效到下一航点；缺省＝在走就算行进，否则常态。standoff 是旧档的「对峙」，只读
  facing?: number;            // 朝向（度，0=正北顺时针）：同 st「自该航点起生效」之规；缺省=行进方向
  arrL?: number;              // 朝向箭头的长短（倍数，ARR_L 内）：同 st「自该航点起生效」之规；缺省＝1
  arrW?: number;              // 朝向箭头的粗细（倍数，ARR_W 内）：同上
  /* 逐航点存量（2026-07-30）：兵力/速度/士气随时间变——伤亡、分兵合流、强行军、士气起落。
     ⚠ 语义与 st 不同：st 缺省＝常态（每航点各自声明），这三样是**存量**，缺省＝「没变」，
     由 unitStrengthAt/unitSpeedAt/unitMoraleAt 向前回溯最近一次声明，都没有才回落部队级基线。 */
  strength?: number;          // 兵力（人）
  gearN?: number;             // 装备数（名字在 Unit.gear）；0＝一件不剩
  speed?: number;             // 行军速度 km/日
  morale?: number;            // 士气 0–100
  altM?: number;              // 飞行高度（海拔 m）：同为存量；航点间按两端生效值线性插值（core/units.unitAltAt）
  /* 下面七样也是存量：没声明＝沿用上一次声明，都没有才回落部队上的同名基线；数值 0 与空串＝明写成「没有」。
     读端只经 core/units 的 unitOrgAt / unitFactionAt / unitFootKmAt / unitFireKmAt / unitVisionKmAt / unitRadarKmAt */
  org?: string;               // 上级：自该航点起改隶；""＝脱离上级
  faction?: string;           // 阵营（派系 id）：自该航点起改属；""＝无所属
  frontKm?: number;           // 正面 km；0＝收起阵形（只画记号）
  depthKm?: number;           // 纵深 km；0＝按正面 ÷ DEPTH_RATIO
  range?: number;             // 火力半径 km；0＝没有火力
  vision?: number;            // 视野半径 km；0＝没有
  radar?: number;             // 雷达探测半径 km；0＝没有
}

export interface Unit extends Timed {
  id: string; 名称?: string;
  kind: string; arm?: Arm;
  /* 兵力/速度/士气三者都是**基线**：航点上未声明的时段用它；string 仅旧档未经 normalizeWorld 的只读回退 */
  strength?: string | number;
  speed?: number;             // 可覆速度 km/日（缺省用兵种表默认 v）
  morale?: number;            // 士气 0–100（缺省＝未记录，不显示不落盘）
  faction?: string | null;
  org?: string;               // 上级（自由文本，如「第 I 军」）：同阵营同名的部队在图上按一组汇总；读端只经 core/units.unitOrg
  shape?: MarkShape;          // 记号形状（含义由用户约定，见 Meta.markNames）；缺键＝方块，读端只经 core/units.unitShape
  full?: number;              // 满编（人）：记号按 当前 ÷ 满编 填色；缺键＝取兵力基线，读端只经 core/units.unitFull
  /* 装备：人数之外的一项数，从不与人数相加。读端只经 core/units 的 unitGear / unitGearAt / unitGearFull / unitMainAt */
  gear?: string;              // 名字（自由文本，如「坦克」「船」）；缺键＝「装备」。合计按它分开
  gearN?: number;             // 数量的基线：航点上未声明的时段用它
  gearFull?: number;          // 装备满编；缺键＝取数量基线
  lead?: "gear";              // 记号的填充与单支的标签以装备为主；缺键＝以人数为主（没记人数的看装备）
  color?: string;             // 部队自己的颜色（#rrggbb）；缺键＝所属派系色
  track: TrackPt[];
  ranges?: { 名称?: string; km: number }[];   // 旧多圈火力（v0.14 遗留）：只读回退——渲染取首条，表单保存归一为 range
  range?: number;             // 火力投射半径 km（与 vision 同机制：数字输入+圈上手柄拖动、拖近零清除）
  vision?: number;            // 视野/侦察半径 km（浅色半透明圆；选中后圈左手柄可拖动调节）
  /* 视域：视野圈按视线裁；火力圈直射按视线裁、曲射按固定射角的弹道裁（缺键＝曲射 45°）。 */
  fire?: "direct" | "arc";    // 直射＝火力圈按视线裁、曲射＝按射角弹道裁；缺键＝按兵种缺省（FIRE_DIRECT_KIND，古代兵种一律曲射）
  arcDeg?: number;            // 曲射射角（度，0–90 开区间）；缺键＝ARC_DEG（core/units.unitArcDeg）
  eyeM?: number;              // 观察高度（地面以上，米）；缺键＝兵种缺省（core/units.unitEyeM）
  /* 雷达（现代战术图 meta.period==="modern" 才出表单行与图层）：视线判定换折射系数 1/4，眼位＝天线高度，目标＝假定高度 */
  radar?: number;             // 探测半径 km（缺键＝无雷达）
  radarM?: number;            // 天线高度 m；缺键＝RADAR_M
  radarTgtM?: number;         // 假定目标高度 m；缺键＝RADAR_TGT_M
  altM?: number;              // 飞行高度基线（海拔 m，飞行部队）：航点与基线都没有＝不判视线
  /* 阵形足印：正面宽与纵深（km），缺省＝无足印。放大到正面够宽（render/unitlayout.BAR_MIN_PX）才另画前沿线，记号贴在线后 */
  frontKm?: number;
  depthKm?: number;           // 缺省＝正面 ÷ DEPTH_RATIO
  note?: string;
  [k: string]: unknown;
}

/**
 * 母图快照：从战略图生成战术图时存下的地形底稿（core/snap 编解码；写进去之后不许原地改，按对象引用记忆）。
 * - bb / step / cols / rows：类别栅格的范围、格边（度）与行列数，行自南起
 * - names / runs：类别表（复合地类串）与行程 [类号, 长度, …]，行主序连续
 * - sea：names 里代表海的那个水类的下标（−1＝没有海）；别的水类是湖
 * - hstep / hcols / hrows / h：基底高程样点的间距（度）、行列数与 base64 的 Float32LE（米）；样点在格心、原点同 bb，水域上的样点存水面（第四版存床面）
 * - q：有它＝h 换成紧凑存法，高程取整到 1/q 米（core/snap.packSnap）；缺键＝Float32LE
 * - riv：带过来的河在这份底稿上的河道（见 SnapRiv）；没有河＝缺键
 * - v：读法版本，生成时盖章。缺键＝第一版：地貌被涂改换掉的格回到那种地貌的类型高度，谷底格照单全收高程涂改。
 *   2＝换掉地貌的格以当地基准面为底（core/snap.snapBase），谷底格换了地貌仍是谷底，高程涂改不让河上坡（core/elev.floorPaint）
 *   3＝第二版之上，原是水的格换成陆地时以那片水的水面为底（core/snap.snapFillBase），地貌高度另按「剩下的水也当平原」算
 *   4＝第三版之上，水域上的样点存床面（海底、湖底；没有床面数据的存 NaN，读作类型深度）：水面由展开时推（海 0，湖取挨着它的陆样点的最低值），水格的床面按离水面多深给
 * - src："import"＝导入的高程（设置里「地形初稿」显示的名字）；缺键＝从母图或战场模板生成的
 */
export interface TerrainSnap { bb: BBox; step: number; cols: number; rows: number; names: string[]; sea: number; runs: number[]; hstep: number; hcols: number; hrows: number; h: string; q?: number; riv?: SnapRiv; v?: 2 | 3 | 4; src?: "import" }
/**
 * 快照里的河道：展开时沿它刻出河谷，侵蚀把它压过的格当基准面。
 * - n：各条河道的顶点数（自上游向下游）
 * - d：全部顶点连排的 base64 Float32LE，每点 [x, y, 谷底高程 m, 谷底半宽 m]；x / y 自 bb 西南角起、以 step 为单位
 * - cellM：快照一格的边长（米）；slope：谷坡（米/米）
 */
export interface SnapRiv { n: number[]; d: string; cellM: number; slope: number }

export interface World {
  meta: Meta;
  factions: Faction[];
  nodes: WorldNode[];
  edges: Edge[];
  decor: Decor[];
  terrainOverrides: TerrainOverride[];
  heightOverrides?: HeightOverride[];   // 可选（不入 normalizeWorld 数组清单——旧档形状不变）
  upliftOverrides?: UpliftOverride[];   // 画抬升（可选键，缺省不落盘——同 heightOverrides；只在 v2 战略图上生效）
  baseOverrides?: BaseOverrides;        // 手动档下侵蚀看到的涂改（可选键；见 BaseOverrides）
  upliftDraft?: UpliftOverride[];       // 造山 / 造盆地涂了还没应用的目标（整份，将替换 upliftOverrides）：只画示意、不进地形；与已应用的相同就不留这个键
  units: Unit[];
  ops?: Op[];                           // 战术图上独立的线（防线、轨迹与补给线，不挂事件点；可选键，缺省不落盘）
  assets?: Asset[];                  // 自定义印章资产（可选键，缺省不落盘——同 heightOverrides）
  climateZones?: ClimateZone[];         // 气候分区（core/climzone；可选键，缺省不落盘；只进观感）
  terrainSnap?: TerrainSnap;            // 母图快照（见 TerrainSnap；meta.terrain === "snapshot" 的图读它；可选键，缺省不落盘）
  genRiverOff?: number[];               // 删掉或改过的生成河经过的格（升序格号，按这张图的地形网格）：重抽时过半的格落在这里的河不画；生成参数换了就清
  [k: string]: unknown;
}

/** 旧代码多处的兜底 bbox（地形网格/涂域/程序化生成共用） */
export const DEFAULT_BBOX: BBox = { lonMin: 82, lonMax: 130, latMin: 22, latMax: 54 };
