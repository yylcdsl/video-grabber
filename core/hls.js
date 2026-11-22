// HLS(m3u8) 解析。支持 master / media、EXT-X-KEY(AES-128)、EXT-X-MAP、ENDLIST。
// 不支持的：SAMPLE-AES / DRM（由调用方判定后拒绝）。

function parseAttrs(s) {
  const out = {};
  const re = /([A-Za-z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(s))) {
    out[m[1].toUpperCase()] = String(m[2]).replace(/^"|"$/g, '');
  }
  return out;
}

function absUrl(u, base) {
  try {
    return new URL(u, base).href;
  } catch {
    return u;
  }
}

function seqToIv(seq) {
  return BigInt(seq).toString(16).padStart(32, '0');
}

function normalizeIv(iv) {
  return String(iv || '')
    .replace(/^0x/i, '')
    .toLowerCase()
    .padStart(32, '0')
    .slice(-32);
}

function attrsOf(line) {
  const i = line.indexOf(':');
  return i >= 0 ? parseAttrs(line.slice(i + 1)) : {};
}

export function parseHls(text, baseUrl) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const isMaster = lines.some((l) => /^#EXT-X-STREAM-INF/i.test(l));
  return isMaster ? parseMaster(lines, baseUrl) : parseMedia(lines, baseUrl);
}

// 说明：部分站点（X/Twitter 等）把音频单独放进 EXT-X-MEDIA TYPE=AUDIO，
// STREAM-INF 用 AUDIO="组名" 引用。这里把音频组解析出来，交给下载层做音画合并。
function parseMaster(lines, baseUrl) {
  const variants = [];
  const subtitles = [];
  const audioGroups = {}; // GROUP-ID 原文 -> {url,name,lang,isDefault}
  let pending = null;
  let index = 0;

  for (const line of lines) {
    if (/^#EXT-X-STREAM-INF/i.test(line)) {
      pending = attrsOf(line);
    } else if (/^#EXT-X-I-FRAME-STREAM-INF/i.test(line)) {
      continue; // 只含关键帧的辅助流，不当作可下载清晰度
    } else if (/^#EXT-X-MEDIA/i.test(line)) {
      const a = attrsOf(line);
      const type = (a.TYPE || '').toUpperCase();
      if (type === 'AUDIO' && a.URI) {
        audioGroups[a['GROUP-ID'] || ''] = {
          url: absUrl(a.URI, baseUrl),
          name: a.NAME || '',
          lang: a.LANGUAGE || '',
          isDefault: (a.DEFAULT || '').toUpperCase() === 'YES'
        };
      } else if (type === 'SUBTITLES' && a.URI) {
        subtitles.push({
          id: `sub_${index++}`,
          lang: a.LANGUAGE || '',
          label: a.NAME || a.LANGUAGE || '字幕',
          url: absUrl(a.URI, baseUrl),
          format: 'vtt'
        });
      }
    } else if (!line.startsWith('#') && pending) {
      const resolution = pending.RESOLUTION || '';
      const m = /(\d+)x(\d+)/i.exec(resolution);
      const width = m ? Number(m[1]) : 0;
      const height = m ? Number(m[2]) : 0;
      variants.push({
        id: `var_${index++}`,
        url: absUrl(line, baseUrl),
        bandwidth: Number(pending.BANDWIDTH) || 0,
        resolution: resolution || '',
        width,
        height,
        audioGroup: pending.AUDIO || '',
        audioUrl: '',
        hasSegments: false
      });
      pending = null;
    }
  }

  // EXT-X-MEDIA 可能出现在 STREAM-INF 之后，最后统一回填音频地址
  for (const v of variants) {
    if (!v.audioGroup) continue;
    const g = audioGroups[v.audioGroup];
    if (g && g.url) v.audioUrl = g.url;
  }

  variants.sort((a, b) => (shortEdge(b) - shortEdge(a)) || (b.bandwidth - a.bandwidth));
  return {
    type: 'master',
    variants,
    subtitles,
    audioTracks: Object.keys(audioGroups).map((k) => Object.assign({ groupId: k }, audioGroups[k])),
    isLive: false,
    drm: false,
    segments: []
  };
}

// 清晰度等级按「短边」：竖屏 1080x1924 也是 1080p，不能按 height 判。
function shortEdge(v) {
  const w = Number(v.width) || 0;
  const h = Number(v.height) || 0;
  return w && h ? Math.min(w, h) : h;
}

function parseMedia(lines, baseUrl) {
  let mediaSequence = 0;
  let key = null;
  let initSegment = null;
  let duration = 0;
  let endList = false;
  let targetDuration = 0;
  const segments = [];
  let totalDuration = 0;

  for (const line of lines) {
    if (/^#EXT-X-MEDIA-SEQUENCE:/i.test(line)) {
      const raw = Number(line.slice(line.indexOf(':') + 1));
      if (Number.isFinite(raw)) mediaSequence = raw;
      continue;
    }
    if (/^#EXT-X-TARGETDURATION:/i.test(line)) {
      const v = Number(line.slice(line.indexOf(':') + 1));
      if (Number.isFinite(v)) targetDuration = v;
      continue;
    }
    if (/^#EXT-X-KEY:/i.test(line)) {
      const a = attrsOf(line);
      const method = String(a.METHOD || '').toUpperCase();
      if (method === 'NONE') {
        key = null;
      } else {
        key = {
          method,
          uri: a.URI ? absUrl(a.URI, baseUrl) : '',
          ivHex: a.IV ? normalizeIv(a.IV) : null
        };
      }
      continue;
    }
    if (/^#EXT-X-MAP:/i.test(line)) {
      const a = attrsOf(line);
      if (a.URI) initSegment = { url: absUrl(a.URI, baseUrl), byteRange: a.BYTERANGE || null };
      continue;
    }
    if (/^#EXTINF:/i.test(line)) {
      duration = parseFloat(line.slice(line.indexOf(':') + 1)) || 0;
      continue;
    }
    if (/^#EXT-X-ENDLIST/i.test(line)) {
      endList = true;
      continue;
    }
    if (line.startsWith('#')) continue;

    const seq = mediaSequence + segments.length;
    const segKey = key
      ? {
          method: key.method,
          uri: key.uri,
          ivHex: key.ivHex || seqToIv(seq)
        }
      : null;
    segments.push({
      url: absUrl(line, baseUrl),
      index: segments.length,
      sequence: seq,
      duration,
      key: segKey
    });
    totalDuration += duration;
    duration = 0;
  }

  const drm = segments.some((s) => s.key && s.key.method && s.key.method !== 'AES-128');
  const isLive = !endList;

  return {
    type: 'media',
    variants: [
      {
        id: 'var_media',
        url: baseUrl,
        bandwidth: 0,
        resolution: '',
        height: 0,
        duration: totalDuration,
        targetDuration,
        segments,
        initSegment,
        hasSegments: true
      }
    ],
    subtitles: [],
    segments,
    initSegment,
    isLive,
    drm,
    duration: totalDuration
  };
}
