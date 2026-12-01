// 下载任务存储（storage.local，持久化，最多保留 100 条）。

const KEY = 'vg_tasks';
const MAX = 100;

export async function list() {
  const got = await chrome.storage.local.get(KEY);
  return got[KEY] || [];
}

async function save(list) {
  await chrome.storage.local.set({ [KEY]: list.slice(0, MAX) });
}

export async function create(task) {
  const items = await list();
  items.unshift(task);
  await save(items);
  return task;
}

export async function update(id, patch) {
  const items = await list();
  const idx = items.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  const next = Object.assign({}, items[idx], patch, { updatedAt: Date.now() });
  items[idx] = next;
  await save(items);
  return next;
}

export async function get(id) {
  const items = await list();
  return items.find((t) => t.id === id) || null;
}

export async function removeFinished() {
  const items = await list();
  await save(items.filter((t) => !['done', 'failed', 'cancelled'].includes(t.status)));
}

export async function remove(id) {
  const items = await list();
  await save(items.filter((t) => t.id !== id));
}

// 扩展重载 / 浏览器重启后，内存里的抓取早已消失，但存储里还挂着 fetching/merging。
// 这些任务没有任何人在推进，界面上就会一直显示"抓取分片"，这里统一收尾成失败并给出原因。
// 返回收尾的任务 id，调用方据此通知 offscreen 真把它们 abort 掉（可能还有残留副本在跑）。
export async function failStale(maxAgeMs = 30 * 60 * 1000) {
  const items = await list();
  const now = Date.now();
  const stale = [];
  const next = items.map((t) => {
    if (!['queued', 'fetching', 'merging'].includes(t.status)) return t;
    const at = t.lastProgressAt || t.updatedAt || t.createdAt || 0;
    if (now - at < maxAgeMs) return t;
    stale.push(t.id);
    return Object.assign({}, t, {
      status: 'failed',
      error: { stage: 'fetch', message: '任务已中断（扩展重载或浏览器重启后没有继续），请重新下载' },
      updatedAt: now
    });
  });
  if (stale.length) await save(next);
  return stale;
}

export async function clearAll() {
  await chrome.storage.local.set({ [KEY]: [] });
}
