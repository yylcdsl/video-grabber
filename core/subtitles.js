// 字幕格式处理：VTT -> SRT，SRT 规范化。

function pad2(n) {
  return String(n).padStart(2, '0');
}

function normalizeTs(ts) {
  const m = String(ts || '')
    .trim()
    .match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})$/);
  if (!m) return null;
  const h = m[1] ? pad2(m[1]) : '00';
  return `${h}:${pad2(m[2])}:${m[3]},${m[4]}`;
}

function cleanCueText(text) {
  return text
    .replace(/<v\s+[^>]*>/gi, '')
    .replace(/<\/v>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\{\\[^}]+\}/g, '')
    .trim();
}

export function vttToSrt(vttText) {
  const lines = String(vttText || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let cur = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (cur.length) blocks.push(cur);
      cur = [];
    } else {
      cur.push(line);
    }
  }
  if (cur.length) blocks.push(cur);

  const cues = [];
  for (const block of blocks) {
    if (/^WEBVTT/i.test(block[0])) continue;
    if (/^(NOTE|STYLE|REGION)\b/i.test(block[0])) continue;
    let idx = block.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const timing = block[idx].split('-->');
    if (timing.length < 2) continue;
    const start = normalizeTs(timing[0]);
    const end = normalizeTs(timing[1].trim().split(/\s+/)[0]);
    if (!start || !end) continue;
    const text = cleanCueText(block.slice(idx + 1).join('\n'));
    if (!text) continue;
    cues.push({ start, end, text });
  }

  return cues
    .map((c, i) => `${i + 1}\n${c.start} --> ${c.end}\n${c.text}\n`)
    .join('\n');
}

export function normalizeSrt(srtText) {
  const text = String(srtText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  const blocks = text.split(/\n{2,}/);
  const out = [];
  let i = 0;
  for (const block of blocks) {
    const lines = block.split('\n');
    const timingLine = lines.find((l) => l.includes('-->'));
    if (!timingLine) continue;
    const [s, e] = timingLine.split('-->');
    const start = normalizeTs(String(s).trim());
    const end = normalizeTs(String(e).trim().split(/\s+/)[0]);
    if (!start || !end) continue;
    const body = lines.slice(lines.indexOf(timingLine) + 1).join('\n').trim();
    if (!body) continue;
    i += 1;
    out.push(`${i}\n${start} --> ${end}\n${body}\n`);
  }
  return out.join('\n');
}

export function toSrt(text, format) {
  if (format === 'srt' || /^\d+\s*\n\d{2}:\d{2}:\d{2},\d{3}\s*-->/m.test(String(text).slice(0, 200))) {
    const normalized = normalizeSrt(text);
    if (normalized) return normalized;
  }
  return vttToSrt(text);
}
