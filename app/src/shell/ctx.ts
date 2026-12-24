/* 外壳共享可变态：原 main.ts 顶层散置的 let 集中为单一 ctx 对象，
   host/library/pointer/frame/boot 各 shell 模块经同一引用协作（原地读写，无副本无广播）。
   刻意不进 signals（对齐 app/state.ts 头注）：相机 view / 网格 grid 拖拽与 rAF 每帧读写，
   普通对象直读；低频 UI 态才走 signals。 */
import type { Meta } from "../core/types.ts";
import type { Grid } from "../core/grid.ts";
import type { ElevField, RuleField } from "../core/elev.ts";
import type { ViewState } from "../core/projection.ts";
import type { ShownTerrain, TerrainRenderer } from "../render/renderer.ts";
import type { Library } from "../data/library.ts";
import type { DirHandleLike, FolderCache } from "../data/folder.ts";
import type { TileLayer } from "../core/tiles.ts";
import type { RouteClient } from "../worker/routeClient.ts";
import type { FrameRect } from "../core/frame.ts";

/** File System Access 目录句柄（权限方法 TS lib.dom 未收录，结构化补声明；实体来自
    showDirectoryPicker / IndexedDB 持久化的句柄，folder.ts 各函数按 DirHandleLike 消费）。 */
export interface FolderHandle extends DirHandleLike {
  queryPermission(opts: { mode: "read" | "readwrite" }): Promise<PermissionState>;
  requestPermission(opts: { mode: "read" | "readwrite" }): Promise<PermissionState>;
}

export interface ShellCtx {
  readonly canvas: HTMLCanvasElement;
  readonly ov: HTMLCanvasElement;
  readonly routeClient: RouteClient;
  /** 设备像素比。resize 时重读——浏览器缩放/拖到不同 DPI 屏后 devicePixelRatio 会变，常量则地图发虚 */
  DPR: number;
  /** 当前世界 meta；无世界数据时=程序化兜底参数。世界对象整体更换（撤销/导入替换）时由 boot 的 effect 同步引用 */
  meta: Meta;
  /** 相机（对象身份稳定，各模块原地改字段） */
  readonly view: ViewState;
  grid: Grid | null;
  /** 高程场（含几何；底栏光标高程/等高线/晕渲同源）。rebuild 先落粗格（同步、旧行为），
      relief>0 的图随后由 Worker 侵蚀重铸成细分场换入（core/erode，异步细化） */
  elevField: ElevField | null;
  /** 规则场：规则与光标读数的**唯一**读取源——工作档侵蚀场（预算按图种是常量＝同一存档在任何机器、
      任何时刻同值），落地前为粗格场。精修档只进 elevField、永不进它：精修预算随本机内存分档，
      读它＝读数随机器变，规则引擎建不到它上面。 */
  ruleField: RuleField | null;
  /** 分块精修的块层（只进画面，同 elevField 的精修档；规则场与读数不读它）：host 的分块管理器独写，null＝没有块 */
  tileLayer: TileLayer | null;
  /** 屏上那份粗格场所出的水面（host 每次重建写，与 grid 成对）：湖面随高程涂改变，读水面的都读它，别自己按 Grid 取 */
  wsurf: Float32Array | null;
  /** 屏上画着的那份地形（host 上传时写）：标在线上、水面上的数字读它，不读 grid / wsurf / ruleField——「屏上先不动」期间那几样已经是新的 */
  shown: ShownTerrain | null;
  /** 地形渲染器（boot 后台建、host.attachRenderer 接上，之前为空——着色器冷缓存时要编十几秒；无 WebGL2 自动退 CPU 瓦片） */
  R: TerrainRenderer | null;
  /** `${mapId}@${year}@${gridVer}`——年份/换图/地形改动重建网格的去重键 */
  builtFor: string | null;
  /** 同步重画一帧（frame 启动时挂入；host.resize 设完画布尺寸立即调用——
      设 canvas 宽高即清屏，若等下一帧 rAF 补画，检查器滑开/收起期间 ResizeObserver 逐帧清屏＝空白帧闪烁）。
      full＝涂域环一次算全（出图要完整）；缺省按帧限时、没算完的由帧循环续画；chrome＝图名、比例尺、角标注排在哪个框里（整幅出图用） */
  repaint: ((full?: boolean, chrome?: FrameRect) => void) | null;
  /** 开着的图换了网格几何、又有东西要算（设置里改图幅，及它的撤销 / 重做）：host 报给外壳盖加载页。
      不接＝画面先换成粗格帧、算完再变一次 */
  onReframe: (() => void) | null;
  /* —— 图库+ 自动保存共享态 —— */
  lib: Library | null;
  mapId: string | null;
  /** 当前图「本标签上次见到的版本」（浏览器库＝条目 updatedAt，文件夹库＝文件 mtime）：
      开图时记下、每次落盘后更新，写入前据此做陈旧写入守卫（data/guard.ts）。
      null＝不知情（迁移/读不到版本），守卫一律放行。 */
  baseVer: number | null;
  source: "browser" | "folder";
  folderDir: FolderHandle | null;
  fcache: FolderCache;
  /** 启动提示（旧档迁移/文件夹重授权），底栏 ☂ 显示 */
  bootNote: string;
  savedAt: Date | null;
  saveErr: { message?: unknown } | null;
  /** 开始界面（图库）可见 */
  libOpen: boolean;
}

export function createShellCtx(canvas: HTMLCanvasElement, ov: HTMLCanvasElement, routeClient: RouteClient): ShellCtx {
  return {
    canvas, ov, routeClient,
    DPR: Math.max(1, devicePixelRatio || 1),
    meta: { terrain: "auto", genSeed: 1234, genStyle: "continent" },
    view: { lon0: 106, lat0: 38, degPerPx: 0.06 },
    grid: null, elevField: null, ruleField: null, tileLayer: null, wsurf: null, shown: null, R: null, builtFor: null, repaint: null, onReframe: null,
    lib: null, mapId: null, baseVer: null, source: "browser", folderDir: null, fcache: {},
    bootNote: "", savedAt: null, saveErr: null, libOpen: false
  };
}
