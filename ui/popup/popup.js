// popup：候选列表、解析结果、启动下载、任务进度。

const CH = 'vg';
const $ = (id) => document.getElementById(id);

let activeTabId = null;
let currentResolve = null;
let currentList = [];
let probing = false;
let pollTimer = null;

async function call(type, payload) {
  const res = await chrome.runtime.sendMessage({ ch: CH, type, payload });
  if (!res || !res.ok) throw new Error((res && res.error) || '操作失败');
  return res.data;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export function fmtDur(seconds) {
  const s = Math.floor(Number(seconds) || 0);
  if (s <= 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`;
  if (n >= 1024 * 1024) return `${Math.round(n / 1024 / 1024)}MB`;
  return `${Math.max(1, Math.round(n / 1024))}KB`;
}

// 清晰度等级按「短边」：竖屏 1080x1924 就是 1080p
export function shortEdge(v) {
  const w = Number(v && v.width) || 0;
  const h = Number(v && v.height) || 0;
  return w && h ? Math.min(w, h) : h;
}

export function hintText(cand) {
  const hint = cand.hint || {};
  const parts = [];
  if (hint.width && hint.height) parts.push(`${hint.width}x${hint.height}`);
  if (hint.duration) parts.push(fmtDur(hint.duration));
  const size = fmtSize(hint.filesize);
  if (size) parts.push(size);
  if (hint.noAudio) parts.push('无音轨');
  return parts.join(' · ');
}

function setCardMeta(cand) {
  const card = document.querySelector(`[data-cid="${cand.id}"]`);
  if (!card) return;
  const text = hintText(cand);
  let line = card.querySelector('.meta');
  if (!text) {
    if (line) line.remove();
    return;
  }
  if (!line) {
    line = el('div', 'meta');
    card.append(line);
  }
  line.textContent = text;
}

async function probeDirectCandidates(list) {
  if (probing) return;
  const todo = list.filter((c) => c.kind === 'mp4' && !(c.hint && c.hint.filesize)).slice(0, 3);
  if (!todo.length) return;
  probing = true;
  try {
    await Promise.allSettled(
      todo.map((c) =>
        call('vg:ui:probe-media', { candidateId: c.id }).then((data) => {
          if (data && data.meta) {
            c.hint = Object.assign({}, c.hint, data.meta);
            setCardMeta(c);
          }
        })
      )
    );
  } finally {
    probing = false;
  }
}

async function refresh() {
  try {
    const data = await call('vg:ui:candidates', { tabId: activeTabId });
    const list = data.candidates || [];
    currentList = list;
    const noContent = data.contentReady === false;
    const blocked = data.blocked || 0;
    const blockNote = blocked ? `（已按商店政策屏蔽 ${blocked} 个 YouTube 资源）` : '';
    $('status').textContent = list.length
      ? `检测到 ${list.length} 个媒体候选${blockNote}`
      : noContent
        ? '页面未注入嗅探脚本（扩展刚重载过），已尝试自动补注入；仍为空请刷新本页'
        : blocked
          ? `已按商店政策屏蔽 ${blocked} 个 YouTube 资源，本页无其他可下载媒体`
          : '本页暂未检测到视频流，先播放视频再打开本面板';
    const container = $('list');
    container.replaceChildren(...list.map(renderCard));
    probeDirectCandidates(list);
  } catch (e) {
    $('status').textContent = `读取失败：${e.message}`;
  }
}

function hostLabel(url) {
  try {
    return new URL(url).hostname || '';
  } catch (e) {
    return '';
  }
}

const VIDEO_DIRECT_KINDS = new Set(['mp4', 'webm', 'mov', 'mkv', 'ts']);

export function renderCard(cand) {
  const card = el('div', 'card');
  card.dataset.cid = cand.id;
  const row = el('div', 'row');
  const kind = cand.kind === 'vtt' || cand.kind === 'srt' ? 'sub' : '';
  row.append(el('span', `badge ${kind}`, cand.kind.toUpperCase()));

  const titleText = cand.title ? cand.title.slice(0, 40) : hostLabel(cand.pageUrl) || hostLabel(cand.url) || '未命名视频';
  row.append(el('span', 'strong', titleText));

  const actions = el('span', 'row');
  actions.style.marginLeft = 'auto';

  if (VIDEO_DIRECT_KINDS.has(cand.kind) || cand.kind === 'm3u8' || cand.kind === 'mpd') {
    const pv = el('button', '', '预览');
    pv.addEventListener('click', () => togglePreview(cand, card));
    actions.append(pv);
  }

  if (cand.kind === 'm3u8' || cand.kind === 'mpd') {
    const btn = el('button', '', '解析');
    btn.addEventListener('click', () => openResolve(cand));
    actions.append(btn);
  } else if (VIDEO_DIRECT_KINDS.has(cand.kind)) {
    const btn = el('button', '', '下载');
    btn.addEventListener('click', () => startDirect(cand));
    actions.append(btn);
  } else if (cand.kind === 'vtt' || cand.kind === 'srt') {
    const btn = el('button', '', '下载字幕');
    btn.addEventListener('click', () => downloadSubtitle(cand, { url: cand.url, label: '字幕', format: cand.kind }));
    actions.append(btn);
  }

  row.append(actions);
  card.append(row);
  card.append(el('div', 'url', cand.url));
  const metaText = hintText(cand);
  if (metaText) card.append(el('div', 'meta', metaText));
  return card;
}

// ---------- 预览 ----------

let previewState = null;

function closePreview() {
  if (!previewState) return;
  const { box, video, revoke } = previewState;
  try {
    video.pause();
    video.removeAttribute('src');
    video.load();
  } catch (e) {
    /* ignore */
  }
  if (revoke) revoke();
  if (box && box.parentElement) box.remove();
  previewState = null;
}

async function togglePreview(cand, card) {
  if (previewState && previewState.box && previewState.box.parentElement === card) {
    closePreview();
    return;
  }
  closePreview();

  const box = el('div', 'preview');
  const msg = el('div', 'muted');
  box.append(msg);
  card.append(box);
  const state = { box, video: null, revoke: null };
  previewState = state;

  if (cand.kind === 'ts' || cand.kind === 'mkv') {
    msg.textContent = '该格式浏览器不能直接播放，下载后可观看';
    return;
  }

  const video = document.createElement('video');
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.addEventListener('error', () => {
    msg.textContent = '预览加载失败（可能被防盗链或跨域策略拦住，下载后仍可播放）';
  });
  box.insertBefore(video, msg);
  state.video = video;

  msg.textContent = '正在准备预览…';
  try {
    const plan = await call('vg:ui:preview', { candidateId: cand.id });
    if (plan.mode === 'unsupported') {
      msg.textContent = plan.reason || '该候选不支持预览';
      video.remove();
      return;
    }
    if (plan.mode === 'direct') {
      video.src = plan.url;
      msg.textContent = '';
    } else {
      msg.textContent = '正在读取首两段…';
      const bufs = [];
      for (const u of plan.parts || []) {
        const res = await fetch(u, { credentials: 'include' });
        if (!res.ok) throw new Error(`分片读取失败（HTTP ${res.status}）`);
        bufs.push(await res.arrayBuffer());
      }
      const blob = new Blob(bufs, { type: plan.mime || 'video/mp4' });
      const url = URL.createObjectURL(blob);
      state.revoke = () => URL.revokeObjectURL(url);
      video.src = url;
      msg.textContent = '预览：前两段片段（可能无音轨）';
    }
    video.play().catch(() => {});
  } catch (e) {
    msg.textContent = `预览失败：${(e && e.message) || e}`;
  }
}

async function startDirect(cand) {
  try {
    $('status').textContent = '已创建下载任务…';
    const r = await call('vg:ui:start', { candidateId: cand.id });
    $('status').textContent =
      r && r.via === 'page'
        ? '直连被防盗链/跨域拦住，已改用页面身份取流下载（进度见下方）'
        : r && r.via === 'direct'
          ? '已用扩展直连抓取分片（进度见下方）'
          : '下载已开始，可在任务面板查看进度';
  } catch (e) {
    $('status').textContent = `下载失败：${e.message}`;
  }
}

async function openResolve(cand) {
  $('resolveHint').textContent = '正在读取清单…';
  $('resolve').classList.remove('hidden');
  $('list').classList.add('hidden');
  try {
    const summary = await call('vg:ui:resolve', { candidateId: cand.id });
    if (summary.directSubtitle) {
      showList();
      downloadSubtitle(cand, { url: cand.url, label: summary.label || '字幕', format: cand.kind });
      return;
    }
    if (summary.direct) {
      showList();
      startDirect(cand);
      return;
    }
    currentResolve = { candidate: cand, summary };
    renderResolve(summary);
  } catch (e) {
    $('resolveHint').textContent = `解析失败：${e.message}`;
  }
}

export function renderResolve(summary) {
  $('resolveTitle').textContent = summary.title || '流清单';
  if (summary.isLive) $('resolveHint').textContent = '直播流暂不支持下载';
  else if (summary.duration) $('resolveHint').textContent = `总时长 ${fmtDur(summary.duration)}`;
  else $('resolveHint').textContent = '';

  const box = $('variants');
  box.replaceChildren();

  const variants = summary.variants || [];
  if (!variants.length) {
    box.append(el('div', 'muted', '清单中没有可用清晰度'));
  }

  let defaultId = '';
  // 1080p 上限按短边算：竖屏 1080x1924 属于 1080p，不能被 height 误判
  const firstMergeable = variants.find((v) => shortEdge(v) && shortEdge(v) <= 1080);
  if (firstMergeable) defaultId = firstMergeable.id;
  else if (variants[0]) defaultId = variants[0].id;

  for (const v of variants) {
    const rowEl = el('label', 'variant');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'variant';
    input.value = v.id;
    if (v.id === defaultId) input.checked = true;
    rowEl.append(input);

    const meta = [];
    meta.push(v.label);
    if (v.segments) meta.push(`${v.segments} 片`);
    if (v.duration) meta.push(fmtDur(v.duration));
    if (v.hasAudio) meta.push('含音轨');
    if (shortEdge(v) && shortEdge(v) > 1080) meta.push('超出合并上限');
    rowEl.append(el('span', '', meta.join(' · ')));
    box.append(rowEl);
  }

  $('startBtn').disabled = !!summary.isLive;

  const subsWrap = $('subsWrap');
  const subsBox = $('subs');
  subsBox.replaceChildren();
  const subs = summary.subtitles || [];
  if (subs.length) {
    subsWrap.classList.remove('hidden');
    for (const s of subs) {
      const rowEl = el('div', 'subItem');
      rowEl.append(el('span', '', s.label || s.lang || '字幕'));
      const btn = el('button', '', '下载 SRT');
      btn.addEventListener('click', () =>
        downloadSubtitle(currentResolve.candidate, {
          url: s.url,
          label: s.label || s.lang || '字幕',
          format: s.format || 'vtt'
        })
      );
      rowEl.append(btn);
      subsBox.append(rowEl);
    }
  } else {
    subsWrap.classList.add('hidden');
  }
}

async function downloadSubtitle(cand, sub) {
  try {
    await call('vg:ui:download-subtitle', {
      candidateId: cand.id,
      url: sub.url,
      label: sub.label,
      format: sub.format
    });
    $('resolveHint').textContent = '字幕已开始下载（SRT）';
  } catch (e) {
    $('resolveHint').textContent = `字幕下载失败：${e.message}`;
  }
}

function showList() {
  $('resolve').classList.add('hidden');
  $('list').classList.remove('hidden');
}

async function start() {
  if (!currentResolve) return;
  const picked = document.querySelector('input[name="variant"]:checked');
  if (!picked) {
    $('resolveHint').textContent = '请先选择清晰度';
    return;
  }
  $('startBtn').disabled = true;
  try {
    await call('vg:ui:start', {
      candidateId: currentResolve.candidate.id,
      variantId: picked.value
    });
    $('resolveHint').textContent = '已创建任务，开始抓取分片…';
  } catch (e) {
    $('resolveHint').textContent = `启动失败：${e.message}`;
  } finally {
    $('startBtn').disabled = false;
  }
}

function statusText(t) {
  switch (t.status) {
    case 'queued':
      return '排队中';
    case 'fetching':
      return '抓取分片';
    case 'merging':
      return '合并中';
    case 'downloading':
      return '写入磁盘';
    case 'done':
      return '完成';
    case 'failed':
      return '失败';
    case 'cancelled':
      return '已取消';
    default:
      return t.status || '';
  }
}

function taskPercent(t) {
  const p = t.progress || {};
  if (t.status === 'merging') return p.mergePercent || 0;
  if (t.status === 'downloading' || t.status === 'done') return 100;
  const tracks = ['video', 'audio', 'file'].filter((k) => p[k] && p[k].total);
  if (!tracks.length) return t.status === 'cancelled' ? 100 : 0;
  const done = tracks.reduce((s, k) => s + (p[k].done || 0), 0);
  const total = tracks.reduce((s, k) => s + (p[k].total || 0), 0);
  return total ? Math.round((done / total) * 100) : 0;
}

// 抓取阶段的具体进度：视频/音频各抓了多少片、总共抓回多少字节。
// 「一直卡在抓取分片」时，这行数字是唯一能看出来到底动没动的信息。
function taskDetail(t) {
  const p = t.progress || {};
  if (t.status === 'fetching') {
    const parts = [];
    for (const [k, label] of [
      ['video', '视频'],
      ['audio', '音频']
    ]) {
      const q = p[k];
      if (q && q.total) parts.push(`${label} ${q.done}/${q.total} 片`);
    }
    const f = p.file;
    if (f && f.done) parts.push(`${fmtSize(f.done)}${f.total ? ` / ${fmtSize(f.total)}` : ''}`);
    const b = p.bytes;
    if (b && b.done) parts.push(`共 ${fmtSize(b.done)}`);
    return parts.join(' · ') || '等待首个分片…';
  }
  if (t.status === 'merging') return `合并 ${p.mergePercent || 0}%`;
  if (t.size) return fmtSize(t.size);
  return '';
}

const ACTIVE_STATUS = ['queued', 'fetching', 'merging', 'downloading'];

// 错误信息的阶段别直接甩英文键名给用户看
function stageLabel(s) {
  return { fetch: '抓取', merge: '合并', download: '落盘' }[s] || s || '';
}

function renderTaskRow(t) {
  const box = el('div', 'titem');
  const row = el('div', 'row space');
  const left = el('div', 'row');
  left.append(el('span', 'strong', t.title ? t.title.slice(0, 22) : '下载任务'));
  left.append(el('span', 'muted', statusText(t)));
  row.append(left);

  if (ACTIVE_STATUS.includes(t.status)) {
    const btn = el('button', 'danger', '取消');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '取消中…';
      try {
        await call('vg:ui:cancel', { taskId: t.id });
      } catch (e) {
        /* 失败就让它继续跑 */
      }
      await pollTask();
    });
    row.append(btn);
  } else {
    // 已结束的任务没有可取消的了，这里只给个清掉记录的入口
    const btn = el('button', 'ghost', '清除');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await call('vg:ui:remove-task', { taskId: t.id });
      } catch (e) {
        /* ignore */
      }
      await pollTask();
    });
    row.append(btn);
  }
  box.append(row);

  const prog = el('div', 'progress');
  const inner = document.createElement('i');
  inner.style.width = `${taskPercent(t)}%`;
  prog.append(inner);
  box.append(prog);

  const detail = taskDetail(t);
  if (detail) box.append(el('div', 'muted', detail));
  if (t.error) box.append(el('div', 'err', `${stageLabel(t.error.stage)}：${t.error.message}`));
  return box;
}

async function pollTask() {
  try {
    const data = await call('vg:ui:tasks');
    const all = data.tasks || [];
    const list = all.slice(0, 4);
    const bar = $('taskBar');
    bar.replaceChildren();
    if (!list.length) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');

    const active = all.filter((t) => ACTIVE_STATUS.includes(t.status)).length;
    const head = el('div', 'row space');
    head.append(el('span', 'muted', active ? `下载任务 · ${active} 个进行中` : '下载任务'));
    const clr = el('button', 'ghost small', '全部清除');
    clr.addEventListener('click', async () => {
      const tip = active ? '清除全部任务记录？进行中的会先被取消。' : '清除全部任务记录？';
      if (!window.confirm(tip)) return;
      clr.disabled = true;
      clr.textContent = '清除中…';
      try {
        await call('vg:ui:clear-all-tasks');
      } catch (e) {
        /* ignore */
      }
      await pollTask();
    });
    head.append(clr);
    bar.append(head);

    for (const t of list) bar.append(renderTaskRow(t));
  } catch (e) {
    /* ignore */
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab ? tab.id : null;

  $('panelBtn').addEventListener('click', () => call('vg:ui:open-panel').catch(() => {}));
  $('backBtn').addEventListener('click', showList);
  $('startBtn').addEventListener('click', start);

  await refresh();
  // 打开面板会触发页面补扫（performance 资源 / 内嵌地址 / DOM），结果晚于首次读取到达
  setTimeout(refresh, 600);
  await pollTask();
  pollTimer = setInterval(pollTask, 800);
}

document.addEventListener('DOMContentLoaded', init);
