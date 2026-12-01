// Service Worker：消息路由、候选汇集、任务编排、下载落盘。

import { parseHls } from '../core/hls.js';
import { parseDash } from '../core/dash.js';
import { planFetch } from '../core/plan.js';
import {
  kindFromUrl,
  isMediaKind,
  isSubtitleKind,
  isAllowedKind,
  kindFromContentType,
  isFragmentUrl,
  parentMediaUrl
} from '../core/detect.js';
import { kindFromMagic } from '../core/magic.js';
import { toSrt } from '../core/subtitles.js';
import { sanitizeFilename, uid, qualityLabel } from '../core/util.js';
import { CH, T, envelope } from '../core/messages.js';
import * as candidates from './candidates.js';
import * as tasks from './tasks.js';
import { ensureOffscreen, waitOffscreenReady } from './offscreen.js';

const resolvedCache = new Map(); // candidateId -> { candidate, parsed, ts }
const progressBuf = new Map();
// 本 SW 会话里见过的任务 id：避免每条进度消息都去 storage 读一次；
// terminalTasks 里的 id 不再接受任何进度，防止已取消/已失败的任务被迟到消息"复活"。
const knownTasks = new Set();
const terminalTasks = new Set();

// ---------- 基础工具 ----------

function sendTab(tabId, frameId, type, payload) {
  return chrome.tabs.sendMessage(tabId, envelope(type, payload), { frameId: frameId || 0 }).catch((e) => {
    throw new Error(`页面通信失败：${e.message || e}`);
  });
}

async function fetchTextFromTab(cand, url, expect) {
  const res = await sendTab(cand.tabId, cand.frameId, T.FETCH_TEXT, { url, expect: expect || '' });
  if (!res || !res.ok) throw new Error((res && res.error) || '页面上下文取流失败');
  return res.data.text;
}

// 站点把音频单独放到 EXT-X-MEDIA（如 X/Twitter）时，补拉音频清单挂到变体上，
// 下载层就能按 video/audio 两条轨抓取再合并。
async function attachAudioTrack(cand, variant) {
  if (!variant || !variant.audioUrl || variant.audioSegments) return variant;
  const text = await fetchTextFromTab(cand, variant.audioUrl, 'hls');
  const media = parseHls(text, variant.audioUrl);
  if (media.segments && media.segments.length) {
    variant.audioSegments = media.segments;
    variant.audioInitSegment = media.initSegment;
    variant.audioDuration = media.duration;
  }
  return variant;
}

async function updateBadge(tabId) {
  try {
    const list = await candidates.listForTab(tabId);
    await chrome.action.setBadgeText({ tabId, text: list.length ? String(Math.min(list.length, 99)) : '' });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#e5484d' });
  } catch (e) {
    /* ignore */
  }
}

// 用标签页标题/地址补齐候选缺失的元信息（候选多来自 webRequest，本身没有标题）
async function fillTabInfo(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab) return false;
    return await candidates.fillTabInfo(tabId, { title: tab.title || '', url: tab.url || '' });
  } catch (e) {
    return false;
  }
}

function queueProgress(taskId, track, done, total) {
  let buf = progressBuf.get(taskId);
  if (!buf) {
    buf = {};
    progressBuf.set(taskId, buf);
    setTimeout(() => flushProgress(taskId), 700);
  }
  buf[track] = { done, total };
}

async function flushProgress(taskId) {
  const buf = progressBuf.get(taskId);
  progressBuf.delete(taskId);
  if (!buf) return;
  const t = await tasks.get(taskId);
  if (!t) return;
  await tasks.update(taskId, { progress: Object.assign({}, t.progress || {}, buf), lastProgressAt: Date.now() });
}

// ---------- 解析 ----------

function summarize(entry) {
  const parsed = entry.parsed;
  return {
    candidateId: entry.candidate.id,
    pageUrl: entry.candidate.pageUrl,
    title: entry.candidate.title || '',
    type: parsed.type,
    isLive: !!parsed.isLive,
    duration: Math.round((parsed.duration || 0) * 10) / 10,
    subtitles: parsed.subtitles || [],
    variants: (parsed.variants || []).map((v) => ({
      id: v.id,
      label: qualityLabel(v.height, v.bandwidth, v.resolution),
      width: v.width || 0,
      height: v.height || 0,
      bandwidth: v.bandwidth || 0,
      duration: Math.round((v.duration || parsed.duration || 0) * 10) / 10,
      segments: (v.videoSegments || v.segments || []).length,
      estimatedBytes: v.estimatedBytes || 0,
      hasAudio: !!(v.audioSegments || v.audioUrl),
      needsSegments: !v.hasSegments
    }))
  };
}

async function resolveCandidate(candidateId, force) {
  const cached = resolvedCache.get(candidateId);
  if (!force && cached && Date.now() - cached.ts < 5 * 60 * 1000) return cached;

  const cand = await candidates.find(candidateId);
  if (!cand) throw new Error('候选已失效，请刷新页面重新嗅探');

  if (!['m3u8', 'mpd'].includes(cand.kind)) {
    return { candidate: cand, parsed: null, direct: true, ts: Date.now() };
  }

  const text = await fetchTextFromTab(cand, cand.url, cand.kind === 'mpd' ? '' : 'hls');
  const parsed = cand.kind === 'mpd' ? parseDash(text, cand.url) : parseHls(text, cand.url);
  if (parsed.drm) throw new Error('检测到 DRM 加密内容，v1 不支持');

  // master 清单本身没有时长，额外读一次最高清子清单把总时长补上（只用于展示）
  if (parsed.type === 'master' && parsed.variants.length && !parsed.duration) {
    const top = parsed.variants[0];
    if (top.url) {
      try {
        const mediaText = await fetchTextFromTab(cand, top.url, 'hls');
        const media = parseHls(mediaText, top.url);
        if (media.duration > 0) {
          parsed.duration = media.duration;
          for (const v of parsed.variants) {
            if (!v.duration) v.duration = media.duration;
          }
        }
      } catch (e) {
        /* 读不到子清单不影响解析结果 */
      }
    }
  }

  const entry = { candidate: cand, parsed, direct: false, ts: Date.now() };
  resolvedCache.set(candidateId, entry);
  return entry;
}

