// 音画分离 fMP4 的纯 JS 合并（不加载任何 wasm）
//
// 适用条件：两轨都是 fragmented MP4 —— 各有 init（moov + mvex + 一个 trak）和
// moof/mdat 分片。做法是把两个 moov 的 trak 改成 track_ID 1 / 2 合进一个新 moov，
// 重建 mvex（两个 trex），再把分片按 tfdt 时间交错追加。
//
// 只要结构不符合预期就抛错，由调用方给出明确提示 —— 这里不做"尽力而为"的猜测，
// 半对的文件比慢更糟。
//
// 关键前提：分片里 trun 的 data offset 必须是相对 moof 起点（default-base-is-moof，
// tfhd flag 0x020000）。标准 HLS fMP4 / CMAF 输出的分片都满足这个前提；
// 不满足的（base_data_offset 绝对偏移、依赖上一片段结束位置）重排后会错位，直接抛错。

const LIMIT_DEFAULT = Math.floor(1.5 * 1024 ** 3); // 纯 JS 合并的内存水位（原先 600MB 是为 ffmpeg.wasm 让路）

function u32(a, o) {
  return ((a[o] << 24) | (a[o + 1] << 16) | (a[o + 2] << 8) | a[o + 3]) >>> 0;
}

function u64(a, o) {
  return u32(a, o) * 4294967296 + u32(a, o + 4);
}

function fourcc(a, o) {
  return String.fromCharCode(a[o], a[o + 1], a[o + 2], a[o + 3]);
}

function writeU32(a, o, v) {
  a[o] = (v >>> 24) & 0xff;
  a[o + 1] = (v >>> 16) & 0xff;
  a[o + 2] = (v >>> 8) & 0xff;
  a[o + 3] = v & 0xff;
}

function patchU32(a, o, v) {
  writeU32(a, o, v >>> 0);
}

function listBoxes(a, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = u32(a, p);
    const type = fourcc(a, p + 4);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = u64(a, p + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < hdr || p + size > end) throw new Error(`box ${type} 长度异常（${size}）`);
    out.push({ type, start: p, end: p + size, hdr });
    p += size;
  }
  return out;
}

function children(a, box) {
  return listBoxes(a, box.start + box.hdr, box.end);
}

function findChild(a, box, type) {
  return children(a, box).find((b) => b.type === type) || null;
}

function findChildren(a, box, type) {
  return children(a, box).filter((b) => b.type === type);
}

function makeBox(type, ...parts) {
  let len = 8;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  writeU32(out, 0, len);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  let off = 8;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** 从 init 里取出这轨需要的 box 和 track_ID 的绝对偏移 */
function parseInit(init) {
  const top = listBoxes(init, 0, init.length);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) throw new Error('init 里没有 moov');
  const mvhd = findChild(init, moov, 'mvhd');
  if (!mvhd) throw new Error('moov 里没有 mvhd');
  const mvex = findChild(init, moov, 'mvex');
  if (!mvex) throw new Error('moov 里没有 mvex，不是分片 mp4');
  const traks = findChildren(init, moov, 'trak');
  if (traks.length !== 1) throw new Error(`init 里有 ${traks.length} 个 trak，不是单轨文件`);
  const trak = traks[0];

  const tkhd = findChild(init, trak, 'tkhd');
  if (!tkhd) throw new Error('trak 里没有 tkhd');
  const tkhdVer = init[tkhd.start + tkhd.hdr];
  const trakTrackIdAt = tkhd.start + tkhd.hdr + (tkhdVer === 1 ? 20 : 12);

  const mdia = findChild(init, trak, 'mdia');
  if (!mdia) throw new Error('trak 里没有 mdia');
  const hdlr = findChild(init, mdia, 'hdlr');
  const handler = hdlr ? fourcc(init, hdlr.start + hdlr.hdr + 8) : '';
  const kind = handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : '';

  const trex = findChild(init, mvex, 'trex');
  if (!trex) throw new Error('mvex 里没有 trex');

  return {
    ftyp: top.find((b) => b.type === 'ftyp') || null,
    mvhd,
    trak,
    trakTrackIdAt,
    trakTrackId: u32(init, trakTrackIdAt),
    trex,
    trexTrackIdAt: trex.start + trex.hdr + 4,
    kind
  };
}

function ftypFallback() {
  const body = new Uint8Array(20);
  writeU32(body, 0, 0x69736f6d); // isom
  writeU32(body, 4, 0x200);
  const brands = ['isom', 'iso2', 'avc1', 'mp41'];
  brands.forEach((b, i) => {
    body[8 + i * 4] = b.charCodeAt(0);
    body[9 + i * 4] = b.charCodeAt(1);
    body[10 + i * 4] = b.charCodeAt(2);
    body[11 + i * 4] = b.charCodeAt(3);
  });
  return makeBox('ftyp', body);
}

