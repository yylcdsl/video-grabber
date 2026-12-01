// MAIN world 内容脚本：运行在页面上下文。
// 职责：嗅探媒体 URL、扫描 DOM、以页面身份抓清单/分片/字幕、AES-128 解密、分片上传到扩展。
// 注意：此文件必须自包含（内容脚本不能 import），保持纯 IIFE。

(function () {
  'use strict';
  const NS = '__vidgrabMain__';
  if (window[NS]) return;
  window[NS] = true;

  const CH = 'vg';
  const EXT_RE = /\.(m3u8|mpd|mp4|m4s|m4v|ts|webm|mov|vtt|srt|m4a|mp3)(\?|#|$)/i;
  const MEDIA_CT_RE = /(mpegurl|dash\+xml|video\/mp4|video\/webm|video\/mp2t)/i;
  const SUB_CT_RE = /(text\/vtt|application\/x-subrip)/i;
  const CHUNK_SLICE = 3 * 1024 * 1024;

  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  const origXhrOpen = window.XMLHttpRequest && XMLHttpRequest.prototype.open;
  const origXhrSend = window.XMLHttpRequest && XMLHttpRequest.prototype.send;

  const abortSet = new Set();
  const keyCache = new Map(); // uri -> Uint8Array
  const seen = new Set();

  function post(type, payload) {
    try {
      window.postMessage({ ch: CH, from: 'main', type, payload }, '*');
    } catch (e) {
      /* ignore */
    }
  }

  function kindOf(url, contentType) {
    const ct = String(contentType || '');
    if (MEDIA_CT_RE.test(ct)) {
      if (/mpegurl/i.test(ct)) return 'm3u8';
      if (/dash\+xml/i.test(ct)) return 'mpd';
      if (/mp2t/i.test(ct)) return 'ts';
      if (/webm/i.test(ct)) return 'webm';
      return 'mp4';
    }
    if (SUB_CT_RE.test(ct)) return 'vtt';
    const m = String(url || '').match(EXT_RE);
    return m ? m[1].toLowerCase() : 'unknown';
  }

  // ---------- 分片识别（与 core/detect.js 同规则，内容脚本需自包含） ----------
  const FRAG_BASE =
    /^(?:init|seg|segment|frag|chunk|part)(?:[-_.][a-z0-9._-]*)?\.(?:mp4|m4s|m4f|m4a|ts)$/i;
  const FRAG_IN_PATH = /\/(?:init|seg|segment|frag|chunk|part)[-_.]/i;

  function fragmentInfo(url) {
    let u;
    try {
      u = new URL(url, location.href);
    } catch (e) {
      return { frag: false, parent: '' };
    }
    const p = u.pathname;
    const base = p.slice(p.lastIndexOf('/') + 1);
    const frag = /\.(m4s|m4f|m4a)$/i.test(base) || FRAG_BASE.test(base) || FRAG_IN_PATH.test(p);
    if (!frag) return { frag: false, parent: '' };
    // xxx.mp4/init-v1-a1.mp4 → 父资源 xxx.mp4（query 原样保留）
    let parent = '';
    const m = p.match(/^(.*\.(?:mp4|m4s|m4v|webm|mkv))\/[^/]*$/i);
    if (m && /\.(mp4|m4s|m4v|webm|mkv)$/i.test(m[1].slice(m[1].lastIndexOf('/') + 1))) {
      const nu = new URL(u.href);
      nu.pathname = m[1];
      parent = nu.href;
    }
    return { frag: true, parent };
  }

  function report(url, kind, source, hint, opts) {
    if (!url) return;
    if (/^(blob:|data:)/i.test(url)) return;
    // 分片/init 段本身不是可下载的视频：不进候选，但把它所属的完整资源补进来
    const fi = fragmentInfo(url);
    if (fi.frag) {
      if (fi.parent) queueProbe(fi.parent, 'parent', hint, true);
      return;
    }
    if (kind === 'unknown') {
      // 可疑地址（无扩展名）：在页面侧读文件头定性，不依赖后台存活
      if (opts && opts.suspect) queueProbe(url, source, hint);
      return;
    }
    if (!/^(mp4|m4v|webm|mov|mkv|ts|m3u8|mpd|vtt|srt)$/.test(kind)) {
      return;
    }
    const id = `${kind}|${url}|${(hint && hint.duration) || ''}|${(hint && hint.height) || ''}`;
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    post('vg:main:candidate', {
      url,
      kind,
      source,
      pageUrl: location.href,
      title: document.title || '',
      hint: hint || {},
      discoveredAt: Date.now()
    });
  }

  // ---------- 可疑地址定性（页面上下文，带 Cookie/Referer） ----------
  const probeSeen = new Set();
  const probeQueue = [];
  let probeRunning = 0;
  const PROBE_MAX = 4;

  function b64ToU8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function magicKind(u8, ct) {
    const c = String(ct || '').toLowerCase();
    if (c.indexOf('mpegurl') >= 0) return 'm3u8';
    if (c.indexOf('dash+xml') >= 0) return 'mpd';
    if (c.indexOf('video/mp4') >= 0) return 'mp4';
    if (c.indexOf('video/webm') >= 0) return 'webm';
    if (c.indexOf('video/mp2t') >= 0) return 'ts';
    if (c.indexOf('text/vtt') >= 0 || c.indexOf('x-subrip') >= 0) return 'vtt';
    if (!u8 || !u8.length) return 'unknown';
    let asc = '';
    const n = Math.min(u8.length, 2048);
    for (let i = 0; i < n; i++) asc += String.fromCharCode(u8[i]);
    const low = asc.toLowerCase();
    const trimmed = low.replace(/^\uFEFF/, '').replace(/^\s+/, '');
    if (trimmed.indexOf('#extm3u') === 0) return 'm3u8';
    if (low.indexOf('<mpd') >= 0) return 'mpd';
    if (trimmed.indexOf('webvtt') === 0) return 'vtt';
    const box = asc.substr(4, 4);
    if (box === 'ftyp') {
      const brand = asc.substr(8, 4);
      return /^qt/i.test(brand) ? 'mov' : 'mp4';
    }
    if (box === 'styp' || box === 'moof' || box === 'sidx') return 'm4s';
    if (box === 'moov' || box === 'mdat') return 'mp4';
    if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) {
      return low.indexOf('webm') >= 0 ? 'webm' : 'mkv';
    }
    if (u8[0] === 0x47 && (u8.length < 189 || u8[188] === 0x47)) return 'ts';
    return 'unknown';
  }

  function queueProbe(url, source, hint, isParent) {
    if (probeSeen.has(url)) return;
    probeSeen.add(url);
    probeQueue.push({ url, source, hint: hint || {}, isParent: !!isParent });
    pumpProbe();
  }

  function pumpProbe() {
    while (probeRunning < PROBE_MAX && probeQueue.length) {
      const job = probeQueue.shift();
      probeRunning += 1;
      fetchHead(job.url, 2048)
        .then((r) => {
          const kind = magicKind(b64ToU8(r.b64 || ''), r.ct);
          if (kind === 'unknown' || kind === 'm4s' || kind === 'm4a') return;
          // 父资源补探：hint 沿用分片那条（页面 <video> 的时长/分辨率就是整段的），
          // 但只带类型不带长度——分片的 content-length 对整段没有意义
          const hint = job.isParent
            ? Object.assign({}, job.hint, { sniffed: true, mime: r.ct || '', contentLength: 0 })
            : job.hint;
          report(job.url, kind, job.isParent ? 'parent' : job.source, hint);
        })
        .catch(() => {})
        .then(() => {
          probeRunning -= 1;
          pumpProbe();
        });
    }
  }

  // ---------- 网络嗅探 ----------
  function inspect(url, contentType, contentLength, source) {
    const kind = kindOf(url, contentType);
    if (kind === 'unknown') return;
    report(url, kind, source, {
      mime: contentType || '',
      contentLength: Number(contentLength) || 0
    });
  }

  if (origFetch) {
    window.fetch = function (input, init) {
      let url = '';
      try {
        url = typeof input === 'string' ? input : input && input.url ? input.url : '';
      } catch (e) {
        url = '';
      }
      const p = origFetch(input, init);
      try {
        p.then(
          (res) => {
            try {
              inspect(res.url || url, res.headers.get('content-type'), res.headers.get('content-length'), 'hook');
            } catch (e) {
              /* ignore */
            }
          },
          () => {}
        );
      } catch (e) {
        /* ignore */
      }
      return p;
    };
  }

  if (origXhrOpen && origXhrSend) {
    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__vgUrl = typeof url === 'string' ? url : url && url.href ? url.href : '';
      } catch (e) {
        /* ignore */
      }
      return origXhrOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      const xhr = this;
      try {
        xhr.addEventListener('load', function () {
          try {
            inspect(
              xhr.responseURL || xhr.__vgUrl || '',
              xhr.getResponseHeader('content-type'),
              xhr.getResponseHeader('content-length'),
              'hook'
            );
          } catch (e) {
            /* ignore */
          }
        });
      } catch (e) {
        /* ignore */
      }
      return origXhrSend.apply(this, arguments);
    };
  }

  // ---------- DOM 兜底 ----------
  function domHint(node) {
    const hint = {};
    try {
      const video = node.tagName === 'VIDEO' ? node : node.parentElement && node.parentElement.closest('video');
      if (video) {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          hint.duration = Math.round(video.duration * 10) / 10;
        }
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          hint.width = video.videoWidth;
          hint.height = video.videoHeight;
        }
      }
    } catch (e) {
      /* ignore */
    }
    return hint;
  }

  function scanDom() {
    let nodes;
    try {
      nodes = document.querySelectorAll('video, source, track');
    } catch (e) {
      return;
    }
    nodes.forEach((node) => {
      try {
        if (node.tagName === 'TRACK') {
          const src = node.getAttribute('src') || '';
          if (src) report(new URL(src, location.href).href, 'vtt', 'dom', { label: node.label || node.srclang || '' });
          return;
        }
        const src = node.currentSrc || node.src || node.getAttribute('src') || '';
        if (src && !/^(blob:|data:)/i.test(src)) {
          const kind = kindOf(src, '');
          const href = new URL(src, location.href).href;
          if (kind !== 'unknown') report(href, kind, 'dom', domHint(node));
          // <video> 正在播的地址必然可播，即便 URL 没有扩展名也值得让后台验证
          else if (node.tagName === 'VIDEO' || node.tagName === 'SOURCE') report(href, 'unknown', 'dom', domHint(node), { suspect: true });
        }
        // blob: 播放时真实地址不在 currentSrc，很多站点把它挂在自定义属性上
        const ds = node.dataset || {};
        const alt = [ds.src, ds.videoSrc, ds.video, ds.url, ds.source, ds.hls, ds.m3u8].filter(Boolean);
        for (const a of alt) {
          const href = new URL(String(a), location.href).href;
          const kind = kindOf(href, '');
          if (kind !== 'unknown') report(href, kind, 'dom', domHint(node));
        }
        const raw = node.getAttribute('data-video-src') || node.getAttribute('data-src');
        if (raw) {
          const href = new URL(raw, location.href).href;
          const kind = kindOf(href, '');
          if (kind !== 'unknown') report(href, kind, 'dom', domHint(node));
        }
      } catch (e) {
        /* ignore */
      }
    });
  }

  // 标准 meta/link 里声明的视频地址（og:video、preload）
  function scanMeta() {
    const nodes = [];
    try {
      nodes.push.apply(nodes, document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]'));
      nodes.push.apply(nodes, document.querySelectorAll('link[rel="preload"][as="video"], link[rel="preload"][as="fetch"], link[rel="preload"][as="track"]'));
    } catch (e) {
      return;
    }
    nodes.forEach((node) => {
      try {
        const href = node.getAttribute('content') || node.getAttribute('href') || '';
        if (!href || /^(blob:|data:)/i.test(href)) return;
        const url = new URL(href, location.href).href;
        const kind = kindOf(url, '');
        if (kind !== 'unknown') report(url, kind, 'page-data', {});
      } catch (e) {
        /* ignore */
      }
    });
  }

  // 已经发生过的请求：补回 hook 装载前 / 被 CSP 挡住 / 页面用其它方式发起的流
  const PERF_SKIP = /^(ts|m4s|m4a)$/;
  const SUSPECT_INITIATOR = /^(video|audio|xmlhttprequest|fetch|other)$/;
  const NOT_MEDIA_URL = /\.(jpe?g|png|gif|webp|svg|ico|css|js|json|woff2?|ttf|html?)(\?|#|$)/i;
  function scanPerf() {
    let entries;
    try {
      entries = performance.getEntriesByType('resource') || [];
    } catch (e) {
      return;
    }
    let scanned = 0;
    let suspects = 0;
    for (let i = 0; i < entries.length && scanned < 600; i++) {
      const entry = entries[i];
      const url = entry && entry.name;
      if (!url || /^(blob:|data:)/i.test(url)) continue;
      scanned += 1;
      const kind = kindOf(url, '');
      if (kind !== 'unknown') {
        if (PERF_SKIP.test(kind)) continue;
        report(url, kind, 'perf', { initiatorType: entry.initiatorType || '', transferSize: entry.transferSize || 0 });
        continue;
      }
      // 无扩展名的请求：只有视频/音频/网络请求发起、且体积不小，才当作可疑
      if (suspects >= 20) continue;
      if (!SUSPECT_INITIATOR.test(entry.initiatorType || '')) continue;
      if (NOT_MEDIA_URL.test(url)) continue;
      if ((entry.transferSize || 0) < 64 * 1024 && entry.initiatorType !== 'video' && entry.initiatorType !== 'audio') continue;
      suspects += 1;
      report(url, 'unknown', 'perf', { initiatorType: entry.initiatorType || '', transferSize: entry.transferSize || 0 }, { suspect: true });
    }
  }

  // 内联脚本 / JSON-LD 里出现的媒体地址（相当于"站点适配器"的通用版）
  const INLINE_RES = [
    /https?:\\?\/\\?\/[^\s"'<>\\]{6,600}?\.m3u8(?:[^\s"'<>\\]*)?/gi,
    /https?:\\?\/\\?\/[^\s"'<>\\]{6,600}?\.mpd(?:[^\s"'<>\\]*)?/gi,
    /https?:\\?\/\\?\/[^\s"'<>\\]{6,600}?\.(?:mp4|m4v|webm|mov|mkv)(?:[^\s"'<>\\]*)?/gi
  ];

  function unescapeSlashes(text) {
    return text.replace(/\\\//g, '/').replace(/\\u002[fF]/g, '/').replace(/&amp;/g, '&');
  }

  function scanInline() {
    let scripts;
    try {
      scripts = document.querySelectorAll('script:not([src])');
    } catch (e) {
      return;
    }
    let budget = 12 * 1024 * 1024; // 单次扫描的文本预算，防止超大页面卡顿
    scripts.forEach((node) => {
      const raw = node.textContent || '';
      if (!raw || raw.length > 2 * 1024 * 1024 || budget <= 0) return;
      budget -= raw.length;
      const text = unescapeSlashes(raw);
      for (const re of INLINE_RES) {
        let m;
        let hits = 0;
        re.lastIndex = 0;
        while ((m = re.exec(text)) && hits < 20) {
          hits += 1;
          const url = m[0];
          const kind = kindOf(url, '');
          if (kind === 'unknown') continue;
          try {
            report(url, kind, 'page-data', { from: 'inline' });
          } catch (e) {
            /* ignore */
          }
        }
      }
    });
  }

  let lastScanAt = 0;
  function scanAll(force) {
    // 用户主动重扫时清空去重表：页面缓存命中/请求早于 hook 时，只有重扫能把候选补回来
    if (force) {
      seen.clear();
      probeSeen.clear();
    }
    lastScanAt = Date.now();
    scanDom();
    scanMeta();
    scanPerf();
    scanInline();
  }

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    // 自动扫描最小间隔 2s：直播/弹幕类页面 DOM 变化极频繁，逐次全量扫描会卡
    if (Date.now() - lastScanAt < 2000) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanAll();
    }, 400);
  }

  if (document.documentElement) {
    try {
      const mo = new MutationObserver(scheduleScan);
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {
      /* ignore */
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanAll, { once: true });
  } else {
    scanAll();
  }
  // 视频元数据（时长/分辨率）通常晚于 DOM 就绪才可用，加载后补扫一次
  document.addEventListener('loadedmetadata', scheduleScan, true);
  // 内嵌地址常在播放器初始化后才写入，多补两轮
  setTimeout(() => scanAll(), 1500);
  setTimeout(() => scanAll(), 4000);

  // ---------- 抓取工具 ----------
  function sleep0() {
    return new Promise((r) => setTimeout(r, 0));
  }

  function u8ToB64(u8) {
    let s = '';
    const block = 0x8000;
    for (let i = 0; i < u8.length; i += block) {
      s += String.fromCharCode.apply(null, u8.subarray(i, i + block));
    }
    return btoa(s);
  }

  function hexToBytes(hex) {
    const h = String(hex || '').replace(/^0x/i, '').padEnd(32, '0').slice(0, 32);
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  // 页面身份请求：默认带 Cookie；跨域 CDN 常返回 ACAO:*（与凭据互斥，会直接被 CORS 拒绝），
  // 或签名/防盗链返回 401/403 时，去掉凭据再试一次。X/Twitter 的 video.twimg.com 属于前者。
  async function pageFetch(url, init) {
    const base = init || {};
    let res = null;
    let err = null;
    try {
      res = await (origFetch || fetch)(url, Object.assign({}, base, { credentials: 'include' }));
      if (res.status !== 401 && res.status !== 403) return res;
    } catch (e) {
      err = e;
    }
    try {
      return await (origFetch || fetch)(url, Object.assign({}, base, { credentials: 'omit' }));
    } catch (e2) {
      throw err || e2;
    }
  }

  // 单片超时：CDN 挂住连接时 fetch 不会自己结束，
  // 没有超时在页面上就表现为"一直在抓取分片"，且取消也只能干等。
  const SEG_TIMEOUT_MS = 30000;

  async function fetchBytes(url, attempts = 2) {
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), SEG_TIMEOUT_MS);
      try {
        const res = await pageFetch(url, { signal: ac.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        lastErr =
          e && e.name === 'AbortError'
            ? new Error(`分片请求超时（${Math.round(SEG_TIMEOUT_MS / 1000)}s）`)
            : e;
        await sleep0();
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error('抓取失败');
  }

  // expect: 'hls' | 'vtt' | '' —— 用于校验返回内容真的是清单/字幕，
  // 而不是被拦下来的 HTML 错误页或 JSON，避免"解析结果为空"这种看不出原因的情况。
  async function fetchText(url, expect) {
    let res;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), SEG_TIMEOUT_MS);
    try {
      res = await pageFetch(url, { cache: 'no-store', signal: ac.signal });
    } catch (e) {
      const timedOut = e && e.name === 'AbortError';
      throw new Error(
        timedOut
          ? `取清单超时（${Math.round(SEG_TIMEOUT_MS / 1000)}s 没有响应）`
          : `取清单请求失败（可能被 CORS/CSP 拦截）：${(e && e.message) || e}`
      );
    } finally {
      clearTimeout(timer);
    }
    const ct = res.headers.get('content-type') || '';
    let text = '';
    try {
      text = await res.text();
    } catch (e) {
      throw new Error(`读取清单响应失败：${(e && e.message) || e}`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText || ''}（${ct || '无 content-type'}）`.trim());
    if (text.length > 30 * 1024 * 1024) throw new Error('清单文件过大');
    const head = text.replace(/^\uFEFF/, '').trim().slice(0, 12).toUpperCase();
    if (expect === 'hls' && !head.startsWith('#EXTM3U')) {
      throw new Error(`返回内容不是 m3u8（${ct || '无 content-type'}）：${text.trim().slice(0, 120).replace(/\s+/g, ' ')}`);
    }
    if (expect === 'vtt' && !head.startsWith('WEBVTT')) {
      throw new Error(`返回内容不是字幕（${ct || '无 content-type'}）：${text.trim().slice(0, 120).replace(/\s+/g, ' ')}`);
    }
    return text;
  }

  // 只取前 N 字节（Range 被忽略时也只读到 N 就断开），用于文件头定性
  async function fetchHead(url, size) {
    const res = await pageFetch(url, { headers: { Range: `bytes=0-${size - 1}` } });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
    const reader = res.body && res.body.getReader ? res.body.getReader() : null;
    if (!reader) return { ct, b64: '', status: res.status };
    const chunks = [];
    let total = 0;
    try {
      while (total < size) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length) {
          chunks.push(value);
          total += value.length;
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch (e) {
        /* ignore */
      }
    }
    const out = new Uint8Array(Math.min(total, size));
    let off = 0;
    for (const c of chunks) {
      const take = Math.min(c.length, out.length - off);
      if (take <= 0) break;
      out.set(c.subarray(0, take), off);
      off += take;
    }
    return { ct, b64: u8ToB64(out.subarray(0, off)), status: res.status };
  }

  async function getKey(uri) {
    if (keyCache.has(uri)) return keyCache.get(uri);
    const bytes = await fetchBytes(uri);
    keyCache.set(uri, bytes);
    return bytes;
  }

  async function decryptSegment(bytes, keyBytes, ivHex) {
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
    const iv = hexToBytes(ivHex);
    // WebCrypto 的 AES-CBC 会自动完成 PKCS#7 去填充
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, bytes));
  }

  async function sendChunk(taskId, track, index, bytes) {
    const totalParts = Math.ceil(bytes.length / CHUNK_SLICE) || 1;
    for (let part = 0; part < totalParts; part++) {
      const slice = bytes.subarray(part * CHUNK_SLICE, (part + 1) * CHUNK_SLICE);
      post('vg:main:chunk', {
        taskId,
        track,
        index,
        part,
        parts: totalParts,
        b64: u8ToB64(slice)
      });
      await sleep0();
    }
  }

  async function fetchOneSegment(taskId, track, seg) {
    let bytes = await fetchBytes(seg.url);
    if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
      const keyBytes = await getKey(seg.key.uri);
      bytes = await decryptSegment(bytes, keyBytes, seg.key.ivHex);
    }
    await sendChunk(taskId, track, seg.index, bytes);
    return bytes.length;
  }

  // 单个轨道内的分片并发数。X/Twitter 这类 CDN 单分片只有几秒内容，
  // 串行时几乎全耗在 RTT 上；并发 3 路能把下载时间压到接近带宽上限。
  const SEG_CONCURRENCY = 4;

  async function runTrack(taskId, trackName, track) {
    if (!track || !track.segments || !track.segments.length) return false;
    const total = track.segments.length;
    let sent = 0;

    if (track.init) {
      try {
        const bytes = await fetchBytes(track.init.url);
        await sendChunk(taskId, trackName, -1, bytes);
      } catch (e) {
        post('vg:main:error', { taskId, track: trackName, message: `初始化段抓取失败: ${e.message}` });
        throw e;
      }
    }

    let cursor = 0;
    let stopped = false;
    let failed = null;

    const worker = async () => {
      while (!stopped) {
        if (abortSet.has(taskId)) {
          stopped = true;
          return;
        }
        const i = cursor++;
        if (i >= total) return;
        const seg = track.segments[i];
        try {
          await fetchOneSegment(taskId, trackName, seg);
        } catch (err) {
          // 部分站点清单的总时长大于实际分片数，尾部 404 视为正常结束
          if (/HTTP 404/.test(String(err && err.message)) && seg.index >= total - 1) {
            stopped = true;
            return;
          }
          failed = failed || err;
          stopped = true;
          return;
        }
        sent += 1;
        post('vg:main:seg-done', { taskId, track: trackName, done: sent, total });
      }
    };

    const lanes = Math.min(SEG_CONCURRENCY, total);
    await Promise.all(Array.from({ length: lanes }, () => worker()));

    if (abortSet.has(taskId)) {
      post('vg:main:error', { taskId, aborted: true, message: '已取消' });
      return false;
    }
    if (failed) throw failed;

    post('vg:main:track-done', { taskId, track: trackName, total: sent });
    return { sent };
  }

  // ---------- 整文件抓取 ----------
  // 直链在扩展侧下载会被防盗链（缺 Referer）或 CORS 拦住，这里用页面身份流式拉取，
  // 按 2MB 分块回传，由 offscreen 攒成 Blob 落盘。与站点无关，只看 URL 是否可 fetch。
  const FILE_MAX = 1.2 * 1024 ** 3;
  const FILE_SLICE = 2 * 1024 * 1024;
  const TEXTY_CT = /^(text\/|application\/(?:json|xml|html|x-www-form-urlencoded))/i;

  async function fetchFile(taskId, url) {
    let res;
    try {
      res = await pageFetch(url);
    } catch (e) {
      post('vg:main:file-error', { taskId, message: `请求失败：${(e && e.message) || e}` });
      return;
    }
    if (!res.ok) {
      post('vg:main:file-error', { taskId, message: `HTTP ${res.status}` });
      return;
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (TEXTY_CT.test(ct)) {
      try {
        const peek = (await res.text()).slice(0, 120).replace(/\s+/g, ' ');
        post('vg:main:file-error', { taskId, message: `该地址返回 ${ct}，不是视频文件（${peek}）` });
      } catch (e) {
        post('vg:main:file-error', { taskId, message: `该地址返回 ${ct}，不是视频文件` });
      }
      return;
    }
    const total = Number(res.headers.get('content-length')) || 0;
    if (total > FILE_MAX) {
      post('vg:main:file-error', { taskId, message: `文件约 ${Math.round(total / 1048576)}MB，超过 1.2GB 上限` });
      return;
    }

    const reader = res.body && res.body.getReader ? res.body.getReader() : null;
    if (!reader) {
      post('vg:main:file-error', { taskId, message: '当前浏览器不支持流式读取' });
      return;
    }

    let buf = [];
    let bufLen = 0;
    let flushed = 0;
    let lastReport = 0;

    const flush = () => {
      if (!bufLen) return;
      const out = new Uint8Array(bufLen);
      let off = 0;
      for (const b of buf) {
        out.set(b, off);
        off += b.length;
      }
      post('vg:main:file-chunk', { taskId, offset: flushed, b64: u8ToB64(out), len: out.length });
      flushed += bufLen;
      buf = [];
      bufLen = 0;
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (abortSet.has(taskId)) {
          try {
            await reader.cancel();
          } catch (e) {
            /* ignore */
          }
          post('vg:main:file-error', { taskId, aborted: true, message: '已取消' });
          return;
        }
        if (!value || !value.length) continue;
        buf.push(value);
        bufLen += value.length;
        const pendingBytes = flushed + bufLen;
        if (pendingBytes > FILE_MAX) {
          try {
            await reader.cancel();
          } catch (e) {
            /* ignore */
          }
          post('vg:main:file-error', { taskId, message: '超过 1.2GB 上限，已中止' });
          return;
        }
        if (bufLen >= FILE_SLICE) flush();
        if (pendingBytes - lastReport >= 1024 * 1024) {
          lastReport = pendingBytes;
          post('vg:main:file-progress', { taskId, done: pendingBytes, total });
        }
      }
    } catch (e) {
      post('vg:main:file-error', { taskId, message: `读取中断：${(e && e.message) || e}` });
      return;
    }

    flush();
    post('vg:main:file-progress', { taskId, done: flushed, total: total || flushed });
    post('vg:main:file-done', { taskId, bytes: flushed, total: total || flushed, mime: ct || 'video/mp4' });
  }

  async function runStream(taskId, tracks) {
    const sent = {};
    try {
      // 视频/音频两轨并行，避免音频轨排在视频轨后面干等
      const names = ['video', 'audio'].filter((n) => tracks[n]);
      const results = await Promise.all(names.map((n) => runTrack(taskId, n, tracks[n])));
      for (let i = 0; i < names.length; i++) {
        const res = results[i];
        if (!res) return;
        sent[names[i]] = res.sent;
      }
      post('vg:main:stream-done', {
        taskId,
        tracks: {
          video: tracks.video
            ? { ext: tracks.video.ext || 'ts', hasInit: !!tracks.video.init, count: sent.video || 0 }
            : null,
          audio: tracks.audio
            ? { ext: tracks.audio.ext || 'mp4', hasInit: !!tracks.audio.init, count: sent.audio || 0 }
            : null
        }
      });
    } catch (e) {
      post('vg:main:error', { taskId, message: String(e.message || e) });
    }
  }

  // ---------- 指令处理 ----------
  window.addEventListener('message', function (ev) {
    const d = ev.data;
    if (!d || d.ch !== CH || d.from !== 'iso') return;
    const p = d.payload || {};

    if (d.type === 'vg:fetch-text') {
      fetchText(p.url, p.expect)
        .then((text) => post('vg:main:response', { reqId: p.reqId, ok: true, text }))
        .catch((e) => post('vg:main:response', { reqId: p.reqId, ok: false, error: String(e.message || e) }));
      return;
    }
    if (d.type === 'vg:probe-head') {
      fetchHead(p.url, p.size || 2048)
        .then((r) => post('vg:main:response', { reqId: p.reqId, ok: true, ct: r.ct, b64: r.b64, status: r.status }))
        .catch((e) => post('vg:main:response', { reqId: p.reqId, ok: false, error: String(e.message || e) }));
      return;
    }
    if (d.type === 'vg:fetch-stream') {
      runStream(p.taskId, p.tracks || {});
      return;
    }
    if (d.type === 'vg:fetch-file') {
      fetchFile(p.taskId, p.url);
      return;
    }
    if (d.type === 'vg:abort') {
      abortSet.add(p.taskId);
      return;
    }
    if (d.type === 'vg:rescan') {
      scanAll(true);
      return;
    }
    if (d.type === 'vg:probe-media') {
      const fn = globalThis.__vgMp4Probe && globalThis.__vgMp4Probe.probeMp4;
      if (!fn) {
        post('vg:main:response', { reqId: p.reqId, ok: false, error: '探测器脚本未加载' });
        return;
      }
      fn(p.url, p.kind)
        .then((meta) => post('vg:main:response', { reqId: p.reqId, ok: true, meta }))
        .catch((e) => post('vg:main:response', { reqId: p.reqId, ok: false, error: String(e.message || e) }));
      return;
    }
    if (d.type === 'vg:probe') {
      post('vg:main:response', { reqId: p.reqId, ok: true, text: 'pong' });
    }
  });
})();