// ---------- 预览计划 ----------
// 直链直接给 URL；清单取前两段拼 fMP4；TS/加密/DRM 明确提示不支持。

const PREVIEW_DIRECT_KINDS = new Set(['mp4', 'webm', 'mov', 'mkv', 'ts']);

async function buildPreview(payload) {
  const cand = await candidates.find(payload.candidateId);
  if (!cand) throw new Error('候选已失效，请刷新页面重新嗅探');
  if (isSubtitleKind(cand.kind)) return { mode: 'unsupported', reason: '字幕文件没有画面可预览' };
  if (PREVIEW_DIRECT_KINDS.has(cand.kind)) {
    return { mode: 'direct', url: cand.url, kind: cand.kind };
  }

  const entry = await resolveCandidate(payload.candidateId, false);
  const parsed = entry.parsed;
  if (!parsed) return { mode: 'unsupported', reason: '该候选无法解析为视频' };
  if (parsed.isLive) return { mode: 'unsupported', reason: '直播流不支持预览' };
  if (parsed.drm) return { mode: 'unsupported', reason: 'DRM 加密内容不支持预览' };

  let variant = (parsed.variants || []).find((v) => v.id === payload.variantId) || parsed.variants[0];
  if (!variant) return { mode: 'unsupported', reason: '清单里没有可用清晰度' };

  if (!variant.hasSegments && variant.url) {
    const text = await fetchTextFromTab(cand, variant.url, 'hls');
    const media = parseHls(text, variant.url);
    variant = Object.assign({}, variant, {
      segments: media.segments,
      initSegment: media.initSegment,
      hasSegments: true,
      drm: media.drm
    });
    if (media.drm) return { mode: 'unsupported', reason: '加密分片不支持预览' };
  }

  const segs = variant.videoSegments || variant.segments || [];
  if (!segs.length) {
    if (variant.url) return { mode: 'direct', url: variant.url, kind: 'mp4' };
    return { mode: 'unsupported', reason: '该清晰度暂不支持预览' };
  }
  if (segs[0].key && segs[0].key.method) {
    return { mode: 'unsupported', reason: 'AES-128 加密分片不支持预览' };
  }
  if (/\.(ts|m2t)(\?|#|$)/i.test(segs[0].url || '')) {
    return { mode: 'unsupported', reason: 'TS 分片浏览器无法直接播放，请下载后观看' };
  }

  const parts = [];
  if (variant.initSegment && variant.initSegment.url) parts.push(variant.initSegment.url);
  parts.push(segs[0].url);
  if (segs[1] && segs[1].url) parts.push(segs[1].url);
  return { mode: 'segments', parts, mime: 'video/mp4' };
}

// ---------- 启动下载 ----------

const EXT_BY_KIND = { mp4: 'mp4', webm: 'webm', mov: 'mov', mkv: 'mkv', ts: 'ts' };

// 下载文件名：优先页面标题；标题缺失或是一串 URL 时，退回 URL 的末段路径名
function pickBaseName(cand) {
  const t = String(cand.title || '').trim();
  if (t && !/^https?:\/\//i.test(t)) return sanitizeFilename(t);
  try {
    const u = new URL(cand.url);
    const dirs = u.pathname.split('/').filter(Boolean);
    const base = decodeURIComponent(dirs[dirs.length - 1] || '');
    const name = base.replace(/\.[a-z0-9]{2,5}$/i, '');
    if (name && !/^(init|seg|index)$/i.test(name)) return sanitizeFilename(name);
    const parent = decodeURIComponent(dirs[dirs.length - 2] || '');
    if (parent) return sanitizeFilename(parent.replace(/\.[a-z0-9]{2,5}$/i, ''));
  } catch (e) {
    /* ignore */
  }
  return 'video';
}

async function startDirect(cand) {
  const probe = await probeContent(cand.url);
  const cls = probe.status ? classifyContentType(probe.ct) : 'unknown';

  // 直链在扩展侧取不到：缺 Referer 被防盗链拦（403）、被 CORS 拦（status 0）、
  // 或需要登录态。这类不要直接报错，改用页面身份把整个文件流式拉回来。
  if (!probe.status || probe.status === 401 || probe.status === 403) {
    logSniff({ url: cand.url, stage: 'direct-blocked', status: probe.status, msg: probe.error || '' });
    return startProxyDownload(cand, probe.status ? `HTTP ${probe.status}` : '跨域/网络不可达');
  }
  if (probe.status >= 400) {
    throw new Error(`源站返回 HTTP ${probe.status}，无法下载（可能链接已过期）`);
  }
  if (cls === 'manifest') {
    throw new Error('该地址是流清单（m3u8/mpd），请点「解析」后下载');
  }
  if (cls === 'text') {
    throw new Error(`该地址返回的是 ${probe.ct || '文本内容'}，不是视频文件（可能是接口、清单或错误页）`);
  }

  const ext = EXT_BY_KIND[cand.kind] || 'mp4';
  const filename = `${pickBaseName(cand)}.${ext}`;
  const task = {
    id: uid('task'),
    tabId: cand.tabId,
    frameId: cand.frameId || 0,
    candidateId: cand.id,
    pageUrl: cand.pageUrl,
    title: cand.title || '',
    quality: '原始',
    filename,
    status: 'downloading',
    progress: {},
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  await tasks.create(task);
  knownTasks.add(task.id);
  rememberFilename(cand.url, filename);
  const downloadId = await chrome.downloads.download({
    url: cand.url,
    filename,
    saveAs: false,
    conflictAction: 'uniquify'
  });
  await tasks.update(task.id, { downloadId });
  return { taskId: task.id };
}

// 页面身份整文件下载：页面 fetch（带 Cookie/Referer）→ 2MB 分块 → offscreen 攒 Blob → 落盘。
// 与站点无关，只要能 fetch 到就能下，彻底绕开防盗链与 CORS。
async function startProxyDownload(cand, why) {
  const ext = EXT_BY_KIND[cand.kind] || 'mp4';
  const filename = `${pickBaseName(cand)}.${ext}`;
  const task = {
    id: uid('task'),
    tabId: cand.tabId,
    frameId: cand.frameId || 0,
    candidateId: cand.id,
    pageUrl: cand.pageUrl,
    title: cand.title || '',
    quality: '原始（页面取流）',
    filename,
    status: 'fetching',
    progress: {},
    createdAt: Date.now(),
    updatedAt: Date.now(),
    via: 'page',
    reason: why || ''
  };
  await tasks.create(task);
  knownTasks.add(task.id);
  await ensureOffscreen();
  // 交给 offscreen 起停滞计时：SW 随时可能被回收，靠这里的定时器不可靠
  chrome.runtime.sendMessage(envelope(T.WATCH_TASK, { taskId: task.id })).catch(() => {});
  await chrome.runtime.sendMessage(envelope(T.FILE_BEGIN, { taskId: task.id }));

  try {
    await sendTab(cand.tabId, cand.frameId, T.FETCH_FILE, { taskId: task.id, url: cand.url });
  } catch (e) {
    await tasks.update(task.id, {
      status: 'failed',
      error: { stage: 'fetch', message: `页面取流启动失败：${(e && e.message) || e}` }
    });
    throw e;
  }
  return { taskId: task.id, via: 'page' };
}

async function startManifestFlow(payload) {
  const entry = await resolveCandidate(payload.candidateId, true);
  if (entry.direct) throw new Error('该候选是单个媒体文件，直接下载即可');
  if (entry.parsed.isLive) throw new Error('直播流（无结束标记）暂不支持下载');

  const cand = entry.candidate;
  let variant = (entry.parsed.variants || []).find((v) => v.id === payload.variantId);
  if (!variant) throw new Error('清晰度已失效，请重新解析');

  if (!variant.hasSegments) {
    const text = await fetchTextFromTab(cand, variant.url, 'hls');
    const media = parseHls(text, variant.url);
    if (media.drm) throw new Error('检测到 DRM 加密内容，v1 不支持');
    if (media.isLive) throw new Error('直播流（无结束标记）暂不支持下载');
    variant = Object.assign({}, variant, {
      segments: media.segments,
      initSegment: media.initSegment,
      duration: media.duration,
      hasSegments: true
    });
  }

  // 音频独立成轨的站点（X/Twitter 等）：补拉音频清单，planFetch 会多出一条 audio 轨
  if (variant.audioUrl) {
    try {
      await attachAudioTrack(cand, variant);
    } catch (e) {
      variant.audioError = String((e && e.message) || e);
    }
  }

  const plan = planFetch({ isLive: false, drm: false }, variant);
  if (!plan.mergeAllowed) {
    throw new Error(`无法合并：${plan.reason}。v1 暂不支持超限分片打包下载。`);
  }

  const quality = qualityLabel(variant.height, variant.bandwidth, variant.resolution);
  const filename = `${pickBaseName(cand)}_${sanitizeFilename(quality)}.mp4`;
  const task = {
    id: uid('task'),
    tabId: cand.tabId,
    frameId: cand.frameId || 0,
    candidateId: cand.id,
    pageUrl: cand.pageUrl,
    title: cand.title || '',
    quality,
    filename,
    status: 'fetching',
    progress: {},
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  await tasks.create(task);
  knownTasks.add(task.id);
  await waitOffscreenReady();
  chrome.runtime.sendMessage(envelope(T.WATCH_TASK, { taskId: task.id })).catch(() => {});

  // 通道 A：offscreen 用扩展权限直连抓分片（不经页面、不走 base64 中转）。
  // 先抓 init + 第一片做探测，失败立刻返回，下面退回通道 B。
  let direct = null;
  try {
    direct = await chrome.runtime.sendMessage(
      envelope(T.FETCH_TRACKS_DIRECT, { taskId: task.id, tracks: plan.tracks, filename })
    );
  } catch (e) {
    direct = null;
  }

  if (direct && direct.ok) {
    return { taskId: task.id, via: 'direct', cancelled: !!direct.cancelled };
  }

  // 通道 B：页面身份取流（带 Cookie/Referer，绕开直连拿不到的场景）
  try {
    await sendTab(cand.tabId, cand.frameId, T.FETCH_STREAM, { taskId: task.id, tracks: plan.tracks });
  } catch (e) {
    await tasks.update(task.id, {
      status: 'failed',
      error: { stage: 'fetch', message: String(e.message || e) }
    });
    throw e;
  }
  return { taskId: task.id, via: 'page' };
}

// 抓取阶段不在这里设固定超时了：短视频 10 分钟够，长视频会被误判成失败，
// 而正常抓取期间 SW 又可能被回收、定时器直接丢失。
// 改成由 offscreen 按"多久没有新分片落袋"判定停滞（见 offscreen 的停滞自检）。

// ---------- 直链内容类型校验 ----------
// 有些候选的 URL 看着像 mp4，实际返回清单/JSON/错误页，落盘就变成 .txt。
// 下载前先探一次响应类型，只放行真正的媒体。

function classifyContentType(ct) {
  const s = String(ct || '').toLowerCase();
  if (!s) return 'unknown';
  if (s.includes('mpegurl') || s.includes('dash+xml')) return 'manifest';
  if (s.startsWith('video/') || s.startsWith('audio/')) return 'media';
  if (s.includes('octet-stream') || s.includes('application/mp4') || s.includes('x-matroska')) return 'media';
  if (s.startsWith('text/') || s.includes('json') || s.includes('xml') || s.includes('html')) return 'text';
  return 'unknown';
}

async function probeContent(url) {
  let res = null;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-0' },
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow'
    });
  } catch (e) {
    return { status: 0, ct: '', error: String((e && e.message) || e) };
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const status = res.status;
  try {
    if (res.body && res.body.cancel) res.body.cancel();
  } catch (e) {
    /* ignore */
  }
  return { status, ct, error: '' };
}

async function ensureIsMedia(cand) {
  const probe = await probeContent(cand.url);
  if (!probe.status) return; // 探测失败不阻断，交给下载器尝试
  if (probe.status === 401 || probe.status === 403) {
    throw new Error(`源站拒绝直链访问（HTTP ${probe.status}），该资源需要登录或防盗链，无法直链下载`);
  }
  if (probe.status >= 400) {
    throw new Error(`源站返回 HTTP ${probe.status}，无法下载（可能链接已过期）`);
  }
  const kind = classifyContentType(probe.ct);
  if (kind === 'manifest') {
    throw new Error('该地址是流清单（m3u8/mpd），请点「解析」后下载');
  }
  if (kind === 'text') {
    throw new Error(`该地址返回的是 ${probe.ct || '文本内容'}，不是视频文件（可能是接口、清单或错误页）`);
  }
}
// 保留给后续站点适配器复用；当前直链流程已内联同样的判断

// ---------- 下载文件名强控 ----------
// 浏览器会按响应 Content-Type 猜测扩展名（text/plain → .txt），这里对扩展自己发起的
// 下载统一覆盖成我们算好的文件名，确保产物扩展名正确。

const pendingFilenames = new Map(); // url -> { filename, ts }

function rememberFilename(url, filename) {
  if (!url || !filename) return;
  pendingFilenames.set(url, { filename, ts: Date.now() });
  if (pendingFilenames.size > 60) {
    const now = Date.now();
    for (const [k, v] of pendingFilenames) {
      if (now - v.ts > 180000) pendingFilenames.delete(k);
    }
  }
}

if (chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    if (item.byExtensionId && item.byExtensionId !== chrome.runtime.id) return false;
    const rec = pendingFilenames.get(item.url) || pendingFilenames.get(item.finalUrl || '');
    if (!rec) return false;
    if (Date.now() - rec.ts > 180000) {
      pendingFilenames.delete(item.url);
      return false;
    }
    pendingFilenames.delete(item.url);
    suggest({ filename: rec.filename, conflictAction: 'uniquify' });
    return true;
  });
}