function sliceBox(a, box, patchAt, value) {
  const out = a.slice(box.start, box.end);
  if (patchAt != null) patchU32(out, patchAt - box.start, value);
  return out;
}

/**
 * 处理一个分片：校验偏移前提、把 track_ID 就地改成新值、裁掉 moof/mdat 之外的 box。
 * 就地改是因为这些字节随后只会被 Blob 引用，不会再读。
 */
function prepareSegment(seg, newTrackId) {
  const top = listBoxes(seg, 0, seg.length);
  const moof = top.find((b) => b.type === 'moof');
  const mdat = top.find((b) => b.type === 'mdat');
  if (!moof || !mdat) throw new Error('分片缺少 moof 或 mdat');
  if (mdat.start !== moof.end) throw new Error('moof 与 mdat 不相邻，结构不支持');

  let decodeTime = null;
  for (const traf of findChildren(seg, moof, 'traf')) {
    const tfhd = findChild(seg, traf, 'tfhd');
    if (!tfhd) throw new Error('traf 里没有 tfhd');
    const tfFlags = u32(seg, tfhd.start + tfhd.hdr);
    if ((tfFlags & 0x020000) === 0) {
      throw new Error('分片未使用 default-base-is-moof，重排后会错位');
    }
    patchU32(seg, tfhd.start + tfhd.hdr + 4, newTrackId);

    const tfdt = findChild(seg, traf, 'tfdt');
    if (tfdt) {
      const v = seg[tfdt.start + tfdt.hdr];
      decodeTime = v === 1 ? u64(seg, tfdt.start + tfdt.hdr + 4) : u32(seg, tfdt.start + tfdt.hdr + 4);
    }
  }

  // 分片通常是 moof 开头、mdat 结尾，这时不复制，直接引用原数组
  const trimmed = moof.start !== 0 || mdat.end !== seg.length;
  return { bytes: trimmed ? seg.slice(moof.start, mdat.end) : seg, t: decodeTime };
}

/**
 * @param {{video:{init:Uint8Array,segments:Uint8Array[]}, audio:{init:Uint8Array,segments:Uint8Array[]}, limit?:number}} p
 * @returns {{blob:Blob, size:number}}
 */
export function muxFmp4(p) {
  const video = p.video;
  const audio = p.audio;
  if (!video || !video.init || !video.segments || !video.segments.length) throw new Error('没有视频轨数据');
  if (!audio || !audio.init || !audio.segments || !audio.segments.length) throw new Error('没有音频轨数据');

  const limit = p.limit || LIMIT_DEFAULT;
  let total = 0;
  for (const s of video.segments) total += s.length;
  for (const s of audio.segments) total += s.length;
  if (total > limit) throw new Error(`体积 ${Math.round(total / 1024 / 1024)}MB 超过纯 JS 合并阈值`);

  const v = parseInit(video.init);
  const a = parseInit(audio.init);
  if (v.kind !== 'video') throw new Error('视频轨 init 的 handler 不是 vide');
  if (a.kind !== 'audio') throw new Error('音频轨 init 的 handler 不是 soun');

  const vTrak = sliceBox(video.init, v.trak, v.trakTrackIdAt, 1);
  const aTrak = sliceBox(audio.init, a.trak, a.trakTrackIdAt, 2);
  const trex1 = sliceBox(video.init, v.trex, v.trexTrackIdAt, 1);
  const trex2 = sliceBox(audio.init, a.trex, a.trexTrackIdAt, 2);
  const mvhd = video.init.slice(v.mvhd.start, v.mvhd.end);
  const moov = makeBox('moov', mvhd, vTrak, aTrak, makeBox('mvex', trex1, trex2));
  const ftyp = v.ftyp ? video.init.slice(v.ftyp.start, v.ftyp.end) : ftypFallback();

  const vSegs = video.segments.map((s) => prepareSegment(s, 1));
  const aSegs = audio.segments.map((s) => prepareSegment(s, 2));

  // 按 tfdt 交错：能拿到时间就排，拿不到就视频在前（播放器按时间戳解复用，顺序不影响正确性）
  let ordered;
  if (vSegs.every((s) => s.t != null) && aSegs.every((s) => s.t != null)) {
    ordered = vSegs.concat(aSegs).sort((x, y) => x.t - y.t);
  } else {
    ordered = vSegs.concat(aSegs);
  }

  const parts = [ftyp, moov];
  for (const s of ordered) parts.push(s.bytes);
  const blob = new Blob(parts, { type: 'video/mp4' });
  return { blob, size: blob.size };
}


