/* 通用小工具（自旧实现原样迁移） */

/** 深拷贝（JSON 语义：丢函数/undefined——与旧实现一致，勿换 structuredClone 以免行为漂移） */
export function clone<T>(o: T): T { return JSON.parse(JSON.stringify(o)) as T; }

/** 查表取值——**键名也是用户数据**。存档/URL 里的 `edge.type`、`decor.kind`、`terrainOverrides.t`、
    `#preset=` 等等都是自由字符串，而 `TABLE[k]` 沿原型链取得到 `toString`/`constructor`/`__proto__`
    这些继承成员：于是 `k in TABLE` 说「认识这个键」（校验绿灯放行）、`TABLE[k] || 缺省` 又兜不住
    （函数是真值），拿去 `.split()`/解构/算术即崩或悄悄变 NaN。本函数只认表**自有**的键。
    凡键来自存档/URL/表单的查表一律走它；键来自本表 Object.keys/ORDER 数组的内部遍历不必。
    ⚠ 别改用 `Object.create(null)` 建表绕开——parity 的 deepStrictEqual 连原型一起比，会破平价基线。 */
export function tget<T>(table: Record<string, T>, key: unknown): T | undefined {
  return typeof key === "string" && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** 异常文本：配额超限 / structured-clone 失败 / 事务中止各是一回事，归成一句无信息的
    「失败」等于什么都没说——凡把异常报给用户的地方都过它，别在别处另写一份。
    ⚠ 末尾那条 `|| e` 不是冗余：Chromium 真配额下 IDB 事务 abort 给出的
    `QuotaExceededError` **message 是空串**（2026-08-07 实测），直读 `.message`
    的地方会掉进自己的兜底文案（底栏那句「存储异常」即由此而来）。 */
export function errText(e: unknown): string {
  return String((e as { message?: unknown } | null)?.message || e || "未知错误");
}

/** HTML 转义：所有进入 innerHTML 的用户数据一律过它 */
export function esc(s: unknown): string {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]);
}

/** 里程显示：≥1km 取整 / 以下转米。旧「≥1000km 印两位小数 千km」的半译 2026-08-26 收掉
    （sanctioned 偏离,golden misc 组两样本期望在 parity.test 重写） */
export function fmtKm(km: number): string {
  if (km >= 1) return Math.round(km) + " km";
  return Math.round(km * 1000) + " m";
}

/** #rgb/#rrggbb → [r,g,b]；非法色值 null */
/** 部队颜色的合法写法（#rrggbb，颜色输入框只出这一种）：校验与清洗同读 */
export const HEX6 = /^#[0-9a-fA-F]{6}$/;
export function hexRGB(hex: string | undefined): [number, number, number] | null {
  if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex || "")) return null;
  const h = (hex as string).replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map(x => x + x).join("") : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** #rgb/#rrggbb → rgba(r,g,b,a)；非法色值原样返回（不产出 rgba(NaN)） */
export function hexA(hex: string | undefined, a: number): string {
  const c = hexRGB(hex);
  return c ? `rgba(${c[0]},${c[1]},${c[2]},${a})` : hex || "#888";
}

/** 能直接交给图片的地址：只认内嵌的（data: / blob:）。存档里写着外链的一律不取——取了就是打开别人的图时向外发请求 */
export const embeddedSrc = (s: unknown): string | undefined => typeof s === "string" && /^(data|blob):/.test(s) ? s : undefined;

/** 数据色底上写字用白还是黑：白字对比度够 4.5:1（WCAG AA）就白，否则黑——两者至少有一个够。底色读不出按白 */
export function inkOn(hex: string | undefined): "#fff" | "#000" {
  const c = hexRGB(hex);
  if (!c) return "#fff";
  const [r, g, b] = c.map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5 ? "#fff" : "#000";
}

/** 写不成字的值：对象，或装着对象、数组的数组（只看一层：嵌得再深也不递归） */
export const noText = (v: unknown): boolean => {
  const obj = (x: unknown): boolean => typeof x === "object" && x !== null;
  return Array.isArray(v) ? v.some(obj) : obj(v);
};

/** 存档里的数量级离谱：绝对值超过 cap（数字串同判；不是数的不归它管） */
export const overMag = (v: unknown, cap: number): boolean => Math.abs(+(v as number)) > cap;

/** 文件名净化：去非法字符/前导点/尾随点空格、限 60 字符，空白回退「未命名」（文件夹图库落盘用）。
    Windows 保留设备名（CON/NUL/COM1…）前缀下划线——否则 getFileHandle 在 Win 失败且报「权限」误导。 */
export function safeName(base: unknown): string {
  const n = String(base || "未命名").replace(/[\\/:*?"<>|\n\r\t]/g, "_").replace(/^\.+/, "").replace(/[. ]+$/, "").trim().slice(0, 60) || "未命名";
  return /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i.test(n) ? "_" + n : n;
}

/** 「键：值」多行文本 ↔ 对象（属性模板表单用；中英冒号均可） */
export function parseKV(text: string | undefined): Record<string, string> {
  const o: Record<string, string> = {};
  (text || "").split(/\n/).forEach(line => {
    const m = line.match(/^\s*([^:：]+)[:：](.*)$/);
    if (m) { const k = m[1].trim(), v = m[2].trim(); if (k) o[k] = v; }
  });
  return o;
}

/** 新对象 id：前缀 + 毫秒 base36 + 会话内序号两位 + 随机三位。同毫秒靠序号必不撞，跨会话 / 跨存档靠随机位——
    纯时间戳同毫秒即撞号，而重复 id 会让「选中的」与「点到的」是两个对象、删一个连带清掉另一个的连线。
    全仓无人解析 id 的形状，只按整串查找；存档里的旧 id 原样保留。 */
let idSeq = 0;
export function newId(prefix: string): string {
  return prefix + Date.now().toString(36) + (idSeq++ % 1296).toString(36).padStart(2, "0") + Math.floor(Math.random() * 46656).toString(36).padStart(3, "0");
}
