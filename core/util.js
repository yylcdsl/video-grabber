// 通用工具：文件名清洗、体积格式化、ID 生成。站点无关。

export function sanitizeFilename(name, fallback = 'video') {
  let s = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  if (!s) s = fallback;
  return s.slice(0, 120);
}

export function fmtBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '未知';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i++;
  }
  return `${x.toFixed(x >= 100 ? 0 : 1)}${units[i]}`;
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function qualityLabel(height, bandwidth, resolution) {
  if (resolution) return String(resolution);
  if (height) return `${height}p`;
  if (bandwidth) return `${Math.round(bandwidth / 1000)}kbps`;
  return '默认';
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
