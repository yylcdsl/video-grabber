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

export async function clearAll() {
  await chrome.storage.local.set({ [KEY]: [] });
}
