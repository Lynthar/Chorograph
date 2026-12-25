/* 粗格上的一片（陆地、疆域）搬到细得多的网格上。照抄最近的粗格，边界是一级一级的直角台阶；这里把 0 / 1 的掩膜当曲面：
   控制点先磨平一遍，三次 B 样条取值，½ 的等值线当边界。磨平会把一格宽的海峡、陆桥与单格小岛磨没，所以再反复把每个粗格的格心
   按回它原来的那一侧：格心处的归属恒与原来相同。 */

/** 格心处的值离 ½ 至少这么远：太小窄处只剩一条缝，太大边界又鼓成一格一格的 */
const HOLD = 0.08;
/** 按回格心的轮数上限与每轮的步子（欠的量的倍数） */
const HOLD_ITERS = 24, HOLD_GAIN = 1.4;

/** 一片掩膜的拟合：控制点（窗内，行主序）与窗在原网格里的左下角；uni＝以这一格为左下格的 4×4 支撑全是 0 或全是 1（其余 −1） */
export interface MaskFit { c0: number; r0: number; cols: number; rows: number; P: Float32Array; uni: Int8Array }

/** 三次 B 样条在小数位 t 处的四个权（左邻、自己、右邻、再右）。四个权非负、和为 1 */
export function splineW(t: number, w: Float64Array): void {
  const u = 1 - t;
  w[0] = u * u * u / 6; w[1] = (3 * t * t * t - 6 * t * t + 4) / 6; w[2] = (3 * u * u * u - 6 * u * u + 4) / 6; w[3] = t * t * t / 6;
}

/**
 * 拟合网格的一块窗。窗外按窗边的格延伸，窗要比用得到的范围多留几格。
 * @param on 原网格的格 (列, 行) 在不在这一片里；窗口越出网格时由调用方决定界外算什么
 */
export function fitMask(on: (c: number, r: number) => boolean, c0: number, r0: number, cols: number, rows: number): MaskFit {
  const n = cols * rows, L = new Float32Array(n), T = new Float32Array(n), P = new Float32Array(n), uni = new Int8Array(n).fill(-1);
  const cl = (v: number, m: number): number => v < 0 ? 0 : v >= m ? m - 1 : v;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) L[r * cols + c] = on(c0 + c, r0 + r) ? 1 : 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const b = r * cols; T[b + c] = (L[b + cl(c - 1, cols)] + 2 * L[b + c] + L[b + cl(c + 1, cols)]) / 4; }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) P[r * cols + c] = (T[cl(r - 1, rows) * cols + c] + 2 * T[r * cols + c] + T[cl(r + 1, rows) * cols + c]) / 4;
  const edge: number[] = [];   // 只有边界附近的格心会偏到另一侧
  for (let i = 0; i < n; i++) if (P[i] !== L[i]) edge.push(i);
  const fix = new Float32Array(edge.length);
  for (let k = 0; k < HOLD_ITERS; k++) {
    let bad = false;
    for (let q = 0; q < edge.length; q++) {
      const i = edge[q], r = (i / cols) | 0, c = i - r * cols, a = cl(r - 1, rows) * cols, b = r * cols, d = cl(r + 1, rows) * cols, x0 = cl(c - 1, cols), x1 = cl(c + 1, cols);
      const s = (P[a + x0] + P[a + x1] + P[d + x0] + P[d + x1] + 4 * (P[a + c] + P[d + c] + P[b + x0] + P[b + x1]) + 16 * P[i]) / 36;
      const miss = L[i] ? 0.5 + HOLD - s : 0.5 - HOLD - s;
      fix[q] = L[i] ? Math.max(0, miss) : Math.min(0, miss);
      if (fix[q]) bad = true;
    }
    if (!bad) break;
    for (let q = 0; q < edge.length; q++) P[edge[q]] += HOLD_GAIN * fix[q];
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const v = P[r * cols + c];
    let same = v === 0 || v === 1;
    for (let y = r - 1; y <= r + 2 && same; y++) for (let x = c - 1; x <= c + 2; x++) if (P[cl(y, rows) * cols + cl(x, cols)] !== v) { same = false; break; }
    if (same) uni[r * cols + c] = v;
  }
  return { c0, r0, cols, rows, P, uni };
}

const wx = new Float64Array(4), wy = new Float64Array(4);
/** 原网格坐标 (x, y) 处在不在这一片里（格心＝整数坐标） */
export function inMask(f: MaskFit, x: number, y: number): boolean {
  const { cols, rows, P } = f, cl = (v: number, m: number): number => v < 0 ? 0 : v >= m ? m - 1 : v;
  const X = Math.floor(x), Y = Math.floor(y), bx = X - f.c0, by = Y - f.r0, u = f.uni[cl(by, rows) * cols + cl(bx, cols)];
  if (u >= 0) return u === 1;
  splineW(x - X, wx); splineW(y - Y, wy);
  let s = 0;
  for (let j = 0; j < 4; j++) { const b = cl(by - 1 + j, rows) * cols; let t = 0; for (let i = 0; i < 4; i++) t += wx[i] * P[b + cl(bx - 1 + i, cols)]; s += wy[j] * t; }
  return s >= 0.5;
}
