/* 着色器规则的小求值器：把 render/ 生成的 GLSL 规则函数转成 JS，在 Node 里算出数来，好跟同名的 TS 版逐点比。
   只认那些规则用到的写法（标量、向量与 mat2 的四则、分量读取、if / for / return、三目、out 参数），碰到不认的就抛错并带出上下文。
   全程双精度：比的是式子，不是 fp32 的舍入；整数相除按实数算（规则里没有整数除法）。 */
type Fn = (...a: any[]) => any;

/** 2×2 矩阵，列主序（向量是普通数组，两者要分得开） */
class Mat2 { m: number[]; constructor(m: number[]) { this.m = m; } }

/** 逐分量：标量对标量、标量对向量、向量对向量 */
const zip = (f: (a: number, b: number) => number): Fn => (a, b) =>
  Array.isArray(a) ? a.map((x, i) => f(x, Array.isArray(b) ? b[i] : b)) : Array.isArray(b) ? b.map(y => f(a, y)) : f(a, b);
const each = (f: (x: number) => number): Fn => x => Array.isArray(x) ? x.map(f) : f(x);
const add = zip((a, b) => a + b), sub = zip((a, b) => a - b), times = zip((a, b) => a * b);
const vec = (n: number): Fn => (...a) => { const f = a.flat(); return f.length === 1 ? Array(n).fill(f[0]) : f; };

