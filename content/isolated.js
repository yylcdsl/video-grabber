// ISOLATED world 内容脚本：桥接页面主世界与扩展运行时。
// 注意：必须自包含（内容脚本不能 import）。

(function () {
  'use strict';
  const NS = '__vidgrabIso__';
  if (window[NS]) return;
  window[NS] = true;

  const CH = 'vg';
  let seq = 0;
  const pending = new Map();

  function fire(type, payload) {
    try {
      window.postMessage({ ch: CH, from: 'iso', type, payload }, '*');
    } catch (e) {
      /* ignore */
    }
  }

  function callMain(type, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      const reqId = `req_${++seq}`;
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new Error('页面上下文无响应'));
      }, timeoutMs || 30000);
      pending.set(reqId, { resolve, reject, timer });
      window.postMessage({ ch: CH, from: 'iso', type, payload: Object.assign({}, payload, { reqId }) }, '*');
    });
  }

  function relay(type, payload) {
    chrome.runtime.sendMessage({ ch: CH, type, payload }).catch(() => {});
  }

  window.addEventListener('message', function (ev) {
    const d = ev.data;
    if (!d || d.ch !== CH || d.from !== 'main') return;
    const p = d.payload || {};

    switch (d.type) {
      case 'vg:main:candidate':
        relay('vg:sw:candidates', { candidates: [p] });
        break;
      case 'vg:main:response': {
        const entry = pending.get(p.reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pending.delete(p.reqId);
          if (p.ok) entry.resolve(p);
          else entry.reject(new Error(p.error || '取流失败'));
        }
        break;
      }
      case 'vg:main:chunk':
        relay('vg:chunk', p);
        break;
      case 'vg:main:seg-done':
        relay('vg:progress', p);
        break;
      case 'vg:main:track-done':
        relay('vg:track-done', p);
        break;
      case 'vg:main:stream-done':
        relay('vg:stream-done', p);
        break;
      case 'vg:main:error':
        relay('vg:stream-error', p);
        break;
      case 'vg:main:file-chunk':
        relay('vg:file-chunk', p);
        break;
      case 'vg:main:file-progress':
        relay('vg:file-progress', p);
        break;
      case 'vg:main:file-done':
        relay('vg:file-complete', p);
        break;
      case 'vg:main:file-error':
        relay('vg:file-fail', p);
        break;
      default:
        break;
    }
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.ch !== CH) return;
    const p = msg.payload || {};

    switch (msg.type) {
      case 'vg:fetch-text':
        callMain('vg:fetch-text', { url: p.url }, 45000)
          .then((r) => sendResponse({ ok: true, data: { text: r.text } }))
          .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
        return true;
      case 'vg:probe-media':
        callMain('vg:probe-media', { url: p.url, kind: p.kind }, 25000)
          .then((r) => sendResponse({ ok: true, data: { meta: r.meta || null } }))
          .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
        return true;
      case 'vg:probe-head':
        callMain('vg:probe-head', { url: p.url, size: p.size || 2048 }, 15000)
          .then((r) => sendResponse({ ok: true, data: { ct: r.ct || '', b64: r.b64 || '', status: r.status || 0 } }))
          .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
        return true;
      case 'vg:fetch-stream':
        fire('vg:fetch-stream', p);
        sendResponse({ ok: true });
        return false;
      case 'vg:fetch-file':
        fire('vg:fetch-file', p);
        sendResponse({ ok: true });
        return false;
      case 'vg:abort-task':
        fire('vg:abort', { taskId: p.taskId });
        sendResponse({ ok: true });
        return false;
      case 'vg:rescan':
        fire('vg:rescan', {});
        sendResponse({ ok: true });
        return false;
      default:
        return false;
    }
  });

  // 页面加载后主动重扫一次 DOM
  setTimeout(function () {
    fire('vg:rescan', {});
  }, 800);
})();
