/* 随命令行走的说明与样例：打包时写进文件头的全局变量，从源码跑时读仓库里的原件 */
import { readFileSync } from "node:fs";
import path from "node:path";

export const ASSETS = { "format.md": "../docs/format.md", "strategic.json": "../examples/strategic.json", "tactical.json": "../examples/tactical.json", "shape.json": "../examples/shape.json" } as const;
export type AssetName = keyof typeof ASSETS;
export function asset(name: AssetName): string {
  const packed = (globalThis as { __CHOROGRAPH_ASSETS__?: Record<string, string> }).__CHOROGRAPH_ASSETS__;
  return packed ? packed[name] : readFileSync(path.join(import.meta.dirname, "..", ASSETS[name]), "utf8");
}
