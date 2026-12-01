// 候选媒体存储（storage.session，随浏览器会话存在，SW 被杀不丢）。

import { scoreCandidate, isAllowedKind, isFragmentUrl, isStoreProhibited } from '../core/detect.js';

const PREFIX = 'cand:';
const BLOCK_PREFIX = 'blk:';
const MAX_PER_TAB = 300;

function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return (h >>> 0).toString(36);
}

export function makeId(tabId, kind, url) {
  return `c_${tabId}_${hash(`${kind}|${url}`)}`;
}

async function readTab(tabId) {
  const key = PREFIX + tabId;
  const got = await chrome.storage.session.get(key);
  return got[key] || [];
}

async function writeTab(tabId, list) {
  const key = PREFIX + tabId;
  await chrome.storage.session.set({ [key]: list.slice(0, MAX_PER_TAB) });
}

// 所有写操作串行化：并发请求（同一页面多个媒体同时加载）会各自「读-改-写」同一份
// storage 记录，不串行就会互相覆盖丢候选。
let writeChain = Promise.resolve();

function serial(fn) {
  const run = writeChain.then(fn, fn);
  writeChain = run.then(
    () => {},
    () => {}
  );
  return run;
}

export function add(tabId, frameId, items) {
  return serial(() => addInner(tabId, frameId, items));
}

async function addInner(tabId, frameId, items) {
  if (tabId == null || tabId < 0) return [];
  const list = await readTab(tabId);
  const byUrl = new Map(list.map((c) => [`${c.kind}|${c.url}`, c]));
  const fresh = [];
  let blocked = 0;

  // 按类型限流，防止分片/预览文件刷爆列表
  const CAPS = { mp4: 8, webm: 6, mov: 6, mkv: 6, ts: 6, m3u8: 20, mpd: 20, vtt: 20, srt: 20 };
  const counts = {};
  for (const c of list) counts[c.kind] = (counts[c.kind] || 0) + 1;
  for (const item of items) {
    if (isStoreProhibited(item.url || '')) {
      blocked += 1; // 商店政策屏蔽的站点：不进列表，只计数用于提示
      continue;
    }
    if (!isAllowedKind(item.kind)) continue; // 分片/音频等不进列表
    if (isFragmentUrl(item.url || '')) continue; // init/seg 分片没有独立下载价值
    const k = `${item.kind}|${item.url}`;
    if (!byUrl.has(k) && (CAPS[item.kind] || 20) <= (counts[item.kind] || 0)) continue;
    if (byUrl.has(k)) {
      const old = byUrl.get(k);
      if (item.hint) old.hint = Object.assign({}, old.hint, item.hint);
      if (!old.pageUrl && item.pageUrl) old.pageUrl = item.pageUrl;
      if (!old.title && item.title) old.title = item.title;
      continue;
    }
    const cand = {
      id: makeId(tabId, item.kind, item.url),
      tabId,
      frameId: frameId || 0,
      kind: item.kind,
      url: item.url,
      source: item.source || 'hook',
      pageUrl: item.pageUrl || '',
      title: item.title || '',
      hint: item.hint || {},
      discoveredAt: item.discoveredAt || Date.now()
    };
    byUrl.set(k, cand);
    counts[item.kind] = (counts[item.kind] || 0) + 1;
    fresh.push(cand);
  }
  const merged = list.concat(fresh);
  await writeTab(tabId, merged);
  if (blocked) await bumpBlocked(tabId, blocked);
  return fresh;
}

async function bumpBlocked(tabId, n) {
  const key = BLOCK_PREFIX + tabId;
  const got = await chrome.storage.session.get(key);
  await chrome.storage.session.set({ [key]: (got[key] || 0) + n });
}

export async function blockedCount(tabId) {
  if (tabId == null || tabId < 0) return 0;
  const key = BLOCK_PREFIX + tabId;
  const got = await chrome.storage.session.get(key);
  return got[key] || 0;
}

export async function listForTab(tabId) {
  const list = await readTab(tabId);
  return list.slice().sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
}

export async function find(candidateId) {
  const all = await chrome.storage.session.get(null);
  for (const [key, val] of Object.entries(all)) {
    if (!key.startsWith(PREFIX) || !Array.isArray(val)) continue;
    const hit = val.find((c) => c.id === candidateId);
    if (hit) return hit;
  }
  return null;
}

export function updateHint(candidateId, hint) {
  return serial(() => updateHintInner(candidateId, hint));
}

async function updateHintInner(candidateId, hint) {
  if (!hint) return null;
  const all = await chrome.storage.session.get(null);
  for (const [key, val] of Object.entries(all)) {
    if (!key.startsWith(PREFIX) || !Array.isArray(val)) continue;
    const idx = val.findIndex((c) => c.id === candidateId);
    if (idx < 0) continue;
    const merged = Object.assign({}, val[idx].hint, hint);
    val[idx].hint = merged;
    await chrome.storage.session.set({ [key]: val });
    return val[idx];
  }
  return null;
}

export function fillTabInfo(tabId, info) {
  return serial(() => fillTabInfoInner(tabId, info));
}

async function fillTabInfoInner(tabId, info) {
  if (tabId == null || tabId < 0) return false;
  const list = await readTab(tabId);
  let changed = false;
  for (const c of list) {
    if (!c.title && info.title) {
      c.title = info.title;
      changed = true;
    }
    if (!c.pageUrl && info.url) {
      c.pageUrl = info.url;
      changed = true;
    }
  }
  if (changed) await writeTab(tabId, list);
  return changed;
}

export function clear(tabId) {
  return serial(() => clearInner(tabId));
}

async function clearInner(tabId) {
  await chrome.storage.session.remove([PREFIX + tabId, BLOCK_PREFIX + tabId]);
}
