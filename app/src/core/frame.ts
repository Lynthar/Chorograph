/* 图幅（图廓以内）：地图只在这里有内容，图廓外是纸。
   判据只有本文件一处——遮罩、图廓线、拾取门、落点钳制、相机取景都从这里取，各写各的就是「画的和点的不是一回事」。 */
import { toRad, wrapLon } from "./geo.ts";
import { project, viewCosK, visibleWorldCopies, VIEW_LAT_MAX, type Camera, type ViewState } from "./projection.ts";
import { DEFAULT_BBOX, type Meta } from "./types.ts";

/** 图幅范围。sphere＝球面（经度按 360° 周期比较）；wrap＝球面且经跨满 360°，经向无边、只有上下两条图廓 */
export interface Frame {
  lonMin: number; lonMax: number; latMin: number; latMax: number;
  sphere: boolean; wrap: boolean;
}

/** 屏幕上的一块图幅（CSS 像素，y0 在上）；wrap 图的 x0/x1 为 ∓Infinity */
export interface FrameRect { x0: number; y0: number; x1: number; y1: number }

/** 贴边容差（度）：存档坐标是四位小数，钳到图廓上的点舍入后可能出去半个末位，不能因此判到图外 */
const EPS = 1e-4;

/** 取景的余量（占图幅与视口里较小的那个的比例）：装不下时图廓边至多进到视口内这么多，装得下时图幅至多出视口这么多 */
export const FRAME_SLACK = 0.25;
/** 对着一点缩小时图幅至少还露这么多（同一个比例）：再少就挡住，不让人把图缩丢在屏角 */
export const FRAME_KEEP = 0.125;

/** 缺 bbox 与网格同取 DEFAULT_BBOX——图廓与地形用两个缺省就是两个框 */
export function mapFrame(meta: Meta | undefined): Frame {
  const m = meta || {}, bb = m.bbox || DEFAULT_BBOX;
  const sphere = m.worldModel !== "flat";
  return { lonMin: bb.lonMin, lonMax: bb.lonMax, latMin: bb.latMin, latMax: bb.latMax,
    sphere, wrap: sphere && bb.lonMax - bb.lonMin >= 360 - EPS };
}

/** 经度相对 lonMin 的偏移，球面折进 [0, 360) */
function lonOffset(f: Frame, lon: number): number {
  const u = lon - f.lonMin;
  return f.sphere ? ((u % 360) + 360) % 360 : u;
}

export function inFrame(f: Frame, lon: number, lat: number): boolean {
  if (!(lat >= f.latMin - EPS && lat <= f.latMax + EPS)) return false;
  if (f.wrap) return true;
  const u = lonOffset(f, lon);
  return (u >= -EPS && u <= f.lonMax - f.lonMin + EPS) || (f.sphere && u >= 360 - EPS);
}

/** 钳进图幅：纬度夹到上下图廓；经度夹到最近的那条经向图廓（球面按 360° 周期取近的一侧，结果折回 [-180,180)） */
export function clampToFrame(f: Frame, lon: number, lat: number): [number, number] {
  const la = Math.max(f.latMin, Math.min(f.latMax, lat));
  if (f.wrap || inFrame(f, lon, la)) return [lon, la];
  if (!f.sphere) return [Math.max(f.lonMin, Math.min(f.lonMax, lon)), la];
  const past = lonOffset(f, lon) - (f.lonMax - f.lonMin);   // 越过东图廓多少度；绕到西图廓还差 360−偏移
  return [wrapLon(past <= 360 - lonOffset(f, lon) ? f.lonMax : f.lonMin, false), la];
}

/** 图幅正中的视中心 */
export function frameCenter(meta: Meta | undefined): { lon0: number; lat0: number } {
  const f = mapFrame(meta);
  return { lon0: (f.lonMin + f.lonMax) / 2, lat0: (f.latMin + f.latMax) / 2 };
}

/** 一个轴上的取景（half＝半个视口，与 c 同为度）：图幅与视口里较小的那个，至多有 FRAME_SLACK 那么一份落在外面；装得下装不下同一条式子，缩放跨过去不跳。
    给了 now（现在的视心与半个视口）就只挡不推：现在已经在范围外的不拉回来，只不许更远；绕着图幅里看得见的一点缩放不算往外走，露不到 FRAME_KEEP 才挡 */
function fitAxis(c: number, half: number, lo: number, hi: number, now?: { c: number; half: number }): number {
  const m = Math.min(hi - lo, 2 * half), out = half - (1 - FRAME_SLACK) * m;
  let a = lo - out, b = hi + out;
  if (now) {   // 放大时最远是那条图廓边留在屏上原处，缩小时最远是视口边上那一点留在原处；缩放没变，两样都等于 now.c
    const k = half / now.half, g = half - now.half, keep = half - FRAME_KEEP * m;
    a = Math.min(a, lo + k * (now.c - lo), Math.max(now.c - g, lo - keep));
    b = Math.max(b, hi + k * (now.c - hi), Math.min(now.c + g, hi + keep));
  }
  return Math.max(a, Math.min(b, c));
}