/** 四则与内建函数：生成的 JS 里都经 B 调用 */
const BUILTIN: Record<string, Fn> = {
  "+": add, "-": sub, "/": zip((a, b) => a / b),
  "*": (a, b) => a instanceof Mat2 ? [a.m[0] * b[0] + a.m[2] * b[1], a.m[1] * b[0] + a.m[3] * b[1]] : times(a, b),
  pick: (v: number[], ix: number[]) => ix.map(i => v[i]),
  float: x => +x, int: x => Math.trunc(x), vec2: vec(2), vec3: vec(3), vec4: vec(4), ivec2: vec(2), mat2: (...m) => new Mat2(m),
  abs: each(Math.abs), floor: each(Math.floor), fract: each(x => x - Math.floor(x)), round: each(Math.round), exp2: each(x => 2 ** x), log2: each(Math.log2),
  sqrt: each(Math.sqrt), cos: each(Math.cos), sin: each(Math.sin), atan: each(Math.atan), degrees: each(x => x * 180 / Math.PI), min: zip(Math.min), max: zip(Math.max), mod: zip((a, b) => a - b * Math.floor(a / b)),
  clamp: (x: number, a: number, b: number) => Math.min(Math.max(x, a), b), step: (e: number, x: number) => x < e ? 0 : 1,
  mix: (a, b, t: number) => add(a, times(sub(b, a), t)),
  smoothstep: (a: number, b: number, x: number) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); }
};
const TYPES = new Set(["float", "int", "bool", "vec2", "vec3", "vec4", "mat2"]);
/** 二元运算自低到高的优先级；四则走 BUILTIN，其余原样给 JS */
const LEVELS = [["||"], ["&&"], ["==", "!="], ["<", ">", "<=", ">="], ["+", "-"], ["*", "/"]];
const TOKEN = /(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[A-Za-z_]\w*|[<>=!]=|&&|\|\||[-+*/]=|\+\+|\S/g;

/**
 * 编译一段 GLSL 函数。
 * @param src 若干个函数定义，可夹着顶层的 const 与数组声明；不带预处理指令
 * @param host GLSL 里调用、却不在 src 里定义的函数（噪声基元、贴图取样）
 * @returns F＝可以直接调的函数（向量是数组；带 out 参数的返回各 out 的数组），U＝它们读的 uniform 与顶层常量，由调用方填，defs＝src 里定义了的函数名
 * @throws 碰到不认的语法、调了哪边都没给的函数
 */
export function compileGLSL(src: string, host: Record<string, Fn>): { F: Record<string, Fn>; U: Record<string, any>; defs: string[] } {
  const t: string[] = src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ").match(TOKEN) ?? [], defs: string[] = [], called = new Set<string>();
  let i = 0, locals = new Set<string>(), outs: string[] = [];
  const fail = (what: string): never => { throw new Error(`tests/fixtures/glsl.ts 不认这段 GLSL（${what}）：… ${t.slice(Math.max(0, i - 10), i).join(" ")} ⟦${t[i] ?? "完"}⟧ ${t.slice(i + 1, i + 6).join(" ")} …`); };
  const has = (x: string): boolean => t[i] === x && ++i > 0;
  const eat = (x: string): void => { if (!has(x)) fail(`这里该是 ${x}`); };
  const word = (): string => /^[A-Za-z_]/.test(t[i] ?? "") ? t[i++] : fail("这里该是名字");
  const type = (): string => TYPES.has(t[i]) ? t[i++] : fail("这里该是类型");
  /** 局部变量加 $ 前缀，免得撞上 JS 的保留字；没声明过的就是 uniform */
  const ref = (n: string): string => locals.has(n) ? "$" + n : "U." + n;

  const call = (n: string): string => {
    const a: string[] = [];
    while (!has(")")) { a.push(expr()); if (t[i] !== ")") eat(","); }
    if (Object.hasOwn(BUILTIN, n)) return `B.${n}(${a})`;
    called.add(n);
    return `F.${n}(${a})`;
  };
  const primary = (): string => {
    let e: string;
    if (has("(")) { e = `(${expr()})`; eat(")"); }
    else if (/^[\d.]/.test(t[i] ?? "")) e = String(+t[i++]);
    else { const n = word(); e = has("(") ? call(n) : ref(n); }
    for (;;) {
      if (has(".")) {
        const ix = [...word()].map(c => "xyzw".indexOf(c));
        if (ix.includes(-1)) fail("分量只认 xyzw");
        e = ix.length === 1 ? `${e}[${ix[0]}]` : `B.pick(${e},[${ix}])`;
      } else if (has("[")) { e = `${e}[${expr()}]`; eat("]"); }
      else return e;
    }
  };
  const unary = (): string => has("-") ? `B["-"](0,${unary()})` : has("!") ? `!${unary()}` : primary();
  const binary = (l: number): string => {
    if (l === LEVELS.length) return unary();
    let a = binary(l + 1);
    while (LEVELS[l].includes(t[i])) { const op = t[i++], b = binary(l + 1); a = Object.hasOwn(BUILTIN, op) ? `B["${op}"](${a},${b})` : `(${a}${op}${b})`; }
    return a;
  };
  const expr = (): string => { const c = binary(0); if (!has("?")) return c; const a = expr(); eat(":"); return `(${c}?${a}:${expr()})`; };

  const block = (): string => { let s = ""; eat("{"); while (!has("}")) s += stmt(); return s; };
  const stmt = (): string => {
    if (t[i] === "{") return `{${block()}}`;
    if (has("if")) { eat("("); const c = expr(); eat(")"); const s = `if(${c}){${stmt()}}`; return has("else") ? `${s}else{${stmt()}}` : s; }
    if (has("for")) { eat("("); const init = stmt(), c = expr(); eat(";"); const n = ref(word()); eat("++"); eat(")"); return `for(${init}${c};${n}++){${stmt()}}`; }
    if (has("break")) { eat(";"); return "break;"; }
    if (has("continue")) { eat(";"); return "continue;"; }
    if (has("return")) { if (has(";")) return `return [${outs}];`; const e = expr(); eat(";"); return `return ${e};`; }
    if (TYPES.has(t[i])) {
      const vars: string[] = []; type();
      do { const n = word(), e = has("=") ? `=${expr()}` : ""; locals.add(n); vars.push(`$${n}${e}`); } while (has(","));
      eat(";"); return `let ${vars};`;
    }
    let to = ref(word());
    if (has("[")) { to += `[${expr()}]`; eat("]"); }
    const op = t[i];
    if (!/^[-+*/]?=$/.test(op ?? "")) fail("这里该是赋值：给单个分量赋值、单独成句的调用都不认");
    i++;
    const e = expr(); eat(";");
    return op === "=" ? `${to}=${e};` : `${to}=B["${op[0]}"](${to},${e});`;
  };

  let js = "";
  while (i < t.length) {
    locals = new Set(); outs = [];
    if (has("const")) { type(); const n = word(); eat("="); js += `U.${n}=${expr()};\n`; eat(";"); continue; }
    if (!has("void")) type();
    const n = word(), ins: string[] = [];
    if (has("[")) { expr(); eat("]"); eat(";"); js += `U.${n}=[];\n`; continue; }
    eat("(");
    while (!has(")")) { const out = has("out"); type(); const p = word(); locals.add(p); (out ? outs : ins).push("$" + p); if (t[i] !== ")") eat(","); }
    defs.push(n);
    js += `F.${n}=(${ins})=>{${outs.length ? `let ${outs};` : ""}${block()}${outs.length ? `return [${outs}];` : ""}};\n`;
  }
  const lost = [...called].filter(n => !defs.includes(n) && !Object.hasOwn(host, n));
  if (lost.length) throw new Error(`GLSL 里调了没定义的函数：${lost.join("、")}——在 src 里带上它，或由 host 给`);
  const F: Record<string, Fn> = { ...host }, U: Record<string, any> = {};
  new Function("F", "U", "B", js)(F, U, BUILTIN);
  return { F, U, defs };
}
