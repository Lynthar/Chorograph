---
name: chorograph
description: 用舆图（Chorograph）按描述造地图、改地图、查错和出图：架空世界或真实历史的战略图（国家、疆域随年代变化、道路、行军天数），以及一场战役的战术图（部队逐日逐时走位）。Use when asked to build, edit, check or render a Chorograph map, a fantasy world map with borders that change over time, or a day-by-day battle map.
---

# 用舆图造图

一张图是一个 JSON 文件。你用命令行建图、查错、出图，用户在网页里打开、拖时间轴、接着改。

## 命令行在哪

- 有源码仓库：在 `app/` 目录里 `node cli/main.ts …`（Node 23.6 以上，不用装依赖）。出图还要网页版，先 `npm ci && npm run build`。
- 没有仓库：下载两个文件放在一起，`node chorograph.mjs …`（Node 22 以上）。

  ```bash
  curl -L -o chorograph.mjs https://lynthar.github.io/Chorograph/chorograph.mjs
  curl -L -o Chorograph.html https://lynthar.github.io/Chorograph/index.html
  ```

下面都写成 `chorograph`。出图用本机的 Edge 或 Chrome，不联网，也不碰浏览器里已有的图。

## 怎么做

1. `chorograph example strategic` 或 `example tactical` 看一张完整的小样例；`chorograph format 部队` 这样查某一节的写法。别去读源码。
2. 把用户说的地方先定成坐标：谁在谁的哪个方向、隔多远。真实地点用真实经纬度，架空世界自己定一套（平面、一度 100 公里最好算）。拿不准的位置记下来，最后告诉用户。
3. `chorograph new …` 建一张空图，再写一份地形描述（`example shape`、`format 地形描述`），用 `chorograph shape 图.json 地形.json` 做出海岸、山脉、关口、河、湖、沙漠、海有多深。先出一张图看地形对不对，不对就改描述重跑，别的东西不会动。地形定了再放城：港口照它报的河口放。
4. 往 JSON 里加派系、地点、连线、部队。存盘是一行一个对象，写脚本改或直接改都行。疆域用 `fill territory`，每个时段各涂一整份；以河为界就加 `--by 河名 --side 同岸的地点`。
5. `chorograph check 图.json`，错误全改掉，提醒逐条看是不是本意。
6. `chorograph shot 图.json -o 图.png --when … --when …`，**打开图片自己看**：山在不在该在的一边，河有没有接上海，城在不在说的那一岸，字有没有压住。不对就回到第 4 步。
7. 用户问多远、几天：`chorograph route 图.json 起点 终点`，船加 `--arm water --draft 吃水`。用时按网页的算法：陆行一天只走 8 时，`--json` 里的「天数」是历法上的日，走满一天的行程是 0.333。战术图用 `chorograph march 图.json` 看部队赶不赶得到。

## 交给用户

给出 JSON 文件和一两张图，告诉用户在网页（https://lynthar.github.io/Chorograph/ 或离线版）里点「导入」打开。
说清三样：哪些位置、日期、兵力是你推定的，哪些要求这个工具做不到、你怎么绕过去的，`check` 还剩什么没改。
推定的地点和路线写 `"certainty": "inferred"`，图上会画成虚的；河不要写，写了只剩一条虚线。

用户自己在网页里改过的图，让他导出 JSON 给你，在那份上改；别拿旧文件重新生成，会把他改的冲掉。只换地形就在那份上跑 `shape`；底稿是高程文件的，用 `shape 图.json --heights 新高程.asc`。

## 容易错的

- 键名是中英混用的：名字是 `名称`，经度是 `lon`，部队在 `units`，城和事件都在 `nodes`。写错的键不报错也不起作用，靠 `check` 查。
- 战略图的时刻是年，战术图的时刻是日戳。日戳用 `chorograph date 图.json "383-12-9 14:30"` 换算，别自己算。
- 带 `meta.lonRef` 的战术图，存进去的 `lon` 不是真实经度，用 `chorograph xy` 换算。
- 连线的名称不画在图上。河名、山名另加 `type: "label"` 的地点。
- 防线和工事的齿朝画线方向的左侧，反了就写 `"reverse": true`。
- 部队在两个航点之间走直线，要绕山绕城就多加航点。
- 陆路没有走不了的地形，只有难走。「只有一个关口能过」要把山做宽；`shape` 会报沿山几处里有几处真的走关口，拦不住就告诉用户。