// ---------- 消息处理 ----------

// 取消一个任务：三条通道都要断（页面 abortSet、offscreen 在途 fetch、浏览器下载），
// 只改状态的话抓取会继续跑，用户看到的"已取消"就是假的。
async function cancelTaskById(taskId) {
  const t = await tasks.get(taskId);
  if (!t) return null;
  if (['done', 'failed', 'cancelled'].includes(t.status)) return { status: t.status };
  progressBuf.delete(taskId);
  terminalTasks.add(taskId);
  await tasks.update(taskId, { status: 'cancelled', cancelledAt: Date.now(), error: null });
  if (t.tabId != null) sendTab(t.tabId, t.frameId, T.ABORT_TASK, { taskId }).catch(() => {});
  if (t.downloadId != null) chrome.downloads.cancel(t.downloadId).catch(() => {});
  chrome.runtime.sendMessage(envelope(T.CANCEL_TASK, { taskId })).catch(() => {});
  return { status: 'cancelled' };
}

async function handleMessage(msg, sender) {
  const p = msg.payload || {};

  switch (msg.type) {
    case T.CANDIDATES_ADD: {
      const tabId = sender.tab && sender.tab.id;
      if (tabId == null) return null;
      const frameId = sender.frameId || 0;
      const items = p.candidates || [];
      // 可疑 URL（无扩展名）：页面侧只负责报，类型由后台读文件头确定
      for (const item of items) {
        if (!item.url) continue;
        if (item.suspect || item.kind === 'unknown') {
          enqueueSniff(tabId, frameId, item.url, item.hint || {}, item.source || 'page');
        }
      }
      const solid = items.filter(
        (item) => !item.suspect && item.kind !== 'unknown' && !isFragmentUrl(item.url || '')
      );
      const fresh = await candidates.add(tabId, frameId, solid);
      if (fresh.length) await updateBadge(tabId);
      // 标题兜底：webRequest 嗅探到的候选只有 URL，用标签页标题补齐
      if (fresh.some((c) => !c.title)) await fillTabInfo(tabId);
      return { added: fresh.length };
    }

    case T.PROGRESS: {
      if (!p.taskId || !p.track) return null;
      if (terminalTasks.has(p.taskId)) return null;
      if (!knownTasks.has(p.taskId)) {
        const t = await tasks.get(p.taskId);
        knownTasks.add(p.taskId);
        if (!t) {
          terminalTasks.add(p.taskId);
          return null;
        }
        if (['done', 'failed', 'cancelled'].includes(t.status)) {
          terminalTasks.add(p.taskId);
          return null;
        }
      }
      queueProgress(p.taskId, p.track, p.done, p.total);
      if (p.bytes) queueProgress(p.taskId, 'bytes', p.bytes, 0);
      return null;
    }

    case T.TRACK_DONE:
      return null;

    case T.STREAM_DONE: {
      const t = await tasks.get(p.taskId);
      if (!t) return null;
      await tasks.update(p.taskId, { status: 'merging' });
      await waitOffscreenReady();
      await chrome.runtime.sendMessage(
        envelope(T.MERGE_REQ, {
          taskId: p.taskId,
          tracks: p.tracks,
          outputName: t.filename
        })
      );
      return null;
    }

    case T.STREAM_ERROR: {
      const t = await tasks.get(p.taskId);
      if (!t) return null;
      terminalTasks.add(p.taskId);
      if (p.aborted) {
        await tasks.update(p.taskId, { status: 'cancelled' });
      } else {
        await tasks.update(p.taskId, {
          status: 'failed',
          error: { stage: 'fetch', message: p.message || '抓取失败' }
        });
      }
      return null;
    }

    case T.MERGE_PROGRESS: {
      if (p.taskId && typeof p.percent === 'number') {
        queueProgress(p.taskId, 'mergePercent', p.percent, 100);
      }
      return null;
    }

    case T.MERGE_DONE: {
      const t = await tasks.get(p.taskId);
      if (!t) return null;
      try {
        const outName = p.filename || t.filename || 'video.mp4';
        rememberFilename(p.blobUrl, outName);
        const downloadId = await chrome.downloads.download({
          url: p.blobUrl,
          filename: outName,
          saveAs: false,
          conflictAction: 'uniquify'
        });
        await tasks.update(p.taskId, {
          status: 'downloading',
          downloadId,
          filename: p.filename || t.filename,
          size: p.size || 0,
          mergeEngine: p.mergedBy || 'ffmpeg'
        });
      } catch (e) {
        await tasks.update(p.taskId, {
          status: 'failed',
          error: { stage: 'download', message: String((e && e.message) || e) }
        });
      }
      return null;
    }

    case T.MERGE_FAIL: {
      terminalTasks.add(p.taskId);
      await tasks.update(p.taskId, {
        status: 'failed',
        error: { stage: p.stage || 'merge', message: p.message || '合并失败' }
      });
      return null;
    }

    case T.FILE_PROGRESS: {
      if (p.taskId) queueProgress(p.taskId, 'file', Number(p.done) || 0, Number(p.total) || 0);
      return null;
    }

    case T.FILE_COMPLETE: {
      // 页面说数据发完了；等一拍让最后几个分块进 offscreen，再让它拼装
      const t = await tasks.get(p.taskId);
      if (!t) return null;
      await new Promise((r) => setTimeout(r, 120));
      await chrome.runtime.sendMessage(
        envelope(T.FILE_FINISH, {
          taskId: p.taskId,
          filename: t.filename,
          mime: p.mime || 'video/mp4',
          total: Number(p.total) || Number(p.bytes) || 0
        })
      );
      return null;
    }

    case T.FILE_DONE: {
      const t = await tasks.get(p.taskId);
      if (!t) return null;
      try {
        const outName = p.filename || t.filename;
        rememberFilename(p.blobUrl, outName);
        const downloadId = await chrome.downloads.download({
          url: p.blobUrl,
          filename: outName,
          saveAs: false,
          conflictAction: 'uniquify'
        });
        await tasks.update(p.taskId, {
          status: 'downloading',
          downloadId,
          filename: outName,
          size: p.size || 0
        });
      } catch (e) {
        await tasks.update(p.taskId, {
          status: 'failed',
          error: { stage: 'download', message: String((e && e.message) || e) }
        });
      }
      return null;
    }

    case T.FILE_FAIL: {
      const t = await tasks.get(p.taskId);
      if (!t) return null;
      terminalTasks.add(p.taskId);
      if (p.aborted) {
        await tasks.update(p.taskId, { status: 'cancelled' });
      } else {
        await tasks.update(p.taskId, {
          status: 'failed',
          error: { stage: 'fetch', message: p.message || '页面取流失败' }
        });
      }
      return null;
    }

    case T.UI_CANDIDATES: {
      const tabId = p.tabId;
      if (tabId == null) return { candidates: [], contentReady: false };
      // 打开面板时让页面补扫一次（performance 资源、内嵌地址、DOM），不等结果。
      // 若该 tab 里没有内容脚本（典型：重载扩展后旧页面没刷新），先补注入再重扫。
      const ready = await ensureContentInjected(tabId).catch(() => false);
      if (ready) chrome.tabs.sendMessage(tabId, envelope(T.RESCAN, {})).catch(() => {});
      return {
        candidates: await candidates.listForTab(tabId),
        contentReady: ready,
        blocked: await candidates.blockedCount(tabId)
      };
    }

    case T.UI_PROBE_MEDIA: {
      const cand = await candidates.find(p.candidateId);
      if (!cand) throw new Error('候选已失效，请刷新页面');
      if (cand.kind !== 'mp4') return { meta: null };
      const hint = cand.hint || {};
      // 页面 <video> 给的时长/分辨率不算"探测过"——大小与音轨只能靠 moov
      if (hint.filesize && (hint.duration || hint.height)) {
        return {
          meta: {
            duration: hint.duration || 0,
            width: hint.width || 0,
            height: hint.height || 0,
            filesize: hint.filesize || 0,
            noAudio: !!hint.noAudio
          },
          cached: true
        };
      }
      const res = await sendTab(cand.tabId, cand.frameId, T.PROBE_MEDIA, { url: cand.url, kind: cand.kind });
      if (!res || !res.ok) throw new Error((res && res.error) || '探测失败');
      const meta = (res.data && res.data.meta) || null;
      if (meta) await candidates.updateHint(cand.id, meta);
      return { meta };
    }

    case T.UI_RESOLVE: {
      const cand = await candidates.find(p.candidateId);
      if (!cand) throw new Error('候选已失效，请刷新页面');
      if (isSubtitleKind(cand.kind)) {
        return { directSubtitle: true, candidateId: cand.id, label: '字幕', pageUrl: cand.pageUrl };
      }
      if (isMediaKind(cand.kind) && !['m3u8', 'mpd'].includes(cand.kind)) {
        return { direct: true, candidateId: cand.id, kind: cand.kind, url: cand.url, title: cand.title || '' };
      }
      const entry = await resolveCandidate(p.candidateId, false);
      return summarize(entry);
    }

    case T.UI_PREVIEW:
      return buildPreview(p);

    case T.UI_START: {
      const cand = await candidates.find(p.candidateId);
      if (!cand) throw new Error('候选已失效，请刷新页面');
      if (isSubtitleKind(cand.kind)) throw new Error('该候选是字幕，请用字幕下载');
      if (!['m3u8', 'mpd'].includes(cand.kind)) {
        if (!isMediaKind(cand.kind)) throw new Error('不支持的媒体类型');
        return startDirect(cand);
      }
      return startManifestFlow(p);
    }

    case T.UI_DOWNLOAD_SUBTITLE: {
      const cand = await candidates.find(p.candidateId);
      if (!cand) throw new Error('候选已失效，请刷新页面');
      const text = await fetchTextFromTab(cand, p.url, 'vtt');
      const srt = toSrt(text, p.format || 'vtt');
      const filename = `${pickBaseName(cand)}_${sanitizeFilename(p.label || '字幕')}.srt`;
      await ensureOffscreen();
      const r = await chrome.runtime.sendMessage(envelope(T.DOWNLOAD_TEXT, { filename, content: srt }));
      const d = (r && (r.data || r)) || {};
      if (!r || !r.ok || !d.blobUrl) throw new Error(`字幕文件生成失败：${(r && r.error) || '无返回'}`);
      const srtName = d.filename || filename;
      rememberFilename(d.blobUrl, srtName);
      const downloadId = await chrome.downloads.download({
        url: d.blobUrl,
        filename: srtName,
        saveAs: false,
        conflictAction: 'uniquify'
      });
      return { filename: srtName, downloadId };
    }

    case T.UI_TASKS:
      return { tasks: await tasks.list() };

    case T.UI_CANCEL:
      return cancelTaskById(p.taskId);

    case T.UI_REMOVE_TASK: {
      await tasks.remove(p.taskId);
      knownTasks.delete(p.taskId);
      terminalTasks.delete(p.taskId);
      progressBuf.delete(p.taskId);
      return null;
    }

    case T.UI_CLEAR_TASKS:
      await tasks.removeFinished();
      return null;

    case T.UI_CLEAR_ALL: {
      // 先真正取消还在跑的任务，再抹记录：只删记录会留下"界面上看不见、后台还在抓"的下载
      const list = await tasks.list();
      let cancelled = 0;
      for (const t of list) {
        if (['done', 'failed', 'cancelled'].includes(t.status)) continue;
        const r = await cancelTaskById(t.id);
        if (r && r.status === 'cancelled') cancelled += 1;
      }
      await tasks.clearAll();
      knownTasks.clear();
      terminalTasks.clear();
      progressBuf.clear();
      return { cleared: list.length, cancelled };
    }

    case T.UI_OPEN_PANEL:
      await chrome.tabs.create({ url: chrome.runtime.getURL('ui/panel/index.html') });
      return null;

    default:
      return null;
  }
}

