/** 数值框离焦即钳：把合法值写回框里，返回要告诉用户的话（没动＝空串）。挂 change，别挂 input——逐键钳会让「140」敲到「1」就跳。
    min / max 拦不住键入，type=number 打不进合法值时 value 又恒是空串，所以两样都在这里判 */
export function snapNumInput(el: { value: string; readonly validity: { readonly badInput: boolean } },
  lo: number, hi: number, dflt: number, 名: string, unit = ""): string {
  let v = parseFloat(el.value), msg = "";
  if (el.validity.badInput || !isFinite(v)) { v = dflt; msg = `${名}只收数字，已回到 ${dflt}${unit}`; }
  else if (v < lo || v > hi) {
    const c = Math.min(hi, Math.max(lo, v));
    msg = `${名} ${v}${unit} 超出 ${lo}~${hi}${unit}，已钳到 ${c}${unit}`;
    v = c;
  }
  el.value = String(v);
  return msg;
}
