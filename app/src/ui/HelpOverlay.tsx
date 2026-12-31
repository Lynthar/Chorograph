/* 帮助弹层：.scrim 遮罩 + .modal，正文分节折叠，顶上一排目录（点目录＝展开那一节并滚过去；展开与收起的规则在 ./helpfold）。
   帮助是交互契约，错的比没有更糟：改快捷键、子工具或面板上的叫法时**此处必须同步**。
   只写能做什么、怎么做；存档键名、开发经过与还没做的事不进这里。关闭：按钮 / Esc（外壳 keydown）/ 点遮罩空白。 */
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { helpOpenSig } from "../app/state.ts";
import { scrimProps, useModalFocus } from "./modal.ts";
import { foldJump, foldStart, foldToggle, lastHelpSec } from "./helpfold.ts";

/** 各节：id、目录与节头上的名字、正文 */
const HELP: readonly { id: string; t: string; html: string }[] = [
{ id: "look", t: "看图", html: `<table>
    <tr><td>平移与缩放</td><td>左键拖动平移，滚轮缩放到光标。编辑时改用<b>中键拖</b>，或<b>按住 <kbd>空格</kbd> 再左键拖</b>。</td></tr>
    <tr><td>看详情</td><td>点图上的地点、事件、部队或连线，右侧检查器出它的卡片；点作战线出悬浮框，挂在事件上的连事件的卡片一起出。<kbd>Ctrl</kbd>+<kbd>K</kbd> 按名字搜地点、派系与连线，选中就跳过去。</td></tr>
    <tr><td>工具轨</td><td><b>览</b>（浏览）看图，左栏是事件时间线；<b>测</b>（量测）；<b>绘</b>（绘制）；<b>军</b>（部队）；<b>层</b>（图层）开关图层，最底下的<b>图例</b>按图上这一刻真有的东西列。</td></tr>
    <tr><td>地点</td><td>记号的颜色是当刻的归属，灰＝中立。缩远只剩大城；名字放不下就不写。</td></tr>
    <tr><td>派系范围</td><td>涂了疆域的按涂的画；没涂的按归它的地点围出实线框。</td></tr>
    <tr><td>底图样式</td><td>在「层」里切。<b>观感底图</b>把地类边界画成自然的曲线，位置最多偏约一格半；<b>推演底图</b>按格平涂，每格的颜色就是光标读数与寻路读到的那一格。</td></tr>
  </table>` },
{ id: "measure", t: "量测", html: `<table>
    <tr><td>量距</td><td>依次点多处，给逐段距离与总计；右键撤掉上一点。</td></tr>
    <tr><td>行军</td><td>依次点起点与终点，按地形算路：水行只走水域（导入高程建的图上可填<b>吃水</b>，绕开浅水），飞行走直线。给出里程、折合里程、各速度档的耗时与沿途地形、途经地。</td></tr>
    <tr><td>耗时</td><td>按<b>折合里程</b>算：陆行平原 1 km 记 1 km，丘陵 1.6、森林 1.8、山地 3.2、涉水 9，走官道减半。河不算障碍，过河不另加时间。</td></tr>
    <tr><td>里程怎么来</td><td>球面图按大圆距离，由星球半径定；平面图按直线距离，由每度里程定。觉得某国太大或太小，挪动城池，里程跟着变。</td></tr>
  </table>` },
{ id: "time", t: "时间轴", html: `<table>
    <tr><td>拨与播</td><td>图上一切按时间轴的那一刻显示。拖它，或按 <kbd>P</kbd> 播放：战略图按年或月走，战术图在相位之间连着放。</td></tr>
    <tr><td>粒度</td><td>右端两枚小钮切年 / 月，战术图是日 / 时。这一年（日）里还有更细的内容时，读数旁会出一句提示，点它就切过去。月份写「3107-3」，真实历法可写「前216-8」。</td></tr>
    <tr><td>起止</td><td>缺省按图里的内容定；点时间轴<b>两头的读数</b>可以自己定，也在那里还原。</td></tr>
    <tr><td>存在时段</td><td>图上的东西大多能写起止，不填＝一直在。<b>止不含</b>：止填 3107，拨到 3107 就不在了。要给接下来新画的加，勾上绘制面板的 <b>⏳</b>；「此刻」钮把「起」填成时间轴现在的时刻。</td></tr>
    <tr><td>归属沿革</td><td>地点的表单里写哪一年起归谁。派系也能写宗主，疆域填它的颜色。</td></tr>
    <tr><td>相位与分帧出图</td><td>战术图右端的<b>「相位」</b>记下要出图的时刻，可以跳过去、改名、删除；<b>「🎞 分帧出图」</b>每个相位出一张 PNG。</td></tr>
  </table>` },
{ id: "draw", t: "绘制", html: `<table>
    <tr><td>选择</td><td>没选子工具就是选择：点选，拖着移动；空白处拖＝框选，拖其中一个就整组挪。选中了地点或框选时，方向键微调位置；<kbd>Delete</kbd> 删除。</td></tr>
    <tr><td>检查器</td><td>改完一格就存，改错了用撤销。</td></tr>
    <tr><td>地点</td><td>先选类别再点空白处，具体类型在检查器里改。<b>事件点</b>也在这一排，带发生年份：没发生的淡显，正在发生的加红圈。</td></tr>
    <tr><td>连线</td><td>河流与工事按住拖一笔；道路、轨道、商路依次点两地，或选「手画折线」。只有道路让行军变快；轨道归了派系就用派系的颜色。</td></tr>
    <tr><td>改线的形状</td><td>手画的线与作战线，点中后拖线上的<b>圆点</b>；拖段中间的小点添一个，右键删一个。</td></tr>
    <tr><td>涂域</td><td>给派系涂疆域，可分几个时段层；橡皮＝反涂。</td></tr>
    <tr><td>海与湖</td><td>点湖（海要用「选择」工具点）看水面、起名字，把这一片改成海（水面 0 m）或湖（取岸上最低处）。</td></tr>
    <tr><td>布景与标注</td><td>印章点一个或按住播撒。标注是自由文字，可固定在屏幕四角。</td></tr>
    <tr><td>笔刷</td><td><kbd>Alt</kbd>+滚轮调大小，按键见「快捷键」。笔刷条上的公里数按南北向算。</td></tr>
  </table>` },
{ id: "terrain", t: "画地形", html: `<table>
    <tr><td>四页分开涂</td><td><b>地貌</b>改地形的种类，涂过的地方手雕的高程一并复位；<b>生态</b>改地面与行军代价，边涂边落印章；<b>高程</b>只改高低；<b>气候</b>（战略图）只改配色、林线与雪线。每页的橡皮只擦本页涂的。</td></tr>
    <tr><td>带时段的涂改</td><td>勾着 ⏳ 涂，只在那段时间盖住原来的地形：起填 101、止留空涂成丘陵，101 年之前还是平地。这时橡皮也只擦那段；没勾时，叠着几层的一次擦一层。</td></tr>
    <tr><td>雕刻高程</td><td>一笔之内每格只改一次，要更高就松手再画；「擦回原样」去掉手雕部分。</td></tr>
    <tr><td>造山、造盆地</td><td>自动生成的战略图两样都有，导入高程的只有造山。涂的是<b>目标</b>：橙＝峰高，蓝＝盆底。点<b>应用</b>才长出来，点<b>放弃</b>就丢掉。导入图上长出来的山用<b>擦回原样</b>擦。</td></tr>
    <tr><td>盆里的水</td><td>来水多的成<b>外流湖</b>（出湖的河多数没有画出来），只够蒸发的成<b>咸湖</b>，更少的是<b>盐滩</b>；与海之间没有陆地挡着就<b>被海灌进</b>。</td></tr>
    <tr><td>河</td><td>不跟着地形动，改了它脚下的地形要重画。自动生成的河在造山、造盆地应用后会重排，你改过的不动。</td></tr>
  </table>` },
{ id: "erode", t: "侵蚀与读高程", html: `<table>
    <tr><td>侵蚀计算</td><td>把画出来的隆起刻出山脊与河谷。它是照着水流推出来的示意地形，不是地质模拟。三档在设置里：<b>手动</b>（新图的缺省）＝笔落即最终，点地形工具底部的<b>侵蚀</b>才把涂改收进底图、整图重算；<b>自动</b>＝每次涂改后都重算；<b>关闭</b>＝不刻沟谷。</td></tr>
    <tr><td>要等多久</td><td>上游一道岭会改下游的每条谷，所以得整图算，算完才一次换上，进度在顶栏。第一次打开一张大图要一分钟上下，算过的再开只要几秒；同样的地形总是算出同样的山。</td></tr>
    <tr><td>等高线</td><td>疏密按眼前这一块的坡度定，放大就变密，最密到设置里的「最细等高距」；每第 5 条加粗、带高程数字。平缓处自动补虚线：长虚线是半距，短虚线是四分之一距。</td></tr>
    <tr><td>高点与水面</td><td>「标高点」层标出山顶的海拔与内陆水面的高度。</td></tr>
    <tr><td>山影不当读数</td><td>等高线、高程数字、光标读数、视域出自同一份高程。山坡的明暗为了看得清做过夸张，几米的埂也有影子。</td></tr>
  </table>` },
{ id: "event", t: "事件与作战线", html: `<table>
    <tr><td>事件点</td><td>分战役、政事、灾异、异象、其他。左栏「览」是<b>事件时间线</b>，点一条就跳到那一刻。只有战役带对阵、结果与作战线。</td></tr>
    <tr><td>战略图的线</td><td>在战役事件点的表单里画<b>攻势线</b>（带箭头）与<b>防线</b>（带齿，有齿的一侧朝敌），事件当年或选中该事件时显示。</td></tr>
    <tr><td>战术图的线</td><td>在「军」面板里画，按各自的起止显示：<b>防线</b>；<b>轨迹</b>（细虚线）；<b>补给线</b>（点划线，从后方画向部队，小箭头＝补给流向；断了就把「止」填到断的那一刻）；<b>开火线</b>（从射手画向目标，播放时弹药飞过去炸开，不判命中）。</td></tr>
    <tr><td>改线</td><td>点图上的线出悬浮框：派系、部队、标注与起止都在那里改。攻势线与防线还能改粗细、换成虚线；防线、补给线、开火线可以翻转。</td></tr>
    <tr><td>战场记号</td><td>战术图「绘 → 标注」可以落<b>起火、沉没、阵亡、轰炸</b>，轰炸播放时会炸开。</td></tr>
    <tr><td>该用哪种</td><td>两军之间的线在「军」；留在地上的事用标注的记号；跟着部队走的状态在部队的「动向」里。</td></tr>
  </table>` },
{ id: "tac", t: "战术图", html: `<table>
    <tr><td>从战略图生成</td><td>选中事件点，点<b>「⚔ 生成战术图」</b>。当年的地形、地点、标注、连线、派系与布景按现状带过去，此后两张图各改各的；部队、事件点、作战线与显示设置不带。已有战术图的事件点，记号右下有一张小图纸。战术图顶栏「⬆ 战略图」回来。</td></tr>
    <tr><td>单独新建</td><td>图库「🆕 新建地图」选「战术战场」，或「📥 导入」真实高程。</td></tr>
    <tr><td>与战略图的分别</td><td>战术图的时间细到日与时，另有士气、火力与视野圈、正面、各种线、相位与核对行军。战略图上的部队只记归属、兵种、兵力、装备、速度与逐年位置。</td></tr>
    <tr><td>兵种</td><td><b>陆军、海军、空军</b>的移动方式是定的，<b>侦察、指挥、后勤</b>自己选。具体是什么部队，用装备和名字说。</td></tr>
    <tr><td>正面</td><td>填了正面的部队放大后按比例画，画成<b>前沿线</b>还是<b>防区</b>在设置里选。</td></tr>
  </table>` },
{ id: "unit", t: "部队", html: `<table>
    <tr><td>摆放与动向</td><td>「军」面板「＋ 新增部队」，把那一行拖到图上。拨到某一刻再拖它，记下那时的位置，同一刻重拖＝改写。兵力、状态等在<b>「动向」</b>里逐航点改，更多的在「▸ 更多」：从那里起生效，留空＝沿用，填 0、填「无」或选「无所属」＝没有。</td></tr>
    <tr><td>行军账</td><td><b>速度</b>是在平原上、不走官道时一天走的里程，走官道快一倍；一天按行军 8 小时（三分之一日）计。每天要多走几个小时才到＝<b>强行军</b>（标黄），不歇也到不了＝<b>超速</b>（标红）。只按里程算的旧战术图，在设置里换成新口径。</td></tr>
    <tr><td>核对行军</td><td>把全图的行程算一遍，没填速度的只核路线；改了图再点一次。点一条就跳过去。</td></tr>
    <tr><td>装备</td><td>选<b>类型</b>、填<b>型号</b>与数量。不与人数相加；合计时同类型的加在一起。</td></tr>
    <tr><td>记号</td><td>填到几成＝兵力或装备 ÷ 满编，越淡士气越低；角上小图标＝状态；拖箭头尖改朝向。</td></tr>
    <tr><td>一摞</td><td>同派系的记号快叠上时并成一摞（×N）。同一<b>上级</b>的离得远些也并，名字写上级。点一下选中一支，再点换下一支。</td></tr>
  </table>` },
{ id: "sight", t: "视域", html: `<table>
    <tr><td>怎么看</td><td>选中的部队，虚线圈是填的半径，里头填了色的才是真看得见、打得到的地方。没选中的，同一派系的并成一条外轮廓。<b>看得见不等于打得到</b>：各圈按自己的半径分别判，互不裁切。</td></tr>
    <tr><td>视野</td><td>从部队驻地里最高的一处，加上<b>观察高度</b>看出去：被地形挡住的、沉到地平线以下的看不见。</td></tr>
    <tr><td>火力</td><td><b>直射</b>按视线判；<b>曲射</b>按射角的弹道判，弹道最高到「射程 × tan(射角) ÷ 4」，山高过它就打不过去。没指明就按曲射，飞行部队恒直射。半径空着＝没有。</td></tr>
    <tr><td>飞行部队</td><td>按<b>飞行高度</b>（海拔）从空中判，没填不判；动向里可以逐航点改。被他派看见时外面多一圈<b>探测圈</b>，卡片里写着是谁。</td></tr>
    <tr><td>目标高度</td><td>视野看的东西离地多高，不填按地面上的人算。雷达看飞机，就填飞机的高度。</td></tr>
    <tr><td>地点</td><td>要塞、炮台、雷达站等也能填，火力圈可以有好几个。</td></tr>
  </table>` },
{ id: "new", t: "新建与气候", html: `<table>
    <tr><td>先定尺度</td><td>世界形态、图幅与历法建好后不能再改；要换，用设置里的「🆕 以此参数新建地图」另开一张。球面图的图幅不能跨 180° 经线。</td></tr>
    <tr><td>地形初稿</td><td><b>自动生成</b>（战略图）按种子与几个滑杆长出一块大陆，连同山、河、湖与干湿；<b>战场模板</b>（战术图）有山口、河谷、丘陵三种；<b>空白平原</b>从零画起。初稿只是底子，涂改压在它上面。</td></tr>
    <tr><td>改初稿</td><td>设置里的「⟳ 换一换」只换种子的数字，点「应用」才照它重新生成，要等加载页算完。自动生成的河会重画；战场模板换成别的初稿，模板带来的河一并删掉。你画的与改过的都留着。</td></tr>
    <tr><td>气候</td><td>设置里的「气候」定陆地配色、林线与雪线，只动观感；<b>冰盖</b>把陆地画成全白、水面画成浮冰。战略图还能在「绘 → 地形 → 气候」把一片涂成别的气候；自动生成的图另有一份推出来的初稿，浅色显示，涂过的以涂的为准。</td></tr>
    <tr><td>历法</td><td>图库页「📅 历法」自定月数、每月日数、月名与每日几时，起名存下，新建时选用。</td></tr>
  </table>` },
{ id: "save", t: "存档与分享", html: `<table>
    <tr><td>图库</td><td>每张图自动保存在这个浏览器里。清站点数据、换电脑就没了，重要的图用设置里的「💾 导出 JSON」另存。</td></tr>
    <tr><td>文件夹图库</td><td>图库页「📁 链接文件夹」直接读写那个文件夹里的 .json（Edge、Chrome 可用），下次打开要再授权一次。</td></tr>
    <tr><td>导入</td><td>图库页「📥 导入」把文件变成新图：舆图的 .json、GeoJSON、GeoTIFF 高程（可以顺带按地势画出河）。图内设置里的「导入 JSON」是替换当前这张。</td></tr>
    <tr><td>出图</td><td>设置里「出图」一节：清晰度 ×1 到 ×4，取景选当前视野或整幅。</td></tr>
    <tr><td>只读分享</td><td>「🔗 复制只读链接」把整张图压进网址，不经服务器；链接太长时用「📄 导出只读网页」。对方改不了，点「↓ 存入我的图库」存成自己的再改。</td></tr>
    <tr><td>直达网址</td><td>网址后面加 <b>#map=图名</b>，打开就进那张图；再加 <b>&amp;base=flat</b> 用推演底图。</td></tr>
    <tr><td>Obsidian</td><td>设置里填库名，检查器的「🔗 打开双链」直接打开那篇笔记。</td></tr>
  </table>` },
{ id: "keys", t: "快捷键", html: `<table>
    <tr><td><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>4</kbd></td><td>览 / 测 / 绘 / 军</td></tr>
    <tr><td><kbd>Shift</kbd>+<kbd>1</kbd>～<kbd>7</kbd></td><td>绘制时：地形、地点、连线、涂域、布景、标注、部队；再按一次回到选择</td></tr>
    <tr><td><kbd>P</kbd>　<kbd>PgUp</kbd> <kbd>PgDn</kbd></td><td>播放或暂停；战术图上跳到上 / 下一个相位</td></tr>
    <tr><td><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> 与方向键</td><td>平移；绘制时选中了地点或框选，方向键改为微调位置</td></tr>
    <tr><td><kbd>+</kbd> <kbd>-</kbd>　<kbd>0</kbd></td><td>缩放；复位视角</td></tr>
    <tr><td>双击空白处，<kbd>Shift</kbd>+双击</td><td>放大，缩小（只在浏览时）</td></tr>
    <tr><td><kbd>Shift</kbd>+左键拖</td><td>框选（浏览、绘制的「选择」与部队工具里）</td></tr>
    <tr><td><kbd>[</kbd> <kbd>]</kbd>　<kbd>E</kbd>　<kbd>Alt</kbd>+点</td><td>笔刷大小；画笔与橡皮；取样</td></tr>
    <tr><td><kbd>Delete</kbd> <kbd>Backspace</kbd></td><td>删除选中的，只在绘制与部队工具里有效</td></tr>
    <tr><td><kbd>Ctrl</kbd>+<kbd>Z</kbd>　<kbd>Ctrl</kbd>+<kbd>Y</kbd></td><td>撤销；重做（也可 <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd>）</td></tr>
    <tr><td><kbd>Esc</kbd></td><td>逐层退出。拖着或画着时按它或 <kbd>Ctrl</kbd>+<kbd>Z</kbd>＝这一下作罢</td></tr>
    <tr><td>右键</td><td>撤掉量距的上一点，取消画线或连线起点，删单个布景或折点</td></tr>
    <tr><td><kbd>Ctrl</kbd>+<kbd>K</kbd>　<kbd>?</kbd></td><td>搜索；打开或关上帮助</td></tr>
  </table>` },
{ id: "about", t: "关于", html: `<div class="kv">舆图 Chorograph · 自由软件，以 <b>AGPL-3.0-or-later</b> 授权。
    <a class="link" href="https://github.com/Lynthar/Chorograph" target="_blank" rel="noopener">获取完整源代码</a>——
    你有权取得本程序及任何在线修改版的源码（AGPL §13）。</div>` },
];