const HANDLED = new Set([
  T.CANDIDATES_ADD,
  T.PROGRESS,
  T.TRACK_DONE,
  T.STREAM_DONE,
  T.STREAM_ERROR,
  T.MERGE_PROGRESS,
  T.MERGE_DONE,
  T.MERGE_FAIL,
  T.FILE_PROGRESS,
  T.FILE_COMPLETE,
  T.FILE_DONE,
  T.FILE_FAIL,
  T.UI_CANDIDATES,
  T.UI_PROBE_MEDIA,
  T.UI_RESOLVE,
  T.UI_PREVIEW,
  T.UI_START,
  T.UI_DOWNLOAD_SUBTITLE,
  T.UI_TASKS,
  T.UI_CANCEL,
  T.UI_REMOVE_TASK,
  T.UI_CLEAR_TASKS,
  T.UI_CLEAR_ALL,
  T.UI_OPEN_PANEL
]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.ch !== CH || !HANDLED.has(msg.type)) return;
  handleMessage(msg, sender)
    .then((data) => {
      try {
        sendResponse({ ok: true, data });
      } catch (e) {
        /* channel closed */
      }
    })
    .catch((err) => {
      try {
        sendResponse({ ok: false, error: String((err && err.message) || err) });
      } catch (e) {
        /* channel closed */
      }
    });
  return true;
});

