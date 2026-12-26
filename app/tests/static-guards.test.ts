/* 静态守卫：外壳拆分补类型后 src/ 已全量纳入 tsc 严格检查，
   原「@ts-nocheck 下漏 import」编译器扫描退役（其职责由 npm run typecheck 全面接管）。
   这里只防回归：任何源文件再挂 @ts-nocheck/@ts-ignore 指令都会让 typecheck 对其（局部）失明，
   漏 import 重新退化为运行时 ReferenceError——历史上三度中招，零容忍。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ISL_SHOAL_U } from "../src/core/gen2.ts";
import { WATER_EPS } from "../src/core/constants.ts";
import { CONTOUR, FINE_STEP_K, FULL_WRAP_DEG, FX, NOISE, NRM_K, WATER } from "../src/render/material.ts";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(d.name) ? [p] : [];
  });
}

/** 源码里的每条引入：说明符、行号、取的运行时名字（整个模块＝*）、是不是只引类型。
    export … from、动态 import 与只为副作用的引入同算 */
function importsOf(src: string): { from: string; line: number; names: string[]; typeOnly: boolean }[] {
  const s = stripComments(src), re = /^[ \t]*(?:import|export)\b([^;"']*?)\bfrom\s*["']([^"']+)["']|^[ \t]*import\s*["']([^"']+)["']|\bimport\s*\(\s*(?:["']([^"']+)["'])?/gm;
  return [...s.matchAll(re)].map(m => {
    const clause = m[1] ?? "", braces = /\{([^}]*)\}/.exec(clause), whole = /[^\s,]/.test(clause.replace(/\{[^}]*\}/, "")) || !braces;
    const names = (braces?.[1] ?? "").split(",").map(x => x.trim()).filter(x => x && !/^type\b/.test(x)).map(x => x.split(/\s+as\s+/)[0]);
    return { from: m[2] ?? m[3] ?? m[4] ?? "（算出来的路径）", line: s.slice(0, m.index).split("\n").length, names: whole ? ["*", ...names] : names, typeOnly: /^\s*type\b/.test(clause) };
  });
}

describe("静态守卫：src/ 不得回归 @ts-nocheck / @ts-ignore", () => {
  it("全部源文件在 tsc 视野内", () => {
    const bad = walk(SRC)
      .filter(f => /^\s*\/\/\s*@ts-(nocheck|ignore)/m.test(readFileSync(f, "utf8")))
      .map(f => path.relative(SRC, f).replace(/\\/g, "/"));
    assert.deepStrictEqual(bad, [],
      "以下文件挂了 @ts-nocheck/@ts-ignore 指令（typecheck 对其失明，漏 import 会静默成运行时错误）：\n" + bad.join("\n"));
  });
});

