/* 屏上那份地形怎么来：一份侵蚀解 + 现在的粗格面对它出自的那份粗格面的增量。工作档、精修、分块、交给战术图的母图快照都经 Face.show——
   合成要的几样输入（粗格场、地类、丢细节的权重、陆地地板）在这里一次配齐，外壳别处不直接调 deltaOf / applyDelta。 */
import { applyDelta, deltaOf, dropWeights, type CoarseDelta, type ElevField, type Surface } from "../core/elev.ts";
import { erodeMode } from "../core/erode.ts";
import { overrideDiff, type Grid } from "../core/grid.ts";
import type { Meta, TerrainOverride } from "../core/types.ts";

/** 一份侵蚀解出自的输入：侵蚀看到的类型网格、建它的地貌涂改、含涂改的粗格场、高程涂改的指纹（core/erode.hovSig，手动档才算）。数组一律不许原地改 */
export interface Origin { eg: Grid; ov: TerrainOverride[] | null; base: Float32Array; eh: string }

/** 屏上的粗格面：类型网格 + 含现在涂改的高程与水面。只换新的、不改旧的 */
export interface Face {
  grid: Grid; sf: Surface;
  /** 一份解在这个面上的样子；这个面就是它出自的那份、或没有差＝原样返回 f */
  show<F extends ElevField>(f: F, o: Origin): F;
}

/* 丢细节的权重按（解出自的 Grid, 屏上的 Grid）记着：高程笔每个 move 换一个面、两个 Grid 都没换，权重数组要是同一个，增量合成才接得上上一回 */
const dropMemo = new WeakMap<Grid, { to: Grid; m: Float32Array | null }>();
/* 手动档下地貌被涂改换掉的格丢掉旧的侵蚀细节（core/elev.dropWeights）：不丢，把山涂成平原后山脊的纹理还留在平地上。
   只算涂改换的：两个 Grid 的中尺度场不同时（画了抬升）先按涂改差圈范围，抬升重判出来的地类变化照旧叠增量。自动档的等待窗不用它 */
function dropOf(meta: Meta | undefined, from: Origin, to: Grid, ov: TerrainOverride[] | null, year: number): Float32Array | null {
  const a = from.eg;
  if (a === to || erodeMode(meta) !== "base" || a.cols !== to.cols || a.rows !== to.rows) return null;
  const hit = dropMemo.get(a);
  if (hit && hit.to === to) return hit.m;
  const m = from.ov === ov ? null : dropWeights(meta, a, to, a.meso === to.meso ? null : overrideDiff(from.ov || undefined, ov || undefined, to, year));
  dropMemo.set(a, { to, m });
  return m;
}

/**
 * @param ov 建 grid 的地貌涂改  @param sf 同一个 grid 上含高程涂改的粗格面（core/elev.buildSurface）
 */
export function createFace(meta: Meta | undefined, grid: Grid, ov: TerrainOverride[] | null, sf: Surface, year: number): Face {
  const free = grid.meso ? grid.meso.basin : null, deltas = new Map<Origin, CoarseDelta | null>();   // free＝画的盆地：不钳陆地地板
  return { grid, sf, show(f, o) {
    if (o.base === sf.field) return f;
    let d = deltas.get(o);
    if (d === undefined) deltas.set(o, d = deltaOf(o.base, sf.field, grid, dropOf(meta, o, grid, ov, year), { cells: grid.cells, free, sf }));
    return d ? applyDelta(f, d, sf.field, grid, grid.cells, free, sf) : f;
  } };
}