// ---------- 网络补充嗅探 ----------

function acceptCandidate(tabId, frameId, item) {
  return candidates
    .add(tabId, frameId, [item])
    .then((fresh) => {
      if (fresh.length) {
        updateBadge(tabId);
        if (fresh.some((c) => !c.title)) fillTabInfo(tabId);
      }
      return fresh;
    })
    .catch(() => []);
}

function headerOf(details, name) {
  const headers = details.responseHeaders || [];
  for (const h of headers) {
    if (String(h.name || '').toLowerCase() === name) return String(h.value || '');
  }
  return '';
}

// URL 没有扩展名、或响应只给 octet-stream 时，用文件头定性。
// 串行限流：每个 URL 冷却 10 分钟，全局并发 2，队列上限 60。
const sniffQueue = [];
const sniffSeen = new Map();
let sniffRunning = 0;
const SNIFF_MAX_CONCURRENT = 2;
const SNIFF_COOLDOWN = 10 * 60 * 1000;

function enqueueSniff(tabId, frameId, url, hint, source) {
  if (!url || /^(blob|data):/i.test(url)) return;
  // 冷却按 tab+URL 计：同一个 URL 在另一个标签页打开时仍应识别
  const key = `${tabId}|${url}`;
  const last = sniffSeen.get(key);
  // 冷却只在探测「结束后」写入，避免任务入队了却没执行、冷却却已生效
  if (last && Date.now() - last < SNIFF_COOLDOWN) {
    return;
  }
  if (sniffQueue.length >= 60) {
    logSniff({ url, stage: 'queue-full' });
    return;
  }
  if (sniffInflight.has(key) || sniffQueue.some((q) => q.key === key)) return;
  logSniff({ url, stage: 'enqueued', source: source || '' });
  sniffQueue.push({ key, tabId, frameId, url, hint: hint || {}, source: source || '' });
  pumpSniff();
}

