// 抓取计划：把统一清单转成可执行的下载计划，并给出合并可行性判定。

import { fmtBytes } from './util.js';

export const MERGE_LIMIT_BYTES = Math.floor(1.5 * 1024 ** 3); // 本地合并的内存上限（原为 ffmpeg.wasm 的保守值）
export const MAX_MERGE_HEIGHT = 1080; // 合并上限按「短边」计：竖屏 1080x1924 仍属 1080p

function shortEdge(v) {
  const w = Number(v && v.width) || 0;
  const h = Number(v && v.height) || 0;
  return w && h ? Math.min(w, h) : h;
}

function qualityText(v) {
  if (v && v.width && v.height) return `${v.width}x${v.height}`;
  const e = shortEdge(v);
  return e ? `${e}p` : '';
}

function trackOf(segments, init, ext) {
  if (!segments || !segments.length) return null;
  return { segments, init: init || null, ext: 'mp4' }; // 无 init 的 TS 分片也会在 offscreen 里转封装成 mp4，失败才退回 .ts
}

export function planFetch(manifest, variant) {
  if (!variant) throw new Error('未选择清晰度');
  if (manifest?.isLive) throw new Error('直播流（无结束标记）暂不支持下载');
  if (manifest?.drm) throw new Error('检测到 DRM 内容，暂不支持');

  const videoSegments = variant.videoSegments || variant.segments;
  const video = trackOf(videoSegments, variant.initSegment, 'ts');
  if (!video) throw new Error('该清晰度没有可用分片');

  const audio = variant.audioSegments
    ? trackOf(variant.audioSegments, variant.audioInitSegment, 'mp4')
    : null;

  const estimated =
    Number(variant.estimatedBytes) ||
    (variant.bandwidth && variant.duration ? Math.floor((variant.bandwidth * variant.duration) / 8) : 0);

  const reasons = [];
  const edge = shortEdge(variant);
  if (edge && edge > MAX_MERGE_HEIGHT) {
    reasons.push(`清晰度 ${qualityText(variant)} 短边 ${edge} 超过合并上限 ${MAX_MERGE_HEIGHT}p`);
  }
  if (estimated && estimated > MERGE_LIMIT_BYTES) {
    reasons.push(`预估体积 ${fmtBytes(estimated)} 超过合并上限 ${fmtBytes(MERGE_LIMIT_BYTES)}`);
  }

  return {
    variantId: variant.id,
    height: variant.height || 0,
    estimatedBytes: estimated,
    mergeAllowed: reasons.length === 0,
    reason: reasons.join('；'),
    tracks: { video, audio }
  };
}