/** 相机取景：在 clampView 之后调。w/h＝可见区 CSS 像素；球面结果经度折回 [-180,180)、纬度守 ±VIEW_LAT_MAX。
    now＝现在的视角，在同一张图上接着挪动、缩放时给（只挡不推，见 fitAxis）；center＝图幅装得下的轴停在正中。两样都不给＝只钳进范围 */
export function frameView(view: ViewState, meta: Meta | undefined, w: number, h: number, how: { now?: ViewState; center?: boolean } = {}): { lon0: number; lat0: number } {
  const f = mapFrame(meta), now = how.now, mid = (f.lonMin + f.lonMax) / 2;
  const halfLat = (v: ViewState): number => h / 2 * v.degPerPx, halfLon = (v: ViewState): number => w / 2 * v.degPerPx / (f.sphere ? Math.cos(toRad(v.lat0)) : 1);
  const rest = (c: number, half: number, lo: number, hi: number): number => how.center && hi - lo <= 2 * half ? (lo + hi) / 2 : c;
  const hy = halfLat(view);
  let lat0 = fitAxis(rest(view.lat0, hy, f.latMin, f.latMax), hy, f.latMin, f.latMax, now && { c: now.lat0, half: halfLat(now) });
  if (f.sphere) lat0 = Math.max(-VIEW_LAT_MAX, Math.min(VIEW_LAT_MAX, lat0));
  if (f.wrap) return { lon0: view.lon0, lat0 };
  const hx = halfLon({ ...view, lat0 }), turns = (d: number): number => f.sphere ? 360 * Math.round(d / 360) : 0;
  const s = turns(view.lon0 - mid);   // 取离视心最近的那份图幅拷贝，now 也折到同一圈里
  const lon0 = s + fitAxis(rest(view.lon0 - s, hx, f.lonMin, f.lonMax), hx, f.lonMin, f.lonMax, now && { c: now.lon0 + turns(view.lon0 - now.lon0) - s, half: halfLon(now) });
  return { lon0: f.sphere ? wrapLon(lon0, false) : lon0, lat0 };
}

/** 相机（带 lonShift＝其中一份世界拷贝）下那份图幅的屏幕矩形；满经跨的图东西无界 */
export function frameRectPx(cam: Camera, meta: Meta | undefined): FrameRect {
  const f = mapFrame(meta);
  const y0 = project(cam, f.lonMin, f.latMax)[1], y1 = project(cam, f.lonMin, f.latMin)[1];
  if (f.wrap) return { x0: -Infinity, y0, x1: Infinity, y1 };
  return { x0: project(cam, f.lonMin, f.latMin)[0], y0, x1: project(cam, f.lonMax, f.latMin)[0], y1 };
}
/** 视口里每份图幅拷贝的屏幕矩形（拷贝与叠加层的世界拷贝循环同判：visibleWorldCopies） */
export function frameRectsPx(cam: Camera, meta: Meta | undefined): FrameRect[] {
  if (mapFrame(meta).wrap) return [frameRectPx(cam, meta)];
  return visibleWorldCopies(cam, meta).map(s => frameRectPx({ ...cam, lonShift: s }, meta));
}

/** 整幅出图的取景：图幅居中、四边各留 pad 个 CSS 像素恰好装下（w × h 是可见区的 CSS 尺寸）；写相机照旧经 host.setView */
export function frameFitView(meta: Meta | undefined, w: number, h: number, pad: number): ViewState {
  const f = mapFrame(meta), c = frameCenter(meta), k = viewCosK({ flat: !f.sphere, lat0: c.lat0 });
  const degPerPx = Math.max((f.lonMax - f.lonMin) * k / Math.max(1, w - 2 * pad), (f.latMax - f.latMin) / Math.max(1, h - 2 * pad));
  return { ...c, degPerPx };
}
/** 离视口中心最近的那份图幅的屏幕矩形；经跨满 360° 的图东西取以视口中心为中线的一整圈（有限值） */
export function frameBoxPx(cam: Camera, meta: Meta | undefined): FrameRect {
  const cx = cam.w / 2, rs = frameRectsPx(cam, meta);
  if (!isFinite(rs[0].x0)) { const half = 180 * viewCosK(cam) / cam.degPerPx; return { x0: cx - half, y0: rs[0].y0, x1: cx + half, y1: rs[0].y1 }; }
  return rs.reduce((a, b) => Math.abs((a.x0 + a.x1) / 2 - cx) <= Math.abs((b.x0 + b.x1) / 2 - cx) ? a : b);
}