const sniffInflight = new Set();

function pumpSniff() {
  while (sniffRunning < SNIFF_MAX_CONCURRENT && sniffQueue.length) {
    const job = sniffQueue.shift();
    sniffRunning += 1;
    sniffInflight.add(job.key);
    // 硬超时：任何一步挂住都不能永久占用并发槽
    const guard = new Promise((resolve) => setTimeout(() => resolve('timeout'), 18000));
    Promise.race([sniffOne(job).catch(() => 'error'), guard])
      .then((outcome) => {
        // 超时不写冷却，留给下一次重扫重试
        if (outcome === 'timeout') {
          logSniff({ url: job.url, stage: 'timeout' });
          return;
        }
        sniffSeen.set(job.key, Date.now());
        if (sniffSeen.size > 4000) sniffSeen.clear();
      })
      .finally(() => {
        sniffInflight.delete(job.key);
        sniffRunning -= 1;
        pumpSniff();
      });
  }
}

// 只读前 2KB 就断开，避免服务端忽略 Range 时把整个文件拉下来
async function readHead(url, size = 2048) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  let res;
  try {
    res = await fetch(url, {
      headers: { Range: `bytes=0-${size - 1}` },
      credentials: 'include',
      cache: 'no-store',
      signal: ctrl.signal
    });
  } finally {
    clearTimeout(timer);
  }
  const ct = res.headers.get('content-type') || '';
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) {
    try {
      res.body && res.body.cancel && res.body.cancel();
    } catch (e) {
      /* ignore */
    }
    return { ok: res.ok || res.status === 206, ct, bytes: new Uint8Array(0) };
  }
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
  return { ok: res.ok || res.status === 206, ct, bytes: out };
}

