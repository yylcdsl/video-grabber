// 自动产出三张 1280×800 商店截图：加载未打包扩展 → 打开演示页 → 用真实 popup 代码渲染候选 → 真实点击「解析 / 开始下载」→ 截图合成。
// 用法： $env:NODE_PATH='D:\tmp\vgshots\node_modules'; node tools/make-shots.js
// 前置： tools/demo-server.js 在跑（127.0.0.1:8901），本机有 Edge/Chrome。
// 输出： dist/store/shot-1.png / shot-2.png / shot-3.png（dist 已 gitignore）

const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'dist', 'store');
const TMP = path.join(os.tmpdir(), 'vgshot');
const DEMO = 'http://127.0.0.1:8901';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
];

function pickBrowser() {
  for (const p of BROWSERS) if (fs.existsSync(p)) return p;
  throw new Error('没找到 Edge / Chrome');
}

function pngSize(file) {
  const b = fs.readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

function boardHtml(items, bg) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:1280px;height:800px;overflow:hidden;background:${bg}}
  </style></head><body>${items
    .map(
      (it) => `<div style="position:absolute;left:${it.x}px;top:${it.y}px;width:${it.w}px;height:${it.h}px;
      border-radius:${it.r || 0}px;overflow:hidden;box-shadow:${it.shadow || 'none'};filter:${it.filter || 'none'}">
      <img src="${it.src}" style="width:100%;height:100%;display:block"></div>`
    )
    .join('')}</body></html>`;
}

async function compose(board, items, file) {
  const f = path.join(TMP, 'board.html');
  fs.writeFileSync(f, boardHtml(items, '#0b0e13'), 'utf8');
  await board.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await board.goto('file:///' + f.replace(/\\/g, '/'), { waitUntil: 'load' });
  await board.evaluate(() => {
    return Promise.all(
      [...document.images].map((i) => (i.complete ? Promise.resolve() : new Promise((r) => (i.onload = i.onerror = r))))
    );
  });
  await sleep(120);
  await board.screenshot({ clip: { x: 0, y: 0, width: 1280, height: 800 } }).then((b) => fs.writeFileSync(file, b));
  console.log('写出', path.basename(file), pngSize(file).join('x'), Math.round(fs.statSync(file).size / 1024) + ' KB');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(TMP, { recursive: true });
  const profile = path.join(TMP, 'profile');
  fs.rmSync(profile, { recursive: true, force: true }); // 每次用干净配置，避免上一次的任务记录混进截图

  const browser = await puppeteer.launch({
    executablePath: pickBrowser(),
    headless: false,
    defaultViewport: null,
    userDataDir: path.join(TMP, 'profile'),
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1400,1000',
      `--load-extension=${ROOT}`,
      `--disable-extensions-except=${ROOT}`
    ]
  });

  try {
    await sleep(1300);
    let extId = null;
    for (const t of browser.targets()) {
      if (t.type() === 'service_worker' && t.url().startsWith('chrome-extension://')) extId = t.url().split('/')[2];
    }
    if (!extId) throw new Error('扩展没加载起来（没有 service worker 目标）');
    console.log('扩展 ID:', extId);

    // ---- 1) 演示页：1280×800 ----
    const pageTab = await browser.newPage();
    await pageTab.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await pageTab.goto(DEMO, { waitUntil: 'load' });
    await sleep(2400);
    // 暂停在 0:02：原生控制条会常显，画面看起来就是一个正在播放的播放器
    await pageTab.evaluate(() => {
      const v = document.querySelector('video');
      if (v) {
        v.pause();
        v.currentTime = 2;
      }
    });
    await sleep(300);
    const pagePng = path.join(TMP, 'page.png');
    await pageTab.screenshot({ clip: { x: 0, y: 0, width: 1280, height: 800 } }).then((b) => fs.writeFileSync(pagePng, b));
    console.log('演示页已截');

    const demoTabId = await pageTab.evaluate(() => chrome.tabs.query({}).then((t) => t.find((x) => x.active)).id)
      .catch(() => null);

    // ---- 2) popup 页：用真实 popup 模块渲染真实候选 ----
    const pop = await browser.newPage();
    await pop.setViewport({ width: 380, height: 560, deviceScaleFactor: 2 });
    await pop.goto(`chrome-extension://${extId}/ui/popup/index.html`, { waitUntil: 'load' });
    // popup.js 在 600ms 后会再刷一次候选（用的是它自己的 tabId，会把我们的渲染冲掉），等它刷完再接管
    await sleep(1500);

    const info = await pop.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const demo = tabs.find((t) => t.url && t.url.indexOf('127.0.0.1:8901') >= 0);
      if (!demo) return { err: '没找到演示页 tab' };
      const resp = await chrome.runtime.sendMessage({ ch: 'vg', type: 'vg:ui:candidates', payload: { tabId: demo.id } });
      const list = (resp && resp.data && resp.data.candidates) || [];
      if (!list.length) return { err: '后端没返回候选', resp };
      const mod = await import('./popup.js'); // 同一个模块实例，拿到导出
      // 先清干净旧任务记录，任务条里只留这次要展示的那条
      await chrome.runtime.sendMessage({ ch: 'vg', type: 'vg:ui:clear-all-tasks' }).catch(() => {});
      document.getElementById('list').replaceChildren(...list.map(mod.renderCard));
      document.getElementById('status').textContent = `检测到 ${list.length} 个媒体候选`;
      // 截图需要看到全部内容，放开弹窗的高度上限（真实弹窗是 560 滚动）
      document.body.style.maxHeight = 'none';
      return { n: list.length, kinds: list.map((c) => c.kind), h: document.body.scrollHeight };
    });
    console.log('候选:', JSON.stringify(info));
    if (info.err) throw new Error(info.err);

    await sleep(300);
    await pop.setViewport({ width: 380, height: Math.max(300, Math.min(820, info.h + 2)), deviceScaleFactor: 2 });
    await sleep(250);
    const listPng = path.join(TMP, 'popup-list.png');
    await pop.screenshot({ captureBeyondViewport: true }).then((b) => fs.writeFileSync(listPng, b));
    console.log('弹窗(列表)', pngSize(listPng).join('x'));

    // ---- 3) 真实点「解析」（M3U8 卡片）----
    const okResolve = await pop.evaluate(() => {
      const cards = [...document.querySelectorAll('#list .card')];
      const dump = cards.map((c) => ({
        badge: (c.querySelector('.badge') || {}).textContent,
        btns: [...c.querySelectorAll('button')].map((b) => b.textContent)
      }));
      const m3u = cards.find((c) => /M3U8|MPD/.test((c.querySelector('.badge') || {}).textContent || ''));
      if (!m3u) return { ok: false, dump };
      const btn = [...m3u.querySelectorAll('button')].find((b) => b.textContent === '解析');
      if (!btn) return { ok: false, dump };
      btn.click();
      return { ok: true, dump };
    });
    if (!okResolve.ok) throw new Error('没找到 M3U8 候选的「解析」按钮：' + JSON.stringify(okResolve.dump));
    for (let i = 0; i < 50; i++) {
      await sleep(100);
      const ready = await pop.evaluate(() => {
        const r = document.getElementById('resolve');
        return !r.classList.contains('hidden') && document.querySelectorAll('#variants input, #variants .variant, #variants button').length > 0;
      });
      if (ready) break;
    }
    const rInfo = await pop.evaluate(() => {
      document.body.style.maxHeight = 'none';
      return {
        h: document.body.scrollHeight,
        hint: document.getElementById('resolveHint').textContent,
        title: document.getElementById('resolveTitle').textContent,
        variants: document.querySelectorAll('#variants input[name="variant"]').length
      };
    });
    console.log('解析页:', JSON.stringify(rInfo));
    await pop.setViewport({ width: 380, height: Math.max(300, Math.min(820, rInfo.h + 2)), deviceScaleFactor: 2 });
    await sleep(250);
    const resolvePng = path.join(TMP, 'popup-resolve.png');
    await pop.screenshot({ captureBeyondViewport: true }).then((b) => fs.writeFileSync(resolvePng, b));
    console.log('弹窗(解析)', pngSize(resolvePng).join('x'));

    // ---- 4) 真实点「开始下载」，抓「下载中」那帧 ----
    await pop.evaluate(() => {
      const r = document.querySelector('input[name="variant"]:checked') || document.querySelector('input[name="variant"]');
      if (r) r.click();
      document.getElementById('startBtn').click();
    });
    // 回到列表视图，任务条会挂在列表下方，就是用户日常看到的样子
    await sleep(250);
    await pop.evaluate(() => document.getElementById('backBtn').click());
    let grabbed = null;
    for (let i = 0; i < 200; i++) {
      await sleep(50);
      const st = await pop.evaluate(() => {
        const bar = document.getElementById('taskBar');
        if (!bar || bar.classList.contains('hidden')) return null;
        const txt = bar.innerText.replace(/\s+/g, ' ').trim();
        const m = txt.match(/(\d+)\s*\/\s*(\d+)\s*片/);
        if (!m) return null;
        return { txt, done: +m[1], total: +m[2] };
      });
      if (st && st.done > 0 && st.done < st.total) {
        const p3 = path.join(TMP, 'popup-download.png');
        const d = await pop.evaluate(() => document.body.scrollHeight);
        await pop.setViewport({ width: 380, height: Math.max(300, Math.min(820, d + 2)), deviceScaleFactor: 2 });
        await sleep(90);
        await pop.screenshot({ captureBeyondViewport: true }).then((b) => fs.writeFileSync(p3, b));
        grabbed = st;
        console.log('抓到下载中:', st.txt.slice(0, 100));
        break;
      }
    }
    if (!grabbed) {
      // 兜底：把任务面板打开，拍一张已有任务记录的画面
      await pop.evaluate(() => document.getElementById('panelBtn').click());
      await sleep(1200);
      const p3 = path.join(TMP, 'popup-download.png');
      await pop.screenshot({ captureBeyondViewport: true }).then((b) => fs.writeFileSync(p3, b));
      console.log('没抓到分片进度，已改拍任务面板');
    }

    // ---- 5) 合成 1280×800 ----
    const board = await browser.newPage();
    const F = (n) => 'file:///' + path.join(TMP, n).replace(/\\/g, '/');

    const [lw, lh] = pngSize(listPng);          // 2x 像素
    const s1 = Math.min(1, 700 / lh, 780 / lw);  // 贴右侧，留出页面主体
    const w1 = Math.round(lw * s1);
    const h1 = Math.round(lh * s1);
    await compose(
      board,
      [
        { src: F('page.png'), x: 0, y: 0, w: 1280, h: 800 },
        { src: F('popup-list.png'), x: 1280 - w1 - 18, y: Math.round((800 - h1) / 2), w: w1, h: h1, r: 10,
          shadow: '0 24px 60px rgba(0,0,0,.62)' }
      ],
      path.join(OUT, 'shot-1.png')
    );

    for (const [src, name] of [
      ['popup-resolve.png', 'shot-2.png'],
      ['popup-download.png', 'shot-3.png']
    ]) {
      const [w0, h0] = pngSize(path.join(TMP, src));
      const s = Math.min(1, 720 / h0, 900 / w0);
      const w = Math.round(w0 * s);
      const h = Math.round(h0 * s);
      await compose(
        board,
        [
          { src: F('page.png'), x: 0, y: 0, w: 1280, h: 800, filter: 'brightness(.62) blur(3px)' },
          { src: F(src), x: Math.round((1280 - w) / 2), y: Math.round((800 - h) / 2), w, h, r: 12,
            shadow: '0 28px 70px rgba(0,0,0,.68)' }
        ],
        path.join(OUT, name)
      );
    }
    console.log('完成 →', OUT);
  } finally {
    await browser.close();
  }
})();
