<div align="center">

<img src="app/public/icon.svg" alt="舆图" width="96">

# Chorograph

[![license](https://img.shields.io/github/license/Lynthar/Chorograph)](LICENSE)
[![tests](https://img.shields.io/github/actions/workflow/status/Lynthar/Chorograph/test.yml?branch=main&label=tests)](https://github.com/Lynthar/Chorograph/actions/workflows/test.yml)
[![release](https://img.shields.io/github/v/release/Lynthar/Chorograph)](https://github.com/Lynthar/Chorograph/releases)
[![pages](https://img.shields.io/github/deployments/Lynthar/Chorograph/github-pages?label=pages)](https://lynthar.github.io/Chorograph/)

</div>

浏览器端分析型世界地图：疆域按纪年演变、A* 寻路算行军天数、战役烘焙成战术兵棋图

我做它是给写小说、搭世界观、复原历史战役的人用的。整个程序是一个 HTML 文件，
数据在你自己机器上，不上传任何服务器。

比起画一张好看的幻想地图，我更在意时间这一维：这里几乎每个对象都带存在时段，
拖动纪年时间轴，城池会换旗、势力范围会伸缩、寻路会按那一年的路网重算。

<img src="docs/screenshots/strategic.png" alt="舆图的战略图：自动生成的大陆上三国并立，左栏是事件时间线，底部是纪年时间轴" width="100%">

<sub>一张战略图。山、河与干湿由种子和几个滑杆生成，疆域、城池和道路是后加的。
时间轴停在 872 年：岚国 868 年起奉沧国为宗主，疆域填的就是沧国的颜色。</sub>

## 拿它做什么

**同一张图按年份演变。** 对象带 `since` / `until`，拖时间轴就能看疆域怎么变。
派系可以写宗主，从哪年到哪年归谁管。支持自定义历法，也支持真实地球历（儒略 / 格里高利，
含公元前）。

**地形可以生成、手画，也可以用真实高程。** 战略图能生成大陆或群岛，连同山、河、湖；
战术图有山口、河谷、丘陵三种模板。涂地貌、雕高程都在这上面接着改，
要刻出沟谷再点一次侵蚀。手上有高程 GeoTIFF（SRTM、Copernicus DEM、ETOPO 这类，
经纬度坐标）的，可以导入成一张新图，河按地势画。

**A\* 地形寻路，算的是行军。** 难走的地折成更长的里程，走官道折半，
给出路线、里程和各速度档要走几天。战术图还能把全图部队的行程核对一遍，
挑出赶不到的和要强行军的。

**战役展开成战术图。** 战略图上的事件点可以一键生成一张小范围的战术图，
那一带的地形、地点和道路照样带过去；也可以单独新建，边长 20 到 1000 公里。
时间细到日与时，部队按航点走，播放时一个相位接一个相位地放。
兵种和装备分大类，型号自己填，从战车到航母都能放。胜负、伤亡和士气由你写，程序不判。

**看得见哪里，打得到哪里。** 视野和火力各算一圈，火力分直射、曲射，
扣掉被山挡住的和沉到地平线以下的部分。飞机按飞行高度算。

<img src="docs/screenshots/tactical.png" alt="舆图的战术图：河谷里两军对阵，选中的部队显示视野圈，右侧是它的卡片，底部时间轴细到日与时" width="100%">

<sub>一场虚构的战斗，地形出自河谷模板。选中的北军中军视野半径 9 公里，
图上填了色的是看得见的地方，约占一半，其余被山挡住了。</sub>

**分享与出图。** 一条自带整张图的链接、一个自包含的只读网页、一个演示态，对方不用装
任何东西。通用 GeoJSON 导入用一条管线统一处理 CHGIS、OHM、Azgaar；出图 ×1 到 ×4，PNG 带
pHYs 物理密度，可以直接进印刷流程。

## 安装

**在线版**，打开就能用：

```
https://lynthar.github.io/Chorograph/
```

**离线单文件**，从 [Releases](https://github.com/Lynthar/Chorograph/releases) 下
`Chorograph.html`，双击就能打开，也可以放在 U 盘里。

**浏览器与硬件**：在 Edge 和 Firefox 上实测过。8 GB 内存可用，推荐 16 GB；
集成显卡可用，独立显卡会更流畅。显卡可以拿这两块作参照：Core Ultra 7 255HX 自带的核显
（4 个 Xe 核）拖战术图流畅，拖自动生成的大战略图每秒 15 到 20 多帧；
RTX 5060 笔记本版拖最大的那种，每秒约 70 帧。

各种图最多能有多少格、打开要多久（上面那台机器，Edge，内存算整个浏览器的峰值）：

| 图 | 最多 | 第一次打开 | 以后再开 | 内存 |
|---|---|---|---|---|
| 战术图 | 256 万格 | 约半分钟 | 几秒 | 约 2 GB |
| 战略图，自动生成 | 150 万格 | 一到两分钟 | 几秒 | 约 3 GB |
| 战略图，从高程文件导入 | 650 万格 | 约十秒 | 几秒 | 约 3 GB |

自动生成的图要现算山、河和沟谷，所以格子少反而慢；导入的地形是现成的，能开得更密。

**从源码构建**（需要 Node 23.6+）：

```bash
git clone https://github.com/Lynthar/Chorograph.git
cd Chorograph/app
npm ci
npm run build
```

产物是 `app/dist/index.html`。没有配置文件：世界本身的设置（历法、地形种子、图的类型）
存在地图数据里，界面偏好存在浏览器 localStorage。

## 让 AI agent 来造图

Codex、Claude Code 这类能跑命令的 agent 可以直接按你的描述造图、改图。仓库里有给它们看的
[`AGENTS.md`](AGENTS.md) 和技能文件 [`skills/chorograph`](skills/chorograph/SKILL.md)，在仓库目录里
打开 agent 就能用；不想拉源码，就把技能文件交给它，里面写了去哪下载命令行。

命令行也可以自己用，只要 Node。不拉源码的，
从 Releases 下 `chorograph.mjs` 和 `Chorograph.html` 放在一起，
把下面的 `node cli/main.ts` 换成 `node chorograph.mjs`：

```bash
cd app
node cli/main.ts new strategic -o 沧海.json --name 沧海 --flat --km-per-deg 100 --bbox 0,0,30,20 --span 1000,1200
node cli/main.ts example shape -o 地形.json             # 一份地形描述：海岸、山脉、关口、河，照着改
node cli/main.ts shape 沧海.json 地形.json              # 照描述做出山河，别的不动
node cli/main.ts check 沧海.json                       # 写错的键、落在海里的城、赶不到的行军
node cli/main.ts route 沧海.json 北都 铁门关           # 多远、要走几天
node cli/main.ts shot 沧海.json -o 沧海.png --when 1120   # 要先 npm run build，用本机的 Edge 或 Chrome
```

存档格式写在 [`docs/format.md`](docs/format.md)，两张小样例在 [`examples/`](examples/)。

## 能力边界

- **不支持移动端和触屏。** 这是明确的取舍，不是还没做。
- **文件夹图库只在 Chromium 系浏览器上可用**，因为它依赖 File System Access。
  用别的浏览器会退回 IndexedDB。
- **地形是程序化生成加水文启发式侵蚀，不是地质气候模拟。** 它追求的是可信的制图观感，
  别拿它的地貌当科学结论。
- **行军天数是简化模型。** 难走的地按倍数折成更长的里程，走官道折半，再除以每天的速度；
  过河、补给、天气都不算。早先建的图按旧口径算，不折合，设置里可以换。别把那个天数当精确值。
- **只能出 PNG，没有矢量导出。界面只有中文。**
- **离线单文件下有两件事做不了**：导出只读网页要读取自身产物，`file://` 下取不到；
  只读链接也复制不了，离线版的网址是本机路径，别人打不开。这些在在线版上都正常。
- **只读分享链接把整张图编码在 URL 里**，大图的链接会很长，可能被聊天软件截断；
  超过 1 MB 浏览器就打不开了，程序不给复制。大图发只读网页，或者发导出的 JSON 让对方导入。

## 许可证

GNU Affero 通用公共许可证 v3.0 或更高版本 —— 见 [LICENSE](LICENSE)。
Copyright (c) 2026 Lynthar。