/* 卡片单独成件：弹层关就整件卸载，useModalFocus 的清理（摘监听 / 还原焦点）才跑得到 */
function HelpCard() {
  const box = useRef<HTMLDivElement>(null), go = useRef(lastHelpSec.at), opened = useRef(false);
  const [open, setOpen] = useState(() => foldStart(HELP.map(h => h.id), lastHelpSec.at));
  useModalFocus(box);
  /* 滚到目录点的那一节，刚打开时滚到上次看的那一节：等它展开画完再滚，否则按收起时的高度滚过头。
     刚打开时不把焦点放到节头上：焦点归 useModalFocus，抢在它前面放，关掉帮助时就还原不到原来的地方 */
  useLayoutEffect(() => {
    const jump = opened.current;
    opened.current = true;
    if (!go.current) return;
    const el = box.current?.querySelector<HTMLElement>("#help_" + go.current);
    go.current = null;
    el?.scrollIntoView({ block: "start" });
    if (jump) el?.querySelector("summary")?.focus({ preventScroll: true });
  });
  return (
    <div class="modal" style={{ width: "780px" }} ref={box}
      role="dialog" aria-modal="true" aria-labelledby="helpTitle" tabIndex={-1}>
      <div class="mo-head">
        <span class="t" id="helpTitle">舆图 · 帮助</span><span class="s">? 随时呼出 · Esc 关闭</span>
        <button class="x tr" aria-label="关闭" onClick={() => { helpOpenSig.value = false; }}>✕</button>
      </div>
      <nav class="help-toc" aria-label="目录">
        {HELP.map(h => <button key={h.id} type="button" class="tbtn" onClick={() => { go.current = lastHelpSec.at = h.id; setOpen(foldJump(open, h.id)); }}>{h.t}</button>)}
      </nav>
      <div class="mo-body">
        {HELP.map(h => (
          <details key={h.id} id={"help_" + h.id} class="help-sec" open={open.has(h.id)} onToggle={e => {
            const now = e.currentTarget.open;
            if (now === open.has(h.id)) return;
            if (now) lastHelpSec.at = h.id;
            setOpen(foldToggle(open, h.id, now));
          }}>
            <summary>{h.t}</summary>
            <div dangerouslySetInnerHTML={{ __html: h.html }} />
          </details>
        ))}
      </div>
    </div>
  );
}

export function HelpOverlay() {
  if (!helpOpenSig.value) return null;
  return (
    <div id="help" class="scrim open" {...scrimProps(() => { helpOpenSig.value = false; })}>
      <HelpCard />
    </div>
  );
}