// 探测过程留痕（仅内存，最近 60 条），排障时从 SW 里读
const sniffLog = [];
globalThis.__vgSniffLog = sniffLog;
function logSniff(entry) {
  // 记录时带耗时，方便判断是超时还是被拦
  const t = Date.now();
  const withDur = Object.assign({}, entry, {
    t,
    dur: entry.t0 ? t - entry.t0 : undefined
  });
  delete withDur.t0;
  sniffLog.push(withDur);
  if (sniffLog.length > 80) sniffLog.shift();
}

// 页面身份探测：带页面 Referer 与 Cookie，绝大多数防盗链/CDN 都能过
async function headByPage(tabId, frameId, url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await sendTab(tabId, frameId, T.PROBE_HEAD, { url, size: 2048 });
      if (res && res.ok && res.data && res.data.b64) {
        const bin = atob(res.data.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return { bytes, ct: res.data.ct || '' };
      }
    } catch (e) {
      // content script 可能还没就绪，稍等重试一次
      if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

async function sniffOne({ tabId, frameId, url, hint, source }) {
  const t0 = Date.now();
  // 优先用页面身份：带 Referer/Cookie，且不受扩展 SW 的 CORS 限制
  let head = await headByPage(tabId, frameId, url);
  if (head) logSniff({ url, t0, stage: 'page-fetch', ct: head.ct, len: head.bytes.length });

  if (!head || !head.bytes.length) {
    try {
      head = await readHead(url);
      if (head && head.ok && head.bytes.length) logSniff({ url, t0, stage: 'sw-fetch', ct: head.ct });
      else head = null;
    } catch (e) {
      logSniff({ url, t0, stage: 'sw-fetch-error', msg: String(e && e.message) });
      head = null;
    }
  }

  if (!head || !head.bytes || !head.bytes.length) {
    logSniff({ url, t0, stage: 'give-up' });
    return;
  }

  const kind = kindFromMagic(head.bytes, head.ct || '');
  // 分片本身没有独立下载价值，不进列表
  if (!isAllowedKind(kind)) {
    logSniff({ url, t0, stage: 'not-allowed', kind });
    return;
  }
  logSniff({ url, t0, stage: 'ok', kind, source: source || 'magic' });
  await acceptCandidate(tabId, frameId, {
    url,
    kind,
    source: source || 'magic',
    pageUrl: '',
    title: '',
    hint: Object.assign({}, hint, { mime: head.ct || '', sniffed: true })
  });
}

// 1) 有扩展名的走这里（零成本）
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId == null || details.tabId < 0) return;
    const kind = kindFromUrl(details.url);
    if (!isAllowedKind(kind)) return;
    // 分片/init 段不是可下载的视频：转为补探它所属的完整资源
    if (isFragmentUrl(details.url)) {
      const parent = parentMediaUrl(details.url);
      if (parent) enqueueSniff(details.tabId, details.frameId || 0, parent, {}, 'parent');
      return;
    }
    acceptCandidate(details.tabId, details.frameId || 0, [
      { url: details.url, kind, source: 'webrequest', pageUrl: '', title: '', hint: {} }
    ]);
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] }
);

