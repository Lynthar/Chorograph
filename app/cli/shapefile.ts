/* 地形描述文件：读进来逐项查键与类型，写错当场说；做完山之后查关口是不是真的必经 */
import { distKm } from "../src/core/geo.ts";
import { effortRoute, type LL } from "../src/core/route.ts";
import { MARCH_STAMP } from "../src/core/units.ts";
import { nearest, SHAPE_ALIAS, SHAPE_KEYS, type ShapeKind } from "./keys.ts";
import { cellOf, isWater, Oops, type Scene } from "./scene.ts";
import type { GapMade, Pt, ShapeSpec } from "./shape.ts";

type Rec = Record<string, unknown>;
const COVERS = ["none", "forest", "grassland", "desert", "marsh"];
const isObj = (x: unknown): x is Rec => !!x && typeof x === "object" && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && isFinite(x);
const isPt = (x: unknown, more = 0): boolean => Array.isArray(x) && x.length >= 2 && x.length <= 2 + more && x.every(isNum);

/** 查一份描述：键认不认得、数与坐标对不对、该写的写了没有。一次把毛病说全 @throws {Oops} */
export function checkShape(raw: unknown): ShapeSpec {
  const bad: string[] = [];
  const walk = (o: unknown, kind: ShapeKind, at: string): void => {
    if (!isObj(o)) { bad.push(`${at || "整个文件"}：要写成对象 { … }`); return; }
    const keys = SHAPE_KEYS[kind], p = (k: string): string => (at ? `${at}.${k}` : k);
    for (const [k, v] of Object.entries(o)) {
      if (!Object.hasOwn(keys, k)) {
        const a = Object.hasOwn(SHAPE_ALIAS, k) && Object.hasOwn(keys, SHAPE_ALIAS[k]) ? SHAPE_ALIAS[k] : nearest(k, Object.keys(keys));
        bad.push(`${p(k)}：不认得的键${a ? `，是不是想写「${a}」` : ""}。可以写：${Object.keys(keys).join(" ")}`); continue;
      }
      const type = (keys as Record<string, readonly [string, string]>)[k][0];
      if (/^shape\w+\[\]$/.test(type)) { if (!Array.isArray(v)) bad.push(`${p(k)}：要写成数组 [ … ]`); else v.forEach((x, i) => walk(x, type.slice(0, -2) as ShapeKind, `${p(k)}[${i}]`)); }
      else if (type === "[经, 纬][]") {
        const need = k === "poly" ? 3 : 2;
        if (!(Array.isArray(v) && v.length >= need && v.every(q => isPt(q, kind === "shapeMountain" && k === "line" ? 1 : 0)))) bad.push(`${p(k)}：要写成 [[经, 纬], …]，至少 ${need} 个点`);
      } else if (type === "[经, 纬]") { if (!isPt(v)) bad.push(`${p(k)}：要写成 [经, 纬]`); }
      else if (type === "文本") { if (typeof v !== "string") bad.push(`${p(k)}：要写文字`); else if (k === "cover" && !COVERS.includes(v)) bad.push(`${p(k)}："${v}" 不认得。可以写：${COVERS.slice(1).join(" ")}`); }
      else if (!isNum(v)) bad.push(`${p(k)}：要写数`);
      else if ((k === "km" || k === "width" || k === "widthM" || k === "depth") && v <= 0) bad.push(`${p(k)}：要大于 0`);
      else if (k === "rough" && (v < 0 || v > 1)) bad.push(`${p(k)}：在 0 到 1 之间`);
    }
    const lack = (what: string): void => { bad.push(`${at}：缺 ${what}`); };
    if (kind === "shapeGap") { if (!o.at && !o.line) lack("at（关口在山脊上的位置）"); }
    else if (kind === "shapeRiver") { if (!o.line) lack("line"); if (!o.名称) lack("名称"); }
    else if (kind !== "shape") {
      const byLine = kind === "shapeMountain" ? "line（山脊走向），或者 " : kind === "shapeSeabed" ? "line（水道走向），或者 " : "";
      if (!o.poly && !(o.at && o.km != null) && !(byLine && o.line)) lack(`${byLine}poly，或者 at 和 km`);
      if (kind === "shapeSeabed" && o.depth == null) lack("depth（水深）");
      if (kind === "shapeMountain" && o.height == null) lack("height（最高峰的海拔）");
      if (kind === "shapeArea" && o.height == null && !o.cover) lack("height 或 cover，至少一样");
    }
  };
  walk(raw, "shape", "");
  if (bad.length) throw new Oops(`地形描述有 ${bad.length} 处要改：\n${bad.slice(0, 30).map(b => "  " + b).join("\n")}`);
  return raw as ShapeSpec;
}

