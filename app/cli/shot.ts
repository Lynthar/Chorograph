/* 出图：起一个只在本机的临时服务，把图交给网页版，用本机的 Edge / Chrome 无头打开、截图。
   每次用新的临时配置目录，不碰浏览器里已有的图 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Oops } from "./scene.ts";

const BROWSERS = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/bin/microsoft-edge"
];
const OURS = /github\.com\/Lynthar\/Chorograph/, SOURCE = /<script[^>]+src="\/src\//;
/** 是构建好的舆图网页版：带着舆图自己的标记，也不是源码里的入口页（后者要开发服务器，直接打开会一直停在「启动中」） */
const built = (f: string): boolean => { if (!existsSync(f)) return false; const s = readFileSync(f, "utf8"); return OURS.test(s) && !SOURCE.test(s); };
/** 网页版在哪：命令里给的、环境变量、命令行文件旁边、源码仓库的构建产物。不找当前目录：别人给的目录里的网页会被当成程序跑起来 @throws {Oops} */
export function findApp(given: string | undefined, here: string): string {
  const name = ["Chorograph.html", "index.html"], all = given ? [given] : [process.env.CHOROGRAPH_HTML || "", ...name.map(n => path.join(here, n)), path.join(here, "../dist/index.html")];
  const hit = all.find(f => f && built(f));
  if (!hit && given && existsSync(given)) throw new Oops(`${given} ${SOURCE.test(readFileSync(given, "utf8")) ? "是源码里的入口页，要用构建好的那份（npm run build 之后的 dist/index.html）" : "不是舆图的网页版"}`);
  if (!hit) throw new Oops(`出图要用网页版，没找到${given ? ` ${given}` : ""}。下载 Chorograph.html 放在命令行文件旁边（https://github.com/Lynthar/Chorograph/releases），在源码仓库里先 npm run build，或用 --app 指过去`);
  return hit;
}

