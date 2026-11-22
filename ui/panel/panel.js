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

  const meta = [];
  meta.push(new Date(t.createdAt || Date.now()).toLocaleString());
  if (t.pageUrl) meta.push(t.pageUrl.slice(0, 80));
  if (t.size) meta.push(`${(t.size / 1024 / 1024).toFixed(1)}MB`);
  card.append(el('div', 'muted', meta.join(' · ')));

  if (t.error) card.append(el('div', 'err', `${t.error.stage}: ${t.error.message}`));
  return card;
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

refresh();
setInterval(refresh, 1000);