/** 沿山脉两侧取几对点各走一趟，看走的是不是关口。返回给人看的几行话 */
export function gapReport(s: Scene, gaps: GapMade[]): string[] {
  const out: string[] = [], meta = { ...s.w.meta, marchVer: MARCH_STAMP }, big = s.g.cols * s.g.rows > 4e5, cell = distKm(meta, s.g.bb.lonMin, s.g.bb.latMin, s.g.bb.lonMin, s.g.bb.latMin + s.g.step);
  for (const range of new Set(gaps.map(g => g.range))) {
    const mine = gaps.filter(g => g.range === range), { ridge, half } = mine[0];
    if (!ridge.length) continue;
    const kpd = cell / s.g.step, tries = big ? 3 : 9;
    let through = 0, ran = 0, worst: { at: Pt; over: number; via: number; wide: number } | null = null;
    for (let k = 0; k < tries; k++) {
      const j = Math.max(1, Math.min(ridge.length - 2, Math.round(ridge.length * (0.08 + 0.84 * k / (tries - 1))))), a = ridge[j - 1], b = ridge[j + 1], ck = Math.cos(s.w.meta.worldModel === "flat" ? 0 : ridge[j][1] * Math.PI / 180);
      const tx = (b[0] - a[0]) * ck, ty = b[1] - a[1], L = Math.hypot(tx, ty) || 1, R = (half[j] * 1.25 + 3 * cell) / kpd, side = (d: number): LL => [ridge[j][0] - ty / L * R * d / ck, ridge[j][1] + tx / L * R * d], [p, q] = [side(1), side(-1)];
      const dry = (v: LL): boolean => { const c = cellOf(s.g, v[0], v[1]); return !!c && !isWater(s.g.cells[c[0]][c[1]]); };
      if (!dry(p) || !dry(q)) continue;
      ran++;
      const r = effortRoute(meta, s.g, s.roads, p, q, "land");
      if (mine.some(g => r.path.some(v => distKm(meta, v[0], v[1], g.at[0], g.at[1]) <= g.width / 2 + 2 * cell))) { through++; continue; }
      const via = Math.min(...mine.map(g => effortRoute(meta, s.g, s.roads, p, g.at, "land").eff + effortRoute(meta, s.g, s.roads, g.at, q, "land").eff));
      if (!worst || via / r.eff > worst.via / worst.over) worst = { at: ridge[j], over: r.eff, via, wide: 2 * half[j] };
    }
    if (!ran) continue;
    const names = mine.map(g => `「${g.name}」`).join("");
    out.push(!worst ? `${range}：沿山取 ${ran} 处从一边走到另一边，都走关口${names}`
      : `${range}：沿山取 ${ran} 处从一边走到另一边，${through} 处走关口${names}，${ran - through} 处直接翻山更省。最远那处直接翻折合 ${Math.round(worst.over)} km，绕关口 ${Math.round(worst.via)} km${worst.via < 2 * worst.over ? `：山加宽到约 ${Math.ceil(worst.wide * worst.via / worst.over / 10) * 10} km（现在 ${Math.round(worst.wide)} km）就拦得住` : "。陆路没有走不了的地形，只有难走，离关口太远就拦不住：可以多开几个关口，或者跟用户说明这一条"}`);
  }
  return out;
}
