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

<img src="docs/screenshots/tactical.png" alt="舆图的战术图：自动生成的海岸与山体、公里比例尺，底部是细到日与时的时间轴" width="100%">

<sub>一张新建的战术图——海岸、山体与生态带都由种子生成，左下是公里比例尺，
右下是光标处的高程读数，底下那条时间轴细到日与时。</sub>

<!-- 战略示例图：docs/screenshots/strategic.png，重拍后补在这里 -->

## 拿它做什么

**同一张图按年份演变。** 对象带 `since` / `until`，拖时间轴就能看疆域怎么变。
支持自定义历法，也支持真实地球历（儒略 / 格里高利，含公元前）。

**A\* 地形寻路，算的是行军。** 路径吃地形权重，给出里程、迂回率，以及按不同速度档
折算的天数。寻路跑在 Web Worker 里，不卡界面。

**战役烘焙成战术兵棋图。** 战略图上的一个事件点，可以一键展开成小范围的战术图：
时间粒度细到日与时，部队按天走航点，A\* 负责校验可达性。兵种分古代十四类、现代三十类，地点记号四类共十八种。

**分享与出图。** 一条自带整张图的链接、一个自包含的只读网页、一个演示态，对方不用装
任何东西。通用 GeoJSON 导入用一条管线统一处理 CHGIS、OHM、Azgaar；出图 ×1 到 ×4，PNG 带
pHYs 物理密度，可以直接进印刷流程。

## 安装

**在线版**，打开就能用，也可以装成 PWA：

```
https://lynthar.github.io/Chorograph/
```

**离线单文件**，从 [Releases](https://github.com/Lynthar/Chorograph/releases) 下
`Chorograph.html`，双击就能打开，也可以放在 U 盘里。

**硬件**：实测于 Chromium 内核的 Edge；8 GB 内存可用、推荐 16 GB；集成显卡可用，独立显卡
更顺。最大的战略图（约 150 万格）在浏览器里要约 3 GB 内存，首次打开要等后台地形计算一到
两分钟，之后再开几秒。从高程文件建的战略图可以更密，整球约 650 万格，要约 2.5 GB 内存、
十秒上下打开。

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

命令行也可以自己用，只要 Node：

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
