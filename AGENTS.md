# 给 AI agent 的说明

舆图（Chorograph）是一个网页版的地图工具：架空世界或历史上的疆域随年代变化，战役按天按时推演走位，寻路能算行军天数。
用户在网页里看图、改图；你用命令行造图、查错、出图。两边读写同一种 JSON。

**用户要你造图或改图**：照 [`skills/chorograph/SKILL.md`](skills/chorograph/SKILL.md) 做。格式在 [`docs/format.md`](docs/format.md)，样例在 [`examples/`](examples/)。不用读源码。

```bash
cd app
node cli/main.ts help                                    # 全部命令
node cli/main.ts example strategic                       # 看一张完整的小样例
node cli/main.ts check ../examples/strategic.json        # 查错
npm ci && npm run build                                  # 出图要用网页版，先构建一次
node cli/main.ts shot ../examples/tactical.json -o t.png
```

**用户要你改这个工具的代码**：在 `app/` 里，`npm test`、`npm run typecheck`、`npm run build`、`npm run e2e` 都要过。
`src/core` 是纯函数，网页与命令行共用；改了存档的键或枚举，跑一遍 `node scripts/gen-format.mjs` 更新格式说明。
