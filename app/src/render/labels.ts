/* 帧内标签避让场：地名/标注/部队/派系名共用一个占位格局（先占先得，每个世界拷贝一场）。
   语义：tryPlace＝试位（撞则调用方换候选位/弃标）、claim＝无条件占位（标注「作者摆哪是哪」、
   选中标签强制显示时也要登记，让后来者绕开）。碰撞余量 +2/+1 与旧 drawNodes.collide 逐位一致；
   网格哈希把全量互撞降为邻格查询（数百标签的 O(n²) 尾巴剪掉）。 */

export interface LabelRect { x: number; y: number; w: number; h: number }

export interface LabelField {
  /** 这块地方空着没有（只看，不占） */
  free(r: LabelRect): boolean;
  /** 空位则占并返回 true；撞位返回 false */
  tryPlace(r: LabelRect): boolean;
  /** 无条件占位（不检查冲突） */
  claim(r: LabelRect): void;
}

export function createLabelField(cell = 96): LabelField {
  const grid = new Map<string, LabelRect[]>();
  const keysOf = (r: LabelRect): string[] => {
    const out: string[] = [];
    for (let gx = Math.floor((r.x - 2) / cell); gx <= Math.floor((r.x + r.w + 2) / cell); gx++)
      for (let gy = Math.floor((r.y - 1) / cell); gy <= Math.floor((r.y + r.h + 1) / cell); gy++)
        out.push(gx + "," + gy);
    return out;
  };
  const hits = (r: LabelRect): boolean => {
    for (const k of keysOf(r)) {
      const bucket = grid.get(k);
      if (!bucket) continue;
      for (const q of bucket)
        if (!(r.x + r.w + 2 < q.x || q.x + q.w + 2 < r.x || r.y + r.h + 1 < q.y || q.y + q.h + 1 < r.y)) return true;
    }
    return false;
  };
  const put = (r: LabelRect): void => {
    for (const k of keysOf(r)) { const b = grid.get(k); if (b) b.push(r); else grid.set(k, [r]); }
  };
  return {
    free(r) { return !hits(r); },
    tryPlace(r) { if (hits(r)) return false; put(r); return true; },
    claim(r) { put(r); }
  };
}

/** 图廓外当占位（纸随后会盖住那里，贴边的标签改候选位或弃标）：视口外扩 PAD 之内、这份图幅矩形以外的四条 */
export function claimOutside(f: LabelField, r: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number): void {
  const P = 40, X0 = -P, Y0 = -P, X1 = w + P, Y1 = h + P;
  const cl = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  const x0 = cl(r.x0, X0, X1), x1 = cl(r.x1, X0, X1), y0 = cl(r.y0, Y0, Y1), y1 = cl(r.y1, Y0, Y1);
  if (x0 > X0) f.claim({ x: X0, y: Y0, w: x0 - X0, h: Y1 - Y0 });
  if (x1 < X1) f.claim({ x: x1, y: Y0, w: X1 - x1, h: Y1 - Y0 });
  if (y0 > Y0 && x1 > x0) f.claim({ x: x0, y: Y0, w: x1 - x0, h: y0 - Y0 });
  if (y1 < Y1 && x1 > x0) f.claim({ x: x0, y: y1, w: x1 - x0, h: Y1 - y1 });
}
