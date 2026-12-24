/* 增量合成的整套（core/elev 的 deltaOf + applyDelta），参数同外壳的 Face.show 配给它们的那几样 */
import { applyDelta, deltaOf, type ElevField, type FieldGeom, type Surface } from "../../src/core/elev.ts";

export function plusDelta<F extends ElevField>(fine: F, base: Float32Array, now: Float32Array, geom: FieldGeom, cells?: string[][], free?: Uint8Array | null, drop?: Float32Array | null, sf?: Surface | null): F {
  const d = deltaOf(base, now, geom, drop, { cells, free, sf });
  return d ? applyDelta(fine, d, now, geom, cells, free, sf) : fine;
}
