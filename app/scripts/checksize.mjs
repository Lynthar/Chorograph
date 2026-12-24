/* 产物体积护栏：单文件承诺的告警线（npm run build 末尾自动跑，CI 同享）。
   超限＝构建失败——依赖膨胀/误内联大资源在成品前被拦下；
   有意的功能增长需在此处上调限值（连同原因一并入提交说明）。 */
import { statSync } from "node:fs";

/* 限值只当兜底：拦的是打包配置出错、把依赖整包塞进来那种上百 KB 的跳变；日常的体积看每次构建打印的那行实测值。
   实测逼近限值、增长又都是有意的功能时上调，留出约一百 KB 的余量 */
const LIMIT_KB = 1200;
const file = new URL("../dist/index.html", import.meta.url);

let size;
try {
  size = statSync(file).size;
} catch {
  console.error("✗ 体积护栏：找不到 dist/index.html——先 vite build 再跑本脚本");
  process.exit(1);
}
const kb = size / 1024;
if (kb > LIMIT_KB) {
  console.error(`✗ 体积护栏：dist/index.html ${kb.toFixed(1)}KB 超过上限 ${LIMIT_KB}KB——确认增长必要后上调 scripts/checksize.mjs 限值`);
  process.exit(1);
}
console.log(`✓ 体积护栏：dist/index.html ${kb.toFixed(1)}KB ≤ ${LIMIT_KB}KB`);