// 2) 无扩展名的看响应头 content-type；仍然看不出就读文件头
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId == null || details.tabId < 0) return;
    const byUrl = kindFromUrl(details.url);
    if (isAllowedKind(byUrl)) {
      // 扩展名看着像视频，但可能是 init/m4s 分片：同样转成父资源补探
      if (isFragmentUrl(details.url)) {
        const parent = parentMediaUrl(details.url);
        if (parent) enqueueSniff(details.tabId, details.frameId || 0, parent, {}, 'parent');
      }
      return; // 上一步已收，无需重复
    }

    const ct = headerOf(details, 'content-type');
    const ctKind = kindFromContentType(ct);
    if (isAllowedKind(ctKind)) {
      const len = Number(headerOf(details, 'content-length')) || 0;
      acceptCandidate(details.tabId, details.frameId || 0, [
        { url: details.url, kind: ctKind, source: 'mime', pageUrl: '', title: '', hint: { mime: ct, contentLength: len } }
      ]);
      return;
    }

    // content-type 不带信息（缺省 / octet-stream / binary）
    const len = Number(headerOf(details, 'content-length')) || 0;
    const weakCt = !ct || /octet-stream|binary|^application\/x-/i.test(ct);
    if (!weakCt) return;
    // 只探真正像媒体的：请求类型是 media，或体积够大（避免把接口/图片/脚本全探一遍）
    if (details.type !== 'media' && len < 200 * 1024) return;
    enqueueSniff(details.tabId, details.frameId || 0, details.url, { mime: ct, contentLength: len });
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] },
  ['responseHeaders']
);

// ---------- 页面切换清理 ----------

// 页面刷新 / 换页时清掉该 tab 的探测冷却，否则同一地址会因为冷却不再被识别
function clearSniffSeen(tabId) {
  const prefix = `${tabId}|`;
  for (const k of Array.from(sniffSeen.keys())) {
    if (k.startsWith(prefix)) sniffSeen.delete(k);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' || changeInfo.url) {
    candidates.clear(tabId).catch(() => {});
    clearSniffSeen(tabId);
    contentReady.delete(tabId);
    updateBadge(tabId).catch(() => {});
    return;
  }
  // 页面标题晚于候选出现（或 SPA 切标题）时补写
  if (changeInfo.title) fillTabInfo(tabId).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  candidates.clear(tabId).catch(() => {});
});

// ---------- 下载状态回写 ----------

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state) return;
  const list = await tasks.list();
  const t = list.find((x) => x.downloadId === delta.id);
  if (!t) return;
  if (delta.state.current === 'complete') {
    terminalTasks.add(t.id);
    await tasks.update(t.id, {
      status: 'done',
      outputPath: (delta.filename && delta.filename.current) || t.filename
    });
  } else if (delta.state.current === 'interrupted') {
    terminalTasks.add(t.id);
    await tasks.update(t.id, {
      status: 'failed',
      error: { stage: 'download', message: '下载被中断' }
    });
  }
});

// ---------- 重载后的补注入 ----------
// MV3 里重载/更新扩展不会把 content script 重新注入到「已经打开的页面」，
// 旧页面里既没有页面钩子也没有消息桥，表现就是「之前能嗅探，重载后一条都检测不到」。
// 安装/更新/浏览器启动时，给所有已打开的普通页面补一次注入，并立刻触发重扫。

const CONTENT_MAIN = ['content/mp4-probe.js', 'content/main-world.js'];
const CONTENT_ISO = ['content/isolated.js'];

async function reinjectOpenTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  } catch (e) {
    return [];
  }
  const done = [];
  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: CONTENT_MAIN,
        world: 'MAIN'
      });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: CONTENT_ISO,
        world: 'ISOLATED'
      });
    } catch (e) {
      continue; // 商店页、设置页等受保护页面注入会失败，跳过
    }
    try {
      await chrome.tabs.sendMessage(tab.id, envelope(T.RESCAN, {}), { frameId: 0 });
    } catch (e) {
      /* 页面尚未就绪，忽略 */
    }
    done.push(tab.id);
  }
  return done;
}

// 该 tab 是否已注入过内容脚本（SW 重启后为空，需要重新确认）
const contentReady = new Map(); // tabId -> ts

async function ensureContentInjected(tabId) {
  if (contentReady.has(tabId)) return true;
  let ok = false;
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => !!window.__vidgrabIso,
      world: 'ISOLATED'
    });
    ok = !!(r && r.result);
  } catch (e) {
    ok = false;
  }
  if (ok) {
    contentReady.set(tabId, Date.now());
    return true;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: CONTENT_MAIN,
      world: 'MAIN'
    });
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: CONTENT_ISO,
      world: 'ISOLATED'
    });
    contentReady.set(tabId, Date.now());
    return true;
  } catch (e) {
    return false;
  }
}

// 调试入口：SW 控制台可直接调用
globalThis.__vgReinject = reinjectOpenTabs;

// 收尾"没人推进"的旧任务，并顺手把可能还活着的残留抓取真的 abort 掉。
// 只标状态不动手的话，残留的 offscreen 循环会继续吃流量，而界面上已经没有取消入口了。
async function sweepStaleTasks() {
  let ids = [];
  try {
    ids = await tasks.failStale();
  } catch (e) {
    return;
  }
  for (const id of ids) {
    terminalTasks.add(id);
    chrome.runtime.sendMessage(envelope(T.CANCEL_TASK, { taskId: id })).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  sweepStaleTasks();
  reinjectOpenTabs();
});
chrome.runtime.onStartup.addListener(() => {
  sweepStaleTasks();
  reinjectOpenTabs();
});

// SW 每次被唤醒也顺带做一次：扩展重载后旧任务没有人推进，界面会一直显示"抓取分片"
sweepStaleTasks();
