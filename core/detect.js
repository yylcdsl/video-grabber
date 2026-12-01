// 站点无关的候选识别与排序。

const EXT_KIND = {
  m3u8: 'm3u8',
  mpd: 'mpd',
  mp4: 'mp4',
  m4s: 'm4s',
  m4v: 'mp4',
  ts: 'ts',
  webm: 'webm',
  mov: 'mov',
  mkv: 'mkv',
  vtt: 'vtt',
  srt: 'srt',
  m4a: 'm4a'
};

export function kindFromUrl(url) {
  try {
    const u = new URL(url, 'https://x.invalid/');
    const path = u.pathname.toLowerCase();
    const m = path.match(/\.([a-z0-9]+)$/);
    if (m && EXT_KIND[m[1]]) return EXT_KIND[m[1]];
    // 无扩展名时退回查 query 里的文件名（?file=/v/a.m3u8、?url=.../b.mp4）
    const q = u.search.toLowerCase();
    const qm = q.match(/\.([a-z0-9]{2,5})(?=["'&#]|$)/);
    if (qm && EXT_KIND[qm[1]]) return EXT_KIND[qm[1]];
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function kindFromContentType(ct = '') {
  const s = String(ct).toLowerCase();
  if (s.includes('mpegurl')) return 'm3u8';
  if (s.includes('dash+xml')) return 'mpd';
  if (s.includes('video/mp4')) return 'mp4';
  if (s.includes('video/webm')) return 'webm';
  if (s.includes('video/mp2t')) return 'ts';
  if (s.includes('text/vtt') || s.includes('application/x-subrip')) return 'vtt';
  return 'unknown';
}

export const MEDIA_KINDS = new Set(['m3u8', 'mpd', 'mp4', 'webm', 'ts', 'm4s', 'mov', 'mkv']);
export const SUBTITLE_KINDS = new Set(['vtt', 'srt']);

// 分片 / 初始化片段的 URL 特征（纯结构判断，与站点无关）。
// 命中后不能当成"可下载的完整视频"：
//   .../xxx.mp4/init-v1-a1.mp4   → DASH 的 init 段（截图里的 0MB 就是它）
//   .../seg-3.m4s  init.mp4  chunk_12.mp4
const FRAG_BASE =
  /^(?:init|seg|segment|frag|chunk|part)(?:[-_.][a-z0-9._-]*)?\.(?:mp4|m4s|m4f|m4a|ts)$/i;
const FRAG_IN_PATH = /\/(?:init|seg|segment|frag|chunk|part)[-_.]/i;

export function isFragmentUrl(url) {
  try {
    const u = new URL(url, 'https://x.invalid/');
    const p = u.pathname;
    const base = p.slice(p.lastIndexOf('/') + 1);
    if (/\.(m4s|m4f|m4a)$/i.test(base)) return true;
    if (FRAG_BASE.test(base)) return true;
    if (FRAG_IN_PATH.test(p)) return true;
    return false;
  } catch {
    return false;
  }
}

// 从分片 URL 反推它所属的完整资源：
//   https://cdn/a/OP_4000K_x.mp4/init-v1-a1.mp4?h=...  →  https://cdn/a/OP_4000K_x.mp4?h=...
// query 原样保留（签名/防盗链参数通常按资源粒度生效）。
export function parentMediaUrl(url) {
  try {
    const u = new URL(url);
    const p = u.pathname;
    const m = p.match(/^(.*\.(?:mp4|m4s|m4v|webm|mkv))\/[^/]*$/i);
    if (!m) return '';
    const base = m[1].slice(m[1].lastIndexOf('/') + 1);
    // 父级本身也像分片（如 seg/init.mp4）就不往上推
    if (!/\.(mp4|m4s|m4v|webm|mkv)$/i.test(base)) return '';
    if (isFragmentUrl(`https://x.invalid${m[1]}`)) return '';
    const parent = new URL(u.href);
    parent.pathname = m[1];
    return parent.href;
  } catch {
    return '';
  }
}

// 候选白名单：所有视频类型 + 清单 + 字幕；只排除分片（m4s/m4a）避免刷屏。
export const ALLOWED_KINDS = new Set([
  'mp4',
  'webm',
  'mov',
  'mkv',
  'ts',
  'm3u8',
  'mpd',
  'vtt',
  'srt'
]);

export function isAllowedKind(kind) {
  return ALLOWED_KINDS.has(kind);
}

// 商店合规开关：Chrome 商店的禁止商品条款点名了 YouTube 下载。
// STORE_BUILD=true 时直接屏蔽相关主机，保证「商店文案说的限制」与代码行为一致；
// 自用版把它改成 false 即可放开（不随商店包发布）。
export const STORE_BUILD = true;
const PROHIBITED_HOSTS = [
  'youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
  'googlevideo.com',
  'ytimg.com'
];

export function isStoreProhibited(url) {
  if (!STORE_BUILD) return false;
  try {
    const host = new URL(url, 'https://x.invalid/').hostname.toLowerCase();
    return PROHIBITED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export function isMediaKind(kind) {
  return MEDIA_KINDS.has(kind);
}

export function isSubtitleKind(kind) {
  return SUBTITLE_KINDS.has(kind);
}

// 分数仅用于列表排序；不做自动剔除，避免误伤。
export function scoreCandidate(c) {
  let score = 0;
  const kind = c.kind;
  if (kind === 'm3u8' || kind === 'mpd') score += 60;
  else if (kind === 'mp4' || kind === 'webm') score += 30;
  else score += 10;
  if (c.hint?.height) score += Math.min(30, c.hint.height / 40);
  if (c.hint?.duration) score += 5;
  if (c.source === 'dom') score += 2;
  // 页面内嵌地址（JSON/脚本里的 m3u8、mp4）通常就是播放器真正用的源，权重略高
  if (c.source === 'page-data') score += 6;
  if (c.source === 'perf') score += 3;
  const url = String(c.url || '').toLowerCase();
  if (/\b(ad|advert|preview|trailer|preroll|thumb)\b/.test(url)) score -= 25;
  return score;
}
