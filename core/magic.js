// 按字节内容判定媒体类型（站点无关）。
// 用途：URL 没有扩展名、或服务端只给 application/octet-stream 时，靠文件头定性。

import { kindFromContentType } from './detect.js';

function ascii(u8, start, len) {
  let s = '';
  for (let i = start; i < start + len && i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return s;
}

function headText(u8, len) {
  return ascii(u8, 0, Math.min(len || 512, u8.length));
}

/**
 * @param {Uint8Array} buf 文件头字节（建议 ≥ 2KB，TS 需要看到 188 字节间隔）
 * @param {string} contentType 响应头里的 content-type（可空）
 * @returns {'mp4'|'webm'|'mkv'|'mov'|'ts'|'m4s'|'m3u8'|'mpd'|'vtt'|'unknown'}
 */
export function kindFromMagic(buf, contentType = '') {
  const ctKind = kindFromContentType(contentType);
  if (ctKind !== 'unknown') return ctKind;

  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
  if (!u8.length) return 'unknown';

  const text = headText(u8, 2048);
  const lower = text.toLowerCase();

  // 文本类清单：HLS / DASH / 字幕
  if (/^\uFEFF?#extm3u/.test(lower.replace(/^\s+/, ''))) return 'm3u8';
  if (/<mpd[\s>]/.test(lower)) return 'mpd';
  if (/^webvtt/.test(lower.replace(/^\s+/, ''))) return 'vtt';

  // ISO BMFF：ftyp / styp / moof / moov / sidx / mdat 出现在前 8 字节
  for (const box of ['ftyp', 'styp', 'moof', 'moov', 'sidx', 'mdat']) {
    if (ascii(u8, 4, 4) === box) {
      if (box === 'ftyp') {
        const brand = ascii(u8, 8, 4);
        if (/^qt/i.test(brand)) return 'mov';
        return 'mp4';
      }
      // 分片容器本身不是完整视频，按分片处理
      return box === 'moof' || box === 'styp' || box === 'sidx' ? 'm4s' : 'mp4';
    }
  }

  // WebM / Matroska：EBML 头 + DocType
  if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) {
    if (/webm/.test(lower)) return 'webm';
    return 'mkv';
  }

  // MPEG-TS：同步字节 0x47，且能对上 188/192 间隔
  if (u8[0] === 0x47) {
    if (u8.length < 189 || u8[188] === 0x47) return 'ts';
  }
  if (u8.length >= 192 * 2 && u8[0] === 0x47 && u8[188] === 0x47 && u8[376] === 0x47) return 'ts';

  return 'unknown';
}

// 哪些类型值得当作"视频候选"展示
export const SNIFF_TARGETS = new Set(['mp4', 'webm', 'mov', 'mkv', 'ts', 'm3u8', 'mpd', 'vtt']);
