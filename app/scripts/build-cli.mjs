/* 命令行打成一个文件 dist/chorograph.mjs：零依赖，Node 22 以上直接跑；格式说明与样例一并装进去 */
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "vite";
import { ASSETS, asset } from "../cli/assets.ts";

const app = path.join(import.meta.dirname, ".."), out = path.join(app, "dist/chorograph.mjs");
const res = await build({ root: app, configFile: false, logLevel: "warn", ssr: { noExternal: true }, build: { ssr: path.join(app, "cli/main.ts"), write: false, minify: true, target: "node22" } });
const { output: [{ code, imports }] } = [res].flat()[0];
const outside = imports.filter(x => !x.startsWith("node:"));
if (outside.length) throw new Error(`命令行带进了外部依赖：${outside.join("、")}`);
const pack = Object.fromEntries(Object.keys(ASSETS).map(k => [k, asset(k)]));
writeFileSync(out, `#!/usr/bin/env node\n/* Chorograph CLI · Copyright (c) 2026 Lynthar · AGPL-3.0-or-later · https://github.com/Lynthar/Chorograph */\nglobalThis.__CHOROGRAPH_ASSETS__=${JSON.stringify(pack)};\n${code}`);
chmodSync(out, 0o755);
console.log(`✓ 命令行：dist/chorograph.mjs ${Math.round((code.length + JSON.stringify(pack).length) / 1024)}KB`);
