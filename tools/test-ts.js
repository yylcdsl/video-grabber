// 端到端验证：老式 TS 清单（无 EXT-X-MAP）→ 扩展下载 → 落盘应为 .mp4，且能被 ffprobe 读懂。
// 用法：先跑 node tools/demo-server.js（8901），再 node tools/test-ts.js
process.env.NODE_PATH = 'D:\\tmp\\vgshots\\node_modules';
require('module').Module._initPaths();

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DEMO = process.env.VG_DEMO_PAGE || 'http://127.0.0.1:8901/?ts=1';
const DL_DIR = path.join(process.env.TEMP || 'C:\\Users\\lipeng\\AppData\\Local\\Temp', 'vgts-dl');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pickBrowser() {
  for (const p of [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ]) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('没找到 Edge');
}

(async () => {
  fs.rmSync(DL_DIR, { recursive: true, force: true });
  fs.mkdirSync(DL_DIR, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: pickBrowser(),
    headless: false,
    defaultViewport: null,
    userDataDir: path.join(process.env.TEMP, 'vgts-dl', 'profile'),
    args: ['--no-first-run', '--no-default-browser-check', `--load-extension=${ROOT}`, `--disable-extensions-except=${ROOT}`]
  });

  try {
    await sleep(1300);
    let extId = null;
    for (const t of browser.targets()) {
      if (t.type() === 'service_worker' && t.url().startsWith('chrome-extension://')) extId = t.url().split('/')[2];
    }
    if (!extId) throw new Error('扩展没加载起来');
    console.log('扩展 ID:', extId);

    const page = await browser.newPage();
    await page.goto(DEMO, { waitUntil: 'load' });
    await sleep(2600);

    const pop = await browser.newPage();
    await pop.setViewport({ width: 420, height: 760, deviceScaleFactor: 1 });
    await pop.goto(`chrome-extension://${extId}/ui/popup/index.html`, { waitUntil: 'load' });
    await sleep(1500);

    const cands = await pop.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const demo = tabs.find((t) => t.url && t.url.indexOf('127.0.0.1:8901') >= 0);
      if (!demo) return { err: '没找到演示页' };
      const resp = await chrome.runtime.sendMessage({ ch: 'vg', type: 'vg:ui:candidates', payload: { tabId: demo.id } });
      const list = (resp && resp.data && resp.data.candidates) || [];
      const mod = await import('./popup.js');
      await chrome.runtime.sendMessage({ ch: 'vg', type: 'vg:ui:clear-all-tasks' }).catch(() => {});
      document.getElementById('list').replaceChildren(...list.map(mod.renderCard));
      return { kinds: list.map((c) => c.kind), urls: list.map((c) => c.url), n: list.length };
    });
    console.log('候选:', JSON.stringify(cands));
    if (cands.err) throw new Error(cands.err);

    const clicked = await pop.evaluate(() => {
      const cards = [...document.querySelectorAll('#list .card')];
      const m3u = cards.find((c) => /M3U8/.test((c.querySelector('.badge') || {}).textContent || ''));
      if (!m3u) return false;
      const btn = [...m3u.querySelectorAll('button')].find((b) => b.textContent === '解析');
      if (!btn) return false;
      btn.click();
      return true;
    });
    if (!clicked) throw new Error('没有可解析的 M3U8 卡片');

    for (let i = 0; i < 60; i++) {
      await sleep(100);
      const ready = await pop.evaluate(() => {
        const r = document.getElementById('resolve');
        return !r.classList.contains('hidden') && document.querySelectorAll('#variants input[name="variant"]').length > 0;
      });
      if (ready) break;
    }

    const hint = await pop.evaluate(() => document.getElementById('resolveHint').textContent);
    console.log('解析提示:', hint);

    await pop.evaluate(() => {
      const r = document.querySelector('input[name="variant"]:checked') || document.querySelector('input[name="variant"]');
      if (r) r.click();
      document.getElementById('startBtn').click();
    });

    let done = null;
    for (let i = 0; i < 240; i++) {
      await sleep(100);
      const t = await pop.evaluate(async () => {
        try {
          const r = await chrome.runtime.sendMessage({ ch: 'vg', type: 'vg:ui:tasks' });
          const list = (r && r.data && r.data.tasks) || [];
          return list[0] || null;
        } catch (e) {
          return null;
        }
      });
      if (t && (t.status === 'done' || t.status === 'failed')) {
        done = t;
        break;
      }
      if (t && i % 10 === 0 && t.status) console.log('  …', t.status, t.done + '/' + t.total);
    }
    if (!done) throw new Error('任务 24s 内没有结束');
    console.log('任务:', JSON.stringify({ status: done.status, filename: done.filename, size: done.size, engine: done.mergeEngine, url: done.url, error: done.error }));

    // 等下载真正落盘
    let saved = null;
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      saved = await pop.evaluate(() => chrome.downloads.search({ limit: 1, orderBy: ['-startTime'] }).then((l) => (l && l[0]) || null));
      if (saved && saved.state === 'complete') break;
    }
    console.log('下载:', JSON.stringify(saved && { state: saved.state, file: saved.filename, bytes: saved.fileSize }));

    if (saved && saved.filename && fs.existsSync(saved.filename)) {
      const p = saved.filename;
      console.log('扩展名:', path.extname(p));
      try {
        const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,format_name:stream=codec_type,codec_name,width,height', '-of', 'default=noprint_wrappers=1', p], { encoding: 'utf8' });
        console.log('--- ffprobe ---\n' + probe.trim());
      } catch (e) {
        console.log('ffprobe 失败:', String(e.stdout || e.message).slice(0, 300));
      }
    }
  } finally {
    await sleep(500);
    await browser.close();
  }
})();