export interface Frame { T: number; out: string; hash: string }
export interface ShotOpts { app: string; browser?: string; json: string; w: number; h: number; ui: boolean; frames: Frame[]; waitS: number }
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** 逐张截图，返回网页报的错 @throws {Oops} 没有浏览器、打不开、等过了时限 */
export async function shoot(o: ShotOpts): Promise<string[]> {
  const bin = o.browser || process.env.CHOROGRAPH_BROWSER || BROWSERS.find(existsSync);
  if (!bin) throw new Oops("没找到 Edge 或 Chrome，用 --browser 指到可执行文件");
  /* 浏览器的沙箱只在两种时候关：root 下 Chrome 自己不肯带沙箱起来，或者明写了要关 */
  const open = process.platform === "linux" && (process.getuid?.() === 0 || process.env.CHOROGRAPH_NO_SANDBOX === "1");
  const html = readFileSync(o.app);
  const srv = createServer((q, r) => {
    const u = (q.url || "/").split("?")[0], json = u === "/map.json";
    if (!json && u !== "/") { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { "content-type": json ? "application/json" : "text/html; charset=utf-8", "cache-control": "no-store" });
    r.end(json ? o.json : html);
  });
  await new Promise<void>(r => srv.listen(0, "127.0.0.1", () => r()));
  const prof = mkdtempSync(path.join(tmpdir(), "chorograph-"));
  const br = spawn(bin, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${prof}`, "--no-first-run", "--no-default-browser-check",
    ...(open ? ["--no-sandbox"] : []), "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const gone = new Promise<void>(r => br.on("exit", () => r()));
  const onSig = (): never => { br.kill(); process.exit(130); };
  process.on("SIGINT", onSig); process.on("SIGTERM", onSig);
  try {
    const url = await new Promise<string>((res, rej) => {
      let buf = "";
      br.stderr!.on("data", d => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
      br.on("error", e => rej(new Oops(`浏览器起不来（${bin}）：${e.message}`)));
      br.on("exit", () => rej(new Oops(`浏览器起不来（${bin}）${process.platform === "linux" && !open ? "。容器里常是沙箱起不来，信得过这台机器就设 CHOROGRAPH_NO_SANDBOX=1 再试" : ""}`)));
      setTimeout(() => rej(new Oops("浏览器 60 秒没有起来")), 60000).unref();
    });
    const ws = new WebSocket(url), errs: string[] = [], waits = new Map<number, { res(v: any): void; rej(e: Error): void }>();
    let seq = 0, sessionId: string | undefined;
    await new Promise<void>((r, j) => { ws.onopen = () => r(); ws.onerror = () => j(new Oops("连不上浏览器")); });
    ws.onmessage = ev => {
      const m = JSON.parse(String(ev.data)), w = waits.get(m.id);
      if (w) { waits.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
      if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    };
    const send = (method: string, params: object = {}): Promise<any> => new Promise((res, rej) => { const id = ++seq; waits.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
    const ev = async (expression: string): Promise<any> => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
    const page = (await send("Target.getTargets")).targetInfos.find((t: { type: string }) => t.type === "page");
    sessionId = (await send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).sessionId;
    await send("Runtime.enable"); await send("Page.enable");
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });   // 无头窗口被当成遮挡时不画帧
    const size = (w: number, h: number): Promise<any> => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    const box = `(()=>{const r=document.getElementById("canvasWrap").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`;
    let W = o.w + (o.ui ? 0 : 320), H = o.h + (o.ui ? 0 : 130);
    /** 反复问网页，直到回 true；回一句话的是还缺什么，过了时限返回最后那句 */
    const until = async (expr: string, t0: number): Promise<string | null> => {
      for (;;) {
        const r = await ev(expr).catch(() => false);
        if (r === true) return null;
        if (typeof r === "string" && r.startsWith("err:")) throw new Oops(`网页打不开这张图：${r.slice(4, 400)}`);
        if (Date.now() - t0 > o.waitS * 1000) return String(r || "");
        await sleep(100);
      }
    };
    for (const f of o.frames) {
      await size(W, H);
      await send("Page.navigate", { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/?f=${f.T}#sample=map.json&year=${f.T}${f.hash}` });
      const t0 = Date.now(), ready = `(()=>{const h=document.getElementById("hud"),e=document.getElementById("err");if(e&&getComputedStyle(e).display!=="none"&&e.textContent)return "err:"+e.textContent;return !!h&&/°\\/px/.test(h.textContent)&&!document.querySelector(".loading,.lib-loading")})()`;
      await sleep(400);
      if (await until(ready, t0) != null) {
        const saw = String(await ev(`document.body.innerText.replace(/\\s+/g," ").trim().slice(0,120)`).catch(() => ""));
        throw new Oops(`等了 ${o.waitS} 秒，图还没画出来。用的网页版是 ${o.app}，页面上写着「${saw}」${errs.length ? `，报错：${errs[0].slice(0, 200)}` : ""}。还在算地形就用 --wait 加长（自动生成的大图头一次要一两分钟）`);
      }
      if (!o.ui) {   // 可见区调到要的大小：面板与时间轴的尺寸随版本变，量了再改
        const b = await ev(box);
        if (Math.abs(b.width - o.w) > 0.5 || Math.abs(b.height - o.h) > 0.5) { W += Math.round(o.w - b.width); H += Math.round(o.h - b.height); await size(W, H); }
      }
      await sleep(300);   // 面板的过渡；图片载进来要等网页的下一拍重画（250 毫秒一拍）
      /* 疆域分几帧画，视域与高点在另一条线上算：网页说齐了才截 */
      const pend = `document.getElementById("hud").dataset.pend`;
      if (await ev(`${pend}==null`)) throw new Oops(`网页版（${o.app}）比命令行旧，说不出画没画齐。两样换成同一版的`);
      const lack = await until(`${pend}===""||${pend}`, t0);
      if (lack != null) throw new Oops(`等了 ${o.waitS} 秒，${lack}还没画出来，没有出图。用 --wait 加长`);
      const clip = o.ui ? { x: 0, y: 0, width: W, height: H } : await ev(box);
      const r = await send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } });
      writeFileSync(f.out, Buffer.from(r.data, "base64"));
    }
    ws.close();
    return errs;
  } finally {
    process.off("SIGINT", onSig); process.off("SIGTERM", onSig);
    br.kill(); srv.close();
    await Promise.race([gone, sleep(5000)]);
    for (let k = 0; k < 40; k++) { try { rmSync(prof, { recursive: true, force: true }); break; } catch { await sleep(100); } }   // 刚退出时文件还被占着
  }
}