/* 单一真源守卫：已收成一份的几何 / 工厂 / 闸，第二份一出现即红——注释里的「与 X 同式」拦不住抄，正则拦得住。 */
describe("静态守卫：单一真源", () => {
  const files = walk(SRC).map(f => [path.relative(SRC, f).replace(/\\/g, "/"), readFileSync(f, "utf8").split(/\r?\n/)] as const);
  /** 命中 re 的 文件:行号，only 里的文件不计 */
  const hitsOutside = (re: RegExp, only: string[]): string[] =>
    files.flatMap(([f, ls]) => only.includes(f) ? [] : ls.flatMap((l, i) => re.test(l) ? [`${f}:${i + 1}`] : []));
  const linesIn = (file: string, re: RegExp): number => files.find(([f]) => f === file)![1].filter(l => re.test(l)).length;

  it("涂改章的格矩形只有 core/grid.stampRect 一份", () => {
    assert.deepStrictEqual(hitsOutside(/bs \/ 2 - bb/, ["core/grid.ts"]), [], "粗块章矩形又被抄了一份——走 stampRect");
    assert.strictEqual(linesIn("core/grid.ts", /bs \/ 2 - bb/), 2, "grid.ts 里粗块矩形应恰两行（c0/c1 与 r0/r1）");
  });
  it("对象 id 工厂只有 core/util.newId 一份", () => {
    assert.deepStrictEqual(hitsOutside(/Date\.now\(\)\.toString\(36\)/, ["core/util.ts"]), [], "又出现一个 id 工厂——走 newId(prefix)");
  });
  it("经向 cos 折算的极区地板只有 core/geo.lonCos 一份", () => {
    const re = /Math\.max\((0\.0\d+|COS_LAT_FLOOR),\s*Math\.cos/;
    assert.deepStrictEqual(hitsOutside(re, ["core/geo.ts"]), [], "cos 地板又被内联了一份——走 lonCos(meta, lat)");
    assert.strictEqual(linesIn("core/geo.ts", re), 1);
  });
  it("相机经向压缩只有 core/projection.viewCosK 一份", () => {
    assert.deepStrictEqual(hitsOutside(/\? 1 : Math\.cos\(\w+\.lat0 \* Math\.PI \/ 180\)/, []), [], "相机 cos 又被内联了一份——走 viewCosK(cam)");
  });
  it("晕渲光向只有 render/material.SUN 一份", () => {
    assert.deepStrictEqual(hitsOutside(/-?0\.6,\s*-?0\.6,\s*0\.9/, []), [], "光向又写成了字面量——两个渲染器读 material.SHADE_LIGHT");
  });
  it("水面配色只有 render/material.WATER 一份", () => {
    const re = /0\.55,\s*0\.72,\s*0\.75|\b38(\.0)?,\s*66(\.0)?,\s*86\b|\b40(\.0)?,\s*90(\.0)?,\s*132\b|\b100(\.0)?,\s*160(\.0)?,\s*198\b/;
    assert.deepStrictEqual(hitsOutside(re, ["render/material.ts"]), [], "水色又写成了字面量——两个渲染器读 material.WATER，河口与湖面才接得上色");
  });
  it("水段色阶的深端（水面下多少个高程单位到最深色）两端同读 WATER.rampE（material.waterT 的 TS 与 GLSL 各一处），且等于生成器压群岛浅滩的深度", () => {
    assert.strictEqual(linesIn("render/material.ts", /e\s*-\s*ws\s*\+\s*(\$\{f\()?WATER\.rampE\b/), 2, "material 里 waterT 的 TS 与 GLSL 应各一处、深端读 WATER.rampE");
    for (const f of ["render/terrainGL.ts", "render/terrainCPU.ts"])
      assert.strictEqual(linesIn(f, /\bwaterT\(e,\s*ws\)/), 1, `${f} 的水段色阶应走 material.waterT`);
    assert.strictEqual(WATER.rampE, ISL_SHOAL_U, "WATER.rampE 与 gen2.ISL_SHOAL_U 不同——群岛的浅滩会压不到深海色，或压过了头");
  });
  it("两个地形渲染器不手写 material 表里的数与 WATER_EPS", () => {
    /* 表里的非整数以字面量回到渲染器即红（注释不算）；同值异义、不该从表取的才进 SKIP，并写明它是什么 */
    const SKIP: Record<string, string> = { "0.25": "帐篷平滑的四点权、助曲线的 1/4 距", "0.3": "CPU 瓦片的 30% 余量", "0.5": "格心偏移、居中与 1/2 距", "1.5": "CPU 瓦片的分辨率档上限、岸线墨宽" };
    const owner = new Map<number, string>();
    const walk = (x: unknown, p: string): void => {
      if (typeof x === "number") { const v = Math.abs(x); if (!Number.isInteger(v) && !owner.has(v)) owner.set(v, p); }
      else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) walk(y, `${p}.${k}`);
    };
    walk({ NOISE, CONTOUR, FX, WATER, FULL_WRAP_DEG, FINE_STEP_K, NRM_K, WATER_EPS }, "material");
    const hits = ["render/terrainGL.ts", "render/terrainCPU.ts"].flatMap(f => {
      const code = readFileSync(path.join(SRC, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "");
      return code.split("\n").flatMap((l, i) => [...l.matchAll(/(?<![\w.$])(\d+\.\d+)(?![\w.])/g)]
        .filter(m => owner.has(+m[1]) && !Object.hasOwn(SKIP, String(+m[1]))).map(m => `${f}:${i + 1} ${m[1]}（与 ${owner.get(+m[1])} 同值）`));
    });
    assert.deepStrictEqual(hits, [], "渲染器里又手写了表里的数——同义就从 material 的表取（GL 经 glslF 注入），异义才进 SKIP：\n" + hits.join("\n"));
  });
  it("GL 观感底图的五个取样点各取各的岸值：四邻拿中心那份顶替，岸边的法线就不是同一张面的差分", () => {
    const gl = readFileSync(path.join(SRC, "render/terrainGL.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    const loop = /for\(int (\w+)=0;\1<uTaps;\1\+\+\)\{([\s\S]*?)\n {2}\}/.exec(gl);
    assert.ok(loop, "找不到按 uTaps 取样的循环——挪了地方就把这条一起改");
    const vecs = [...loop[2].matchAll(/\bvec2 (\w+)/g)].map(m => m[1]);   // 循环里现算的向量：取样点的偏移在其中
    const shores = [...loop[2].matchAll(/\bshoreAt\(((?:[^()]|\([^()]*\))*)\)/g)].map(m => m[1]);
    assert.ok(shores.some(a => vecs.some(v => new RegExp(`\\b${v}\\b`).test(a))), "循环里没有按取样点偏移再取的 shoreAt(…)");
  });
  it("本机的内存与核数只有两处读：画面精修的预算（shell/host）、分块的车道数（worker/routeClient）", () => {
    const hits = files.flatMap(([f, ls]) => ["shell/host.ts", "worker/routeClient.ts"].includes(f) ? []
      : stripComments(ls.join("\n")).split("\n").flatMap((l, i) => /\b(deviceMemory|hardwareConcurrency)\b/.test(l) ? [`${f}:${i + 1}`] : []));
    assert.deepStrictEqual(hits, [], "网格、侵蚀工作档、母图快照这些按本机条件定数，同一张图换台机器就是两份地形、两套读数");
  });
  it("平滑阶只有两份：一参的 core/constants.sstep、三参（两沿与取值）的 render/material.sstep01", () => {
    assert.deepStrictEqual(hitsOutside(/\bsstep\w*\s*=\s*\(|function sstep/, ["core/constants.ts", "render/material.ts"]), [], "又抄了一份平滑阶——core 与 render 都能引 core/constants 的 sstep");
  });
  it("外来数据进图的校验在外壳里只有 library.admit 一处调用", () => {
    const calls = files.flatMap(([f, ls]) => f.startsWith("shell/") ? ls.flatMap((l, i) => /\bvalidateWorld\(/.test(l) ? [`${f}:${i + 1}`] : []) : []);
    assert.strictEqual(calls.length, 1, "又有一条入口自己调校验、各写各的弹框与警告——走 admit：" + calls.join("、"));
  });
  it("「是不是舆图存档」只有 core/validate.worldish 一份", () => {
    assert.deepStrictEqual(hitsOutside(/\.meta\b.*&& Array\.isArray\(.*\.nodes\)/, ["core/validate.ts"]), [], "又手写了一份存档判断——走 worldish(w)");
  });
  it("屏上那份地形的合成只有 shell/onscreen 一处", () => {
    assert.deepStrictEqual(hitsOutside(/\b(deltaOf|applyDelta|dropWeights)\(/, ["core/elev.ts", "shell/onscreen.ts"]), [], "又自己拼了一份「解 + 粗格增量」——走 Face.show(f, o)：少给一样输入，那一处就与别处不是同一份地形");
  });
  it("交给图片的地址只经 core/util.embeddedSrc：外链不取", () => {
    assert.deepStrictEqual(hitsOutside(/<img\b(?![^>]*\bsrc=\{embeddedSrc\()/, []), [], "界面里的 <img> 没过 embeddedSrc——存档与图库里的地址是外来数据，写着外链就会向外发请求");
  });
  it("单飞行闸只有 shell/singleflight 一份", () => {
    assert.deepStrictEqual(hitsOutside(/\b\w*(busy|Busy|eroding)\s*=\s*true\b/, ["shell/singleflight.ts"]), [], "又手写了一份 busy/dirty 闸——走 singleFlight(run, refire)");
  });
});

/* 分层依赖只许自下而上，次序与各层的理由在 LAYERS 一处。
   按源码文本取相对 import 的说明符，import type、export … from 与动态 import 同算。 */
describe("静态守卫：分层依赖", () => {
  /** 自下而上的层序：[src 下的目录, 引错了会怎么坏, 层序放得过、但也不许引的下层] */
  const LAYERS: [dir: string, why: string, never?: string[]][] = [
    ["core", "core 是最底层的纯逻辑，Worker 与 node:test 直接加载它——引上层会把渲染、状态或外壳一起拖进去"],
    ["worker", "Worker 是单独打的一份内联包——引上层＝把渲染或状态整块再带一遍"],
    ["data", "data 只管存取，画面与应用状态建在它上面——它反引上层就成环"],
    ["render", "render 只管画，要的状态由调用方传进来——它反引 app 以上就成环"],
    ["app", "app 是应用状态与写入口层，外壳与组件都依赖它——它反引 shell / ui 就成环"],
    ["shell", "外壳在组件之下，只有组合根 shell/boot.ts 挂载组件——别的外壳模块要组件的东西，先把它下沉到 app/"],
    ["ui", "shell/boot 挂载组件，组件与外壳之间只经 app 层的信号与写入口交换——组件反引外壳就成环", ["shell"]]
  ];
  /** 放行的上引：「源文件 → 目标」 */
  const ALLOW = ["shell/boot.ts → ui/mount.tsx"];
  const dirs = LAYERS.map(l => l[0]), top = (f: string): string => f.split("/")[0];
  /** 每条相对 import：在哪儿（文件:行）、源文件、目标（相对 src/） */
  const edges = walk(SRC).flatMap(abs => {
    const f = path.relative(SRC, abs).replace(/\\/g, "/");
    return importsOf(readFileSync(abs, "utf8")).filter(m => m.from.startsWith("."))
      .map(m => ({ at: `${f}:${m.line}`, f, to: path.posix.join(path.posix.dirname(f), m.from) }));
  });
  const none = (hits: string[], why: string) => assert.deepStrictEqual(hits, [], `${why}\n${hits.join("\n")}`);

  it("src/ 下的每个目录都在层序里", () => {
    none(readdirSync(SRC, { withFileTypes: true }).filter(d => d.isDirectory() && !dirs.includes(d.name)).map(d => `src/${d.name}/`),
      "新目录没有定层：想清楚它能引谁、谁能引它，再插进 LAYERS：");
  });
  for (const [k, [dir, why, never = []]] of LAYERS.entries()) {
    const ok = dirs.slice(0, k + 1).filter(d => !never.includes(d));
    it(`${dir}/ 只引 ${ok.join("、")}`, () => {
      none(edges.filter(e => top(e.f) === dir && !ok.includes(top(e.to)) && !ALLOW.includes(`${e.f} → ${e.to}`)).map(e => `${e.at} 引了 ${e.to}`), why + "：");
    });
  }
  it("放行的上引都还在用", () => {
    none(ALLOW.filter(a => !edges.some(e => `${e.f} → ${e.to}` === a)), "这几条已经没有了，从 ALLOW 里删掉：");
  });
});

/* 跨引擎确定性：流向树会把 1 ULP 放大成整片流域翻转，而 Math.sin / exp / hypot 这类函数各引擎可差 1 ULP——单测在 Node 里永远绿，
   只有在另一个浏览器上才翻，所以靠正则守住纪律。生成器 v2 的图只存参数、每次开图重算；战场模板的结果存进存档，
   但同一个模板、种子与边长要在各浏览器出同一片地形：两条链同一套规矩。 */
describe("静态守卫：生成链只用四则、开方与整数哈希", () => {
  /** 取 Math 而取的不是各引擎逐位一致的那几个成员。放行的写成白名单：换个取法（Math["sin"]、解构、别名）与将来的新函数都过不去 */
  const BAD_MATH = /\bMath\b(?!\.(?:floor|ceil|round|trunc|sign|abs|min|max|sqrt|fround|imul|clz32|PI|SQRT2|SQRT1_2)\b)/;
  /** 一份源码里出了格的行：[行号, 原文] */
  const offending = (src: string): [number, string][] => stripComments(src).split("\n").flatMap((l, i) => BAD_MATH.test(l) || l.includes("**") ? [[i + 1, l.trim().slice(0, 100)] as [number, string]] : []);
  /* 生成链的文件与各自许引的运行时模块。链内的文件自己也受扫描，引它什么都行；链外的（noise / relief / geo / elev / erode 这些内部用着
     Math.sin 或 Math.cos）要逐个写明取哪几个名字，写之前先确认那几个函数自己守这条纪律 */
  const CHAIN: Record<string, string[]> = {
    "core/constants.ts": ["./util.ts { tget }"],
    "core/steady.ts": [], "core/gen2mesh.ts": [],
    "core/gen2.ts": ["./constants.ts", "./gen2mesh.ts", "./steady.ts", "./types.ts { DEFAULT_BBOX }"],
    "core/nested.ts": ["./constants.ts", "./gen2.ts", "./gen2mesh.ts", "./steady.ts"],
    "core/snap.ts": ["./constants.ts"],
    /* rdp 按 Math.hypot 比距离，是这条链上唯一的例外：它只定画出来的河线留哪些折点（容差 0.2 格），底稿与河道不读它的结果 */
    "core/rivroute.ts": ["./geometry.ts { rdp }", "./snap.ts"],
    "core/battlefield.ts": ["./constants.ts", "./gen2mesh.ts", "./geo.ts { kmPerDeg }", "./rivroute.ts", "./snap.ts", "./steady.ts", "./util.ts { tget }"]
  };
  const inChain = (f: string, from: string): boolean => Object.hasOwn(CHAIN, path.posix.join(path.posix.dirname(f), from));
  for (const [f, allowed] of Object.entries(CHAIN)) {
    const src = readFileSync(path.join(SRC, f), "utf8");
    it(`${f} 只用各引擎逐位一致的运算`, () => {
      const bad = offending(src).map(([n, l]) => `${f}:${n} 「${l}」`);
      assert.deepStrictEqual(bad, [], "这几行用了各引擎末位可能不同的运算（或绕开点号去取 Math 的成员）——正余弦走 gen2 的 sinR / cosD 多项式，整数次幂写成连乘，斜边写 Math.sqrt(x * x + y * y)：\n" + bad.join("\n"));
    });
    it(`${f} 运行时只引 ${allowed.join("、") || "（无）"}`, () => {
      const got = importsOf(src).filter(m => !m.typeOnly).map(m => inChain(f, m.from) ? m.from : `${m.from} { ${m.names.join(", ")} }`).sort();
      assert.deepStrictEqual(got, allowed, `${f} 的运行时引入与登记的不同——新引的模块先确认它（或取的那几个函数）也只用四则、开方与整数哈希，再改 CHAIN`);
    });
  }
  it("这两条守卫认得出绕路的写法", () => {
    const bad = ['Math["sin"](x)', "const { sin, cos } = Math;", "const M = Math;", "xs.map(Math.exp)", "Math.hypot(a, b)", "x ** 2", "x **= 2", "Math.random()"];
    assert.deepStrictEqual(bad.filter(l => !offending(l).length), [], "这几种写法没拦住");
    assert.deepStrictEqual(offending("const y = Math.sqrt(x * x) + Math.floor(z); // Math.sin\n/** Math.cos */"), [], "正常写法与注释不该拦");
    const seen = importsOf(`import "./a.ts";\nexport { x } from "./b.ts";\nconst m = await import("./c.ts"), n = await import(p);\nimport * as D from './d.ts';\nimport { type T, u as v } from "./e.ts";\nimport type { W } from "./f.ts";\nexport type { X } from "./g.ts";`);
    assert.deepStrictEqual(seen.filter(m => !m.typeOnly).map(m => `${m.from}:${m.names}`), ["./a.ts:*", "./b.ts:x", "./c.ts:*", "（算出来的路径）:*", "./d.ts:*", "./e.ts:u"]);
  });
});

/* 尺度常数的锚定登记：侵蚀、嵌套解、生成器与分块的每个顶层数值常数，都在下面四张表里登记它按什么锚定、是什么量。
   按格的量换格边时物理含义跟着变，而同一套算法要在 100 m 到 36 km 的格边上跑——新常数落笔前必须先答它按什么锚定。 */
type Anchor = { by: "phys" | "grid" | "extent" | "px" | "none"; unit: string };
/** phys 物理量纲（换格边含义不变）· grid 按格（格数、格距倍数、每格每轮的系数、格上的迭代轮数）· px 按屏幕像素 · none 比例、权重、抽象高程、代号 */
const phys = (unit: string): Anchor => ({ by: "phys", unit }), grid = (unit: string): Anchor => ({ by: "grid", unit });
const px = (unit: string): Anchor => ({ by: "px", unit }), none = (unit: string): Anchor => ({ by: "none", unit });
/** 按图幅：宏观格数固定，所以「缺省图幅上的公里 × 图幅线尺度比」与「宏观格边的倍数」是同一种锚定，都记在这一类 */
const extent = (unit: string): Anchor => ({ by: "extent", unit });

const ERODE_ANCHORS: Record<string, Anchor> = {
  MAX_FINE: grid("细格数预算（战略图工作档）"),
  MAX_FINE_TAC: grid("细格数预算（战术图工作档）"),
  ITERS: grid("细级迭代轮数"),
  KDT: phys("每轮的河蚀强度 K·dt（f＝KDT·√A/dist，A 取 km²、dist 取 km）"),
  ACRIT_CELLS: grid("河道起始的参照细格数"),
  DIFF: grid("细级每轮每格的扩散系数（4 邻）"),
  POST_DIFF: grid("细级收尾扩散轮数"),
  WARP1: grid("类型格距的倍数（长波扭曲幅度）"),
  WARP2: grid("类型格距的倍数（短波扭曲幅度）"),
  WARP1_LAM_CELLS: grid("类型格距的倍数（长波扭曲的波长）"),
  WARP2_LAM_CELLS: grid("类型格距的倍数（短波扭曲的波长）"),
  TYPE_FEATHER: grid("类型格距的倍数（羽化半距）"),
  DETAIL_AMP: none("抽象高程（表面细节幅度，乘坡度键）"),
  DETAIL_LAM_CELLS: grid("参照细格的倍数（表面细节的波长）"),
  DETAIL_SLOPE_K: grid("每参照细格的抽象坡折成细节键的增益"),
  DETAIL_SLOPE_CAP: none("细节键的上限"),
  EPS: grid("抽象高程/格（填洼的排水梯度）"),
  COARSE_K: grid("参照细格数（粗级的格边）"),
  COARSE_ITERS: grid("粗级迭代轮数"),
  COARSE_DIFF: grid("粗级每轮每格的扩散系数（兼物理扩散的地板）"),
  COARSE_MIN: grid("粗级格数（任一轴不足即不跑粗级）"),
  COARSE_D_KM2: phys("km²（粗级每轮的物理扩散量）"),
  COARSE_CARVE_SIG_KM: phys("km（涂改被磨平的 σ 上限）"),
  CARVED_BASIN_M: phys("m"),
  DIFF_MONO: grid("每轮每格扩散系数的单调上限（4 邻显式格式）"),
  HOV_EALGO: none("代号"),
  MESO_EALGO: none("代号"),
  MESO_MICRO_M: phys("m"),
  MESO_MICRO_KM: phys("（波长 km，权重）"),
  EALGO: none("代号"),
  WORK_NEST_MIN: grid("细分倍率（每类型格边的细格数）"),
};
const NESTED_ANCHORS: Record<string, Anchor> = {
  NEST_VER: none("代号"),
  NEST_MARGIN: grid("父格数（解的窗口外扩）"),
  NEST_REACH: grid("父格数（骨架源点的外扩）"),
  NEST_PAD: grid("父格数（单的裁剪外扩）"),
  NEST_SKEL_CELLS: grid("父格面积的倍数（骨架的汇流门槛）"),
  SK_R: grid("父格偏移上限（骨架编码）"),
  SK_W: grid("骨架编码一行的父格偏移数"),
  NEST_JIT: grid("细格（节点抖动全幅）"),
  NEST_KJIT: none("K 的相对抖动全幅"),
  NEST_ITERS: grid("细格三角网上的求解轮数"),
  HILL_KM2: phys("km²（坡面扩散的汇流门槛）"),
  HILL_PASSES: grid("坡面扩散遍数（细格）"),
  HILL_K: grid("每遍每细格的扩散系数"),
  LOW_PASSES: grid("低通遍数（半径一个目标格）"),
  NEST_AMP_REF: none("地势起伏档（0..1）的参照值"),
  SEED_K: none("种子偏移"),
  SEED_H0: none("种子偏移"),
  SEED_JIT: none("种子偏移"),
  UPLIFT_T: phys("τ（Σ 边长 km ÷ (K·√汇流 km²)）"),
  UPLIFT_R: none("比例（老面相对膝点的缩放）"),
  UPLIFT_ACH_KM2: phys("km²"),
  VF_KM: phys("km/√km²（谷底半宽＝VF_KM·√A/2）"),
  VF_MIN_KM2: phys("km²"),
  FLOOR_MAX_KM: phys("km"),
  FLOOR_MAX_M: phys("m"),
  TAU_INF: none("τ 的有限「无穷」"),
  NEST_TGT_Q: none("抽象高程（目标面量化步长）"),
  WORK_NEST_VER: none("代号"),
  CAL_STEPS: none("牛顿步数上限（一维求根，与格无关）"),
};
const GEN2_ANCHORS: Record<string, Anchor> = {
  MACRO_CAP: grid("宏观格数预算"),
  MACRO_AXIS_MAX: grid("宏观格一条边的格数上限"),
  GEN2_SEED_MAX: none("种子值域"),
  BELT_MIN: extent("宏观格边的倍数（构造带的宽度下限）"),
  CORRIDOR_W2: extent("宏观格边平方的倍数（射线走廊半宽的平方）"),
  MID_GAP: extent("宏观格边的倍数（中轴判据的对岸点间距）"),
  PI: none("数学常数"),
  TAU: none("数学常数"),
  D2R: none("每度的弧度"),
  G12: none("噪声梯度向量表"),
  COAST_G: none("海岸噪声逐倍频幅度比"),
  COAST_OCT: none("海岸噪声倍频数"),
  COAST_RES_MACRO: extent("宏观格边的倍数（一个倍频每波长至少几格）"),
  COAST_RES_CELLS: grid("网格格边的倍数（一个倍频每波长至少几格）"),
  CO_LIN: extent("缺省图幅上的 km，乘图幅线尺度比 ks"),
  CO_LOUT: extent("缺省图幅上的 km，乘 ks"),
  CO_ZONE: extent("缺省图幅上的 km，乘 ks"),
  CO_AMP: none("陆地度（海岸噪声幅度）"),
  CO_WARP: none("海岸噪声首波长的倍数"),
  CO_HW: extent("缺省图幅上的 km，乘 ks"),
  CO_LAM: extent("缺省图幅上的 km，乘 ks"),
  CO_HWK: none("到中轴距离与倍频波长之比"),
  ISL_D: extent("缺省图幅上的 km，乘 ks"),
  ISL_W: extent("缺省图幅上的 km，乘 ks"),
  ISL_LAM: extent("缺省图幅上的 km，乘 ks"),
  CO_ISL: none("陆地度（近岸岛拉满时的幅度）"),
  ISL_T: none("噪声门槛"),
  ISL_AMP: none("陆地度（群岛的海岸噪声幅度）"),
  DEFAULT_AREA_KM2: phys("km²（缺省图幅的名义面积）"),
  BACKARC_P: none("概率"),
  MARSH_MAX_M: phys("m"),
  COAST_MAX_M: phys("m"),
  PEAK_KNEE_M: phys("m"),
  PEAK_SOFT_M: phys("m"),
  STEADY_TOL: none("相对容差"),
  KAPPA_M: phys("m/抬升单位"),
  LAKE_MIN_M: phys("m"),
  ACRIT_KM2: phys("km²"),
  PREC_MM: phys("mm/年（水汽为 1 时的降水）"),
  LAKE_END_MIN: extent("平均宏观格面积的倍数"),
  SALT_FRAC: none("比例（占洼地面积）"),
  SALT_RING_P: phys("mm/年"),
  SALT_RING: none("比例（占湖面面积）"),
  ENDO_RIM_M: phys("m"),
  BOWL_MAX: none("比例（占原地高程）"),
  LOSS_K: phys("1/km（每单位干燥度）"),
  EVAP_LAT: phys("（|纬度| °，潜在蒸散 mm/年）"),
  D4R: grid("四邻的行偏移（格）"),
  D4C: grid("四邻的列偏移（格）"),
  D8R: grid("八邻的行偏移（格）"),
  D8C: grid("八邻的列偏移（格）"),
  SUB_DRY: none("比例"),
  SUB_ET: none("比例"),
  SUB_RAIN: none("比例"),
  MESH_SMOOTH: extent("宏观格边的倍数（细格磨平半径）"),
  WATER_CLS: none("复合类号"),
  SALT_CLS: none("复合类号"),
  CF_COAST: none("判据位"),
  CF_SALT: none("判据位"),
  CF_MARSH: none("判据位"),
  CF_DESERT: none("判据位"),
  CF_GRASS: none("判据位"),
  CF_FOREST: none("判据位"),
  COAST_NEAR_KM: phys("km（格心离海多近算沿海）"),
  SHELF_BREAK_M: phys("m"),
  SHELF_KM: phys("km"),
  SLOPE_TAN: phys("坡度（tan）"),
  ISL_SHELF_SMOOTH: extent("宏观格边的倍数（陆地度磨平半径）"),
  ISL_SHELF_K: none("比例"),
  ISL_SHOAL_U: none("抽象高程"),
  SHORE_U: none("抽象高程"),
  RIV_Q: extent("（滑杆位置，缺省图幅上的 m³/s），按图幅面积比缩放"),
  RIV_WATER: none("（滑杆位置，径流倍率）"),
  RIV_KEEP: none("比例（占起画水量）"),
  RIV_CLIP_N: extent("每段宏观折线的取样数"),
  RIV_REACH: extent("宏观格距的倍数"),
  ARID_MOIST: none("水汽门槛"),
  SEA: none("占位码"),
  WET_MARSH: phys("m³/s ÷ m/km"),
  MESO_KAPPA_M: phys("m/抬升单位"),
  MESO_ACRIT_KM2: phys("km²"),
  MESO_HEAD: none("源头修正系数"),
  MESO_SMOOTH: extent("宏观格边的倍数（细格磨平半径）"),
  MESO_PLAIN_U0: none("宏观抬升（抽象单位）"),
  MESO_PLAIN_U1: none("宏观抬升（抽象单位）"),
  MESO_ENV_U0: none("宏观抬升（抽象单位）"),
  MESO_ENV_U1: none("宏观抬升（抽象单位）"),
  MESO_ENV_A0: phys("km²"),
  MESO_ENV_A1: phys("km²"),
  MESO_U_MIN: none("宏观抬升（抽象单位）"),
  MESO_MAXIT: grid("细格三角网上的稳态轮数上限"),
  MESO_KERN: grid("5×5 格的二项式核权重"),
  MESO_GEN_KM0: phys("km（图幅 √(宽×高)）"),
  MESO_GEN_KM1: phys("km（图幅 √(宽×高)）"),
  MESO_GEN_MIN: none("平滑强度地板"),
  MESO_VER: none("代号"),
  BAND_KM: phys("km"),
  BAND_CONTRAST: none("倍率比"),
  BAND_BEND_KM: phys("km"),
  BAND_BEND: none("带数"),
  BAND_U0: none("U/Umax"),
  BAND_U1: none("U/Umax"),
  BAND_VAR_KM: phys("km"),
  BAND_GATE_W: none("噪声值"),
  BAND_SHARE: none("比例"),
  BAND_CAP: none("比例"),
  BAND_FOLD_MIN: none("比例"),
  BAND_GATE_MAX: none("噪声偏移"),
  BAND_TAB: none("倍率表"),
  UPLIFT_SOFT_KM: phys("km"),
  UPLIFT_SOFT_CELLS: grid("细格边的倍数"),
  BASIN_LAKE_KM2: phys("km²"),
  RIV_MICRO_M: phys("m"),
  RIV_MICRO_KM: phys("km（两档波长）"),
  FP_Q: phys("m³/s"),
  FP_SMAX: phys("比降 m/km"),
  FP_WMOD: none("比例（半宽起伏幅度）"),
  FP_WMOD_KM: phys("km"),
  FP_G: phys("m/km（谷底横坡）"),
  FP_OUT: none("离河路程与半宽之比"),
  INC_K: phys("m ÷ (m³/s)^(11/32)"),
  INC_CAP: none("比例（占离海面高度）"),
  RIV_MOUTH: none("倍数（河口展宽）"),
  RIV_SIMPLIFY: grid("格（折线抽稀容差）"),
  RIV_TAUBIN_L: grid("每轮每节点的平滑系数 λ（节点约一格一个）"),
  RIV_TAUBIN_M: grid("每轮每节点的平滑系数 μ（节点约一格一个）"),
  RIV_TAUBIN_N: grid("平滑轮数（按节点）"),
  MZ_S0: phys("比降 m/km"),
  MZ_S1: phys("比降 m/km"),
  MZ_KEEP: none("曲流强度档"),
};
const TILES_ANCHORS: Record<string, Anchor> = {
  TILE_P: grid("父格数（块心边长）"),
  TILE_MARGIN: grid("父格数（块的外扩）"),
  TILE_MAX_X: grid("每父格边的块格数上限"),
  CARVE_Q: none("抽象高程（切割量量化步长）"),
  TILE_VER: none("代号"),
  TILE_W_LO: px("CSS 像素/块格（块开始渐入）"),
  TILE_W_HI: px("CSS 像素/块格（块全权）"),
  TILE_SLOTS: none("层数（GL 块层起步）"),
  TILE_VRAM: none("字节（GL 块层显存上限）"),
};
const ANCHOR_TABLES: [file: string, table: string, anchors: Record<string, Anchor>][] = [["core/erode.ts", "ERODE_ANCHORS", ERODE_ANCHORS],
  ["core/nested.ts", "NESTED_ANCHORS", NESTED_ANCHORS], ["core/gen2.ts", "GEN2_ANCHORS", GEN2_ANCHORS], ["core/tiles.ts", "TILES_ANCHORS", TILES_ANCHORS]];
/** 名字后缀所说的锚定 */
const SUFFIX_BY: [RegExp, Anchor["by"]][] = [[/_KM2?$|_M$/, "phys"], [/_CELLS$/, "grid"], [/_PX$/, "px"]];
/** 后缀与登记的锚定不一致、但名字留着的常数：值是为什么 */
const SUFFIX_EXCEPT: Record<string, string> = { RIV_TAUBIN_M: "Taubin 平滑的 λ / μ 一对系数，M 指 μ，不是米" };

/** 跳过 i 处起头的字符串字面量，返回闭引号之后的位置 */
function strEnd(s: string, i: number): number {
  for (let j = i + 1; j < s.length; j++) { if (s[j] === "\\") j++; else if (s[j] === s[i]) return j + 1; }
  return s.length;
}
/** 注释换成等长空白（换行留着，行首缩进不变）；字符串里的 // 与 /* 不算 */
function stripComments(src: string): string {
  let out = "", from = 0;
  for (let i = 0; i < src.length;) {
    const c = src[i], d = src[i + 1];
    if (c === "\"" || c === "'" || c === "`") i = strEnd(src, i);
    else if (c === "/" && (d === "/" || d === "*")) {
      const k = d === "/" ? src.indexOf("\n", i) : src.indexOf("*/", i + 2), e = k < 0 ? src.length : d === "/" ? k : k + 2;
      out += src.slice(from, i) + src.slice(i, e).replace(/[^\n]/g, " ");
      i = from = e;
    } else i++;
  }
  return out + src.slice(from);
}
/** 自 i 起到括号深度 0 处 stops 里的字符为止（types＝类型注解：尖括号也算深度、跳过 =>）；下一行顶格另起一句也停 */
function scanTo(s: string, i: number, stops: string, types: boolean): number {
  for (let d = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\"" || c === "'" || c === "`") i = strEnd(s, i) - 1;
    else if (types && c === "=" && s[i + 1] === ">") i++;
    else if ("([{".includes(c) || types && c === "<") d++;
    else if (")]}".includes(c) || types && c === ">") d--;
    else if (d === 0 && (stops.includes(c) || c === "\n" && /[A-Za-z_$]/.test(s[i + 1] ?? ""))) return i;
  }
  return i;
}
/** 初值只由数字、标识符（含属性访问）、Math.* 调用、算术与位运算、括号、方括号与逗号组成：数值、数值表达式与数值元组都算 */
function numericInit(init: string): boolean {
  const t = init.replace(/\bas\s+const\b/g, "").replace(/\bMath\.\w+/g, "0");
  return /\S/.test(t) && /^[\w\s.+\-*\/%()[\],|&^~<>]*$/.test(t) && !/[A-Za-z_$][\w$]*\s*\(/.test(t) && !/\b(true|false|null|undefined|new|typeof|void)\b/.test(t);
}
/** 顶层（顶格的 const / export const）全大写命名、初值是数值的常数名：一句里逗号并列的、初值跨行的都算 */
function scaleConsts(src: string): string[] {
  const s = stripComments(src), out: string[] = [];
  for (const m of s.matchAll(/^(?:export[ \t]+)?const[ \t]+/gm)) {
    for (let i = m.index + m[0].length; ;) {
      const id = /^\s*([A-Za-z_$][\w$]*)\s*/.exec(s.slice(i, i + 256));
      if (!id) break;
      i += id[0].length;
      if (s[i] === ":") i = scanTo(s, i + 1, "=", true);
      if (s[i] !== "=") break;
      const end = scanTo(s, i + 1, ",;", false);
      if (/^[A-Z][A-Z0-9_]*$/.test(id[1]) && numericInit(s.slice(i + 1, end))) out.push(id[1]);
      if (s[end] !== ",") break;
      i = end + 1;
    }
  }
  return out;
}

describe("静态守卫：尺度常数都登记了锚定方式", () => {
  const found = ANCHOR_TABLES.map(([f, t, A]) => ({ f, t, A, names: scaleConsts(readFileSync(path.join(SRC, f), "utf8")) }));
  it("四个文件的顶层尺度常数个个登记在表", () => {
    const miss = found.flatMap(({ f, t, A, names }) => names.filter(nm => !Object.hasOwn(A, nm))
      .map(nm => `${f} 新增了尺度常数 ${nm}：先回答它按什么锚定（物理量纲 / 按格 / 按图幅 / 按像素 / 无量纲），再登记到 ${t}`));
    assert.deepStrictEqual(miss, [], miss.join("\n"));
  });
  it("登记表里没有源码中已不存在的常数", () => {
    const stale = found.flatMap(({ f, t, A, names }) => Object.keys(A).filter(nm => !names.includes(nm))
      .map(nm => `${t} 登记了 ${nm}，但 ${f} 里已没有这个顶层尺度常数：从表里删掉`));
    assert.deepStrictEqual(stale, [], stale.join("\n"));
  });
  it("名字后缀与登记一致：_KM / _KM2 / _M 是物理量纲，_CELLS 按格，_PX 按像素", () => {
    const want = (nm: string) => SUFFIX_BY.find(([re]) => re.test(nm))?.[1];
    const all = ANCHOR_TABLES.flatMap(([, t, A]) => Object.entries(A).map(([nm, a]) => ({ t, nm, by: a.by, w: want(nm) })));
    const bad = all.filter(x => x.w && x.w !== x.by && !Object.hasOwn(SUFFIX_EXCEPT, x.nm))
      .map(x => `${x.t}.${x.nm} 的后缀说它是 ${x.w}，却登记为 ${x.by}：改名或改登记，确属例外就写进 SUFFIX_EXCEPT 并说明为什么`);
    const stale = Object.keys(SUFFIX_EXCEPT).filter(nm => !all.some(x => x.nm === nm && x.w && x.w !== x.by))
      .map(nm => `SUFFIX_EXCEPT 放行的 ${nm} 已不存在或已与后缀一致：从例外表删掉`);
    assert.deepStrictEqual([...bad, ...stale], [], [...bad, ...stale].join("\n"));
  });
  it("格距不直接乘除数字字面量：格数、格距的倍数都要起名并登记（半格除外）", () => {
    const STEP = "(?:[\\w$]+\\.)*(?:step|fstep|rstep|rstepB|cstep|pstep|cell)\\b", NUM = "(\\d+(?:\\.\\d+)?)";
    const re = new RegExp(`(?<![\\w.])${NUM}\\s*\\*\\s*${STEP}|(?<![\\w$.])${STEP}\\s*[*/]\\s*${NUM}(?![\\w.])`, "g");
    const half = (m: RegExpMatchArray): boolean => (m[1] ?? m[2]) === "0.5" || /\/\s*2$/.test(m[0]);   // 取一半（格心到格边、跨度的中点）不是尺度常数
    const bad = ANCHOR_TABLES.flatMap(([f, t]) => [...stripComments(readFileSync(path.join(SRC, f), "utf8")).matchAll(re)]
      .filter(m => !half(m)).map(m => `${f}：「${m[0]}」把格距直接乘除了数字——给这个倍数起个名字（按格的带 _CELLS），登记到 ${t}`));
    assert.deepStrictEqual(bad, [], bad.join("\n"));
  });
});
