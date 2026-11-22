// DASH(.mpd) 基础解析：SegmentTemplate / SegmentList / 单文件 SegmentBase。
// 只覆盖静态清单；动态（直播）标记为 isLive。检测到 ContentProtection 视为 DRM。

function parseAttrs(s) {
  const out = {};
  const re = /([A-Za-z0-9:_-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(s || ''))) {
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

function isoToSeconds(s) {
  if (!s) return 0;
  const m = String(s).match(/P(?:([\d.]+)Y)?(?:([\d.]+)M)?(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?/i);
  if (!m) return 0;
  const [, y, mo, d, h, mi, sec] = m.map((x) => (x === undefined ? 0 : Number(x) || 0));
  if (y || mo || d) return 0; // 只处理 PT 时长
  return h * 3600 + mi * 60 + sec;
}

function fillTemplate(tpl, repAttrs, num, time) {
  return String(tpl).replace(/\$(RepresentationID|Bandwidth|Number|Time)(?:%0?(\d+)d)?\$/g, (_, key, pad) => {
    let v = '';
    if (key === 'Number') v = String(num);
    else if (key === 'RepresentationID') v = repAttrs.ID || '';
    else if (key === 'Bandwidth') v = repAttrs.BANDWIDTH || '';
    else if (key === 'Time') v = String(time || 0);
    if (pad && (key === 'Number' || key === 'Time')) v = v.padStart(Number(pad), '0');
    return v;
  });
}

function findBlock(xml, tag) {
  const re = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, 'i');
  const m = xml.match(re);
  return m ? { attrs: m[1], body: m[2] } : null;
}

function findSelfClosing(xml, tag) {
  const re = new RegExp(`<${tag}\\b([^>]*?)\\/?>`, 'i');
  const m = xml.match(re);
  return m ? m[1] : null;
}

function segmentsFromTemplate(repXml, adaptXml, repAttrs, durationSec, baseUrl) {
  const tplAttrsRaw = findSelfClosing(repXml, 'SegmentTemplate') || findSelfClosing(adaptXml, 'SegmentTemplate');
  if (!tplAttrsRaw) return null;
  const t = parseAttrs(tplAttrsRaw);
  if (!t.MEDIA) return null;

  const timescale = Number(t.TIMESCALE) || 1;
  const segDur = Number(t.DURATION) / timescale;
  const startNumber = Number(t.STARTNUMBER) || 1;
  const count = segDur > 0 && durationSec > 0 ? Math.ceil(durationSec / segDur) : 0;
  if (!count) return null;

  const init = t.INITIALIZATION
    ? { url: absUrl(fillTemplate(t.INITIALIZATION, repAttrs, startNumber, 0), baseUrl), index: -1 }
    : null;

  const segments = [];
  for (let i = 0; i < count; i++) {
    const num = startNumber + i;
    const time = Math.round(i * segDur * timescale);
    segments.push({
      url: absUrl(fillTemplate(t.MEDIA, repAttrs, num, time), baseUrl),
      index: i,
      duration: segDur
    });
  }
  return { segments, initSegment: init };
}

function segmentsFromList(repXml, adaptXml, baseUrl) {
  const list = findBlock(repXml, 'SegmentList') || findBlock(adaptXml, 'SegmentList');
  if (!list) return null;
  const urls = [...list.body.matchAll(/<SegmentURL\b[^>]*media="([^"]+)"/gi)].map((m) => m[1]);
  if (!urls.length) return null;
  const initMatch = list.body.match(/<Initialization\b[^>]*sourceURL="([^"]+)"/i);
  return {
    segments: urls.map((u, i) => ({ url: absUrl(u, baseUrl), index: i })),
    initSegment: initMatch ? { url: absUrl(initMatch[1], baseUrl), index: -1 } : null
  };
}

function firstBaseURL(xml) {
  const m = xml.match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/i);
  return m ? m[1].trim() : '';
}

export function parseDash(xml, baseUrl) {
  const mpdAttrsRaw = findSelfClosing(xml, 'MPD') || '';
  const mpdAttrs = parseAttrs(mpdAttrsRaw);
  const isLive = (mpdAttrs.TYPE || '').toLowerCase() === 'dynamic';
  const duration = isoToSeconds(mpdAttrs.MEDIAPRESENTATIONDURATION);
  const drm =
    /<ContentProtection\b/i.test(xml) &&
    /(widevine|playready|fairplay|cenc|edef8ba9|9a04f079)/i.test(xml);

  const topBase = firstBaseURL(xml);
  const videoReps = [];
  const audioReps = [];

  const adaptRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let adaptMatch;
  let order = 0;
  while ((adaptMatch = adaptRe.exec(xml))) {
    const adaptAttrs = parseAttrs(adaptMatch[1]);
    const adaptXml = adaptMatch[2];
    const repRe = /<Representation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
    let repMatch;
    while ((repMatch = repRe.exec(adaptXml))) {
      const repAttrs = parseAttrs(repMatch[1]);
      const repXml = repMatch[2] || '';
      const mime = String(repAttrs.MIMETYPE || adaptAttrs.MIMETYPE || '').toLowerCase();
      const contentType = String(adaptAttrs.CONTENTTYPE || '').toLowerCase();
      const isAudio = mime.includes('audio') || contentType === 'audio';
      const isVideo = mime.includes('video') || contentType === 'video';
      if (!isAudio && !isVideo) continue;

      const repBase = firstBaseURL(repXml) || firstBaseURL(adaptXml) || topBase;
      const resolveBase = absUrl(repBase || baseUrl, baseUrl);

      const tpl = segmentsFromTemplate(repXml, adaptXml, repAttrs, duration, resolveBase);
      const list = segmentsFromList(repXml, adaptXml, resolveBase);
      let segments = null;
      let initSegment = null;
      if (tpl) {
        segments = tpl.segments;
        initSegment = tpl.initSegment;
      } else if (list) {
        segments = list.segments;
        initSegment = list.initSegment;
      } else {
        // 单文件（SegmentBase / 完整 BaseURL）
        segments = [{ url: resolveBase, index: 0 }];
      }

      const bandwidth = Number(repAttrs.BANDWIDTH) || 0;
      const rep = {
        id: repAttrs.ID || `rep_${order++}`,
        mime,
        width: Number(repAttrs.WIDTH) || 0,
        height: Number(repAttrs.HEIGHT) || 0,
        bandwidth,
        segments,
        initSegment,
        estimatedBytes: bandwidth && duration ? Math.floor((bandwidth * duration) / 8) : 0
      };
      (isAudio ? audioReps : videoReps).push(rep);
    }
  }

  const variants = [];
  const bestAudio = audioReps.sort((a, b) => b.bandwidth - a.bandwidth)[0] || null;

  videoReps
    .sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth))
    .forEach((rep, i) => {
      variants.push({
        id: `var_${i}`,
        url: rep.segments[0]?.url || '',
        bandwidth: rep.bandwidth,
        resolution: rep.width && rep.height ? `${rep.width}x${rep.height}` : '',
        height: rep.height,
        width: rep.width,
        duration,
        videoSegments: rep.segments,
        initSegment: rep.initSegment,
        audioSegments: bestAudio ? bestAudio.segments : null,
        audioInitSegment: bestAudio ? bestAudio.initSegment : null,
        hasSegments: true,
        estimatedBytes: rep.estimatedBytes + (bestAudio ? bestAudio.estimatedBytes : 0)
      });
    });

  return { type: 'dash', variants, subtitles: [], isLive, drm, duration };
}
