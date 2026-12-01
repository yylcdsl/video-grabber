// 任务面板：查看历史任务与进度，取消任务，清理已完成。

const CH = 'vg';
const $ = (id) => document.getElementById(id);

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
  const tracks = ['video', 'audio'].filter((k) => p[k] && p[k].total);
  if (!tracks.length) return 0;
  const done = tracks.reduce((s, k) => s + (p[k].done || 0), 0);
  const total = tracks.reduce((s, k) => s + (p[k].total || 0), 0);
  return total ? Math.round((done / total) * 100) : 0;
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)}GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)}MB`;
  return `${Math.max(1, Math.round(n / 1024))}KB`;
}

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
  return '';
}

function renderTask(t) {
  const card = el('div', 'task');
  const row = el('div', 'row space');
  const left = el('div', 'row');
  left.append(el('span', 'strong', t.title ? t.title.slice(0, 60) : '未命名视频'));
  left.append(el('span', 'muted', t.quality || ''));
  row.append(left);

  const right = el('div', 'row');
  const badgeCls = t.status === 'done' ? 'badge done' : t.status === 'failed' ? 'badge failed' : 'badge';
  right.append(el('span', badgeCls, statusText(t)));
  if (!['done', 'failed', 'cancelled'].includes(t.status)) {
    const btn = el('button', '', '取消');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await call('vg:ui:cancel', { taskId: t.id });
        await refresh();
      } catch (e) {
        btn.disabled = false;
      }
    });
    right.append(btn);
  }
  row.append(right);
  card.append(row);

  const prog = el('div', 'progress');
  const bar = document.createElement('i');
  bar.style.width = `${taskPercent(t)}%`;
  prog.append(bar);
  card.append(prog);

  const detail = taskDetail(t);
  if (detail) card.append(el('div', 'muted', detail));

  const meta = [];
  meta.push(new Date(t.createdAt || Date.now()).toLocaleString());
  if (t.pageUrl) meta.push(t.pageUrl.slice(0, 80));
  if (t.size) meta.push(`${(t.size / 1024 / 1024).toFixed(1)}MB`);
  card.append(el('div', 'muted', meta.join(' · ')));

  if (t.error) card.append(el('div', 'err', `${stageLabel(t.error.stage)}：${t.error.message}`));
  return card;
}

function stageLabel(s) {
  return { fetch: '抓取', merge: '合并', download: '落盘' }[s] || s || '';
}

async function refresh() {
  try {
    const data = await call('vg:ui:tasks');
    const list = data.tasks || [];
    const box = $('tasks');
    box.replaceChildren();
    if (!list.length) {
      box.append(el('div', 'empty', '还没有下载任务'));
      return;
    }
    for (const t of list) box.append(renderTask(t));
  } catch (e) {
    $('tasks').replaceChildren(el('div', 'empty', `读取失败：${e.message}`));
  }
}

$('clearBtn').addEventListener('click', async () => {
  await call('vg:ui:clear-tasks').catch(() => {});
  refresh();
});

$('clearAllBtn').addEventListener('click', async () => {
  if (!window.confirm('清除全部任务记录？进行中的会先被取消。')) return;
  const btn = $('clearAllBtn');
  btn.disabled = true;
  btn.textContent = '清除中…';
  await call('vg:ui:clear-all-tasks').catch(() => {});
  refresh();
  setTimeout(() => {
    btn.disabled = false;
    btn.textContent = '全部清除';
  }, 1200);
});

refresh();
setInterval(refresh, 1000);
