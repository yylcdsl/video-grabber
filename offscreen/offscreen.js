// offscreen 文档：接收分片流，用纯 JS mux 或 ffmpeg.wasm 做合并，产出 blob 并下载。

import { muxFmp4 } from '../core/fmp4mux.js';

const CH = 'vg';
const MAX_ACCUM_BYTES = Math.floor(1.2 * 1024 ** 3);

/** taskId -> { video?: TrackBuffer, audio?: TrackBuffer, bytes: number } */
const state = new Map();

// 取消支持：被取消的任务 id 进这个集合，之后所有写入/合并都直接丢弃。
// 同时把该任务在途的 fetch 全部 abort，取消才能"立刻"生效，而不是等整轮抓完。
const cancelled = new Set();
const inflight = new Map(); // taskId -> Set<AbortController>

// 单片超时。CDN 把连接挂住但永不出 FIN 的情况很常见，
// 没有超时就表现为"一直卡在抓取分片"，永远等不到 progress。
// 45s 足够慢速链路下一片几十 MB 的分片，又不至于让用户干等到失去耐心。
const FETCH_TIMEOUT_MS = 45000;
// 整任务停顿判定：多久没有任何新分片就自己收摊。
// 要大于「单片超时 × 重试次数」，否则会误杀正在重试的慢分片。
const STALL_LIMIT_MS = 150 * 1000;
// taskId -> 最近一次有分片落袋的时间
const lastActivity = new Map();

function isCancelled(taskId) {
  return cancelled.has(taskId);
}

function markCancel(taskId) {
  if (!taskId) return;
  cancelled.add(taskId);
  const set = inflight.get(taskId);
  if (set) {
    for (const ctrl of set) {
      try {
        ctrl.abort();
      } catch (e) {
        /* ignore */
      }
    }
    set.clear();
    inflight.delete(taskId);
  }
  cleanup(taskId);
  fileTasks.delete(taskId);
  lastActivity.delete(taskId);
}

function cancelError() {
  const e = new Error('已取消');
  e.cancelled = true;
  return e;
}

let ffmpeg = null;
let ffmpegLoading = null;
let currentTaskId = null;
let lastLogs = [];

function send(type, payload) {
  chrome.runtime.sendMessage({ ch: CH, type, payload }).catch(() => {});
}

function b64ToU8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getTaskState(taskId) {
  let s = state.get(taskId);
  if (!s) {
    s = { bytes: 0 };
    state.set(taskId, s);
  }
  return s;
}

function getTrack(taskId, track) {
  const s = getTaskState(taskId);
  if (!s[track]) {
    s[track] = { init: null, segments: new Map(), totalBytes: 0 };
  }
  return s[track];
}

function cleanup(taskId) {
  state.delete(taskId);
}

async function getFFmpeg() {
  if (ffmpeg && ffmpeg.loaded) return ffmpeg;
  if (ffmpegLoading) return ffmpegLoading;

  ffmpegLoading = (async () => {
    const { FFmpeg } = globalThis.FFmpegWASM || {};
    const inst = new FFmpeg();
    inst.on('progress', ({ progress }) => {
      if (currentTaskId && Number.isFinite(progress)) {
        send('vg:merge-progress', { taskId: currentTaskId, percent: Math.max(0, Math.min(100, Math.round(progress * 100))) });
      }
    });
    inst.on('log', ({ message }) => {
      lastLogs.push(message);
      if (lastLogs.length > 40) lastLogs.shift();
    });
    await inst.load({
      coreURL: chrome.runtime.getURL('public/ffmpeg/ffmpeg-core.js'),
      wasmURL: chrome.runtime.getURL('public/ffmpeg/ffmpeg-core.wasm')
    });
    ffmpeg = inst;
    return inst;
  })();

  try {
    return await ffmpegLoading;
  } catch (e) {
    ffmpegLoading = null;
    throw e;
  }
}

function assemble(taskId, track) {
  const tr = getTrack(taskId, track);
  const indexes = [...tr.segments.keys()].sort((a, b) => a - b);
  let total = tr.init ? tr.init.length : 0;
  for (const idx of indexes) {
    const seg = tr.segments.get(idx);
    for (const [, u8] of seg.parts) total += u8.length;
  }
  if (total === 0) throw new Error(`轨道 ${track} 没有数据`);

  const out = new Uint8Array(total);
  let off = 0;
  if (tr.init) {
    out.set(tr.init, 0);
    off += tr.init.length;
    tr.init = null;
  }
  for (const idx of indexes) {
    const seg = tr.segments.get(idx);
    const parts = [...seg.parts.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, u8] of parts) {
      out.set(u8, off);
      off += u8.length;
    }
    tr.segments.delete(idx);
  }
  return out;
}

/** 取出一整轨的 init 与分片（分片内的多个 part 合并成一个数组），供纯 JS mux 使用 */
function collectTrack(taskId, track) {
  const tr = getTrack(taskId, track);
  const indexes = [...tr.segments.keys()].sort((a, b) => a - b);
  const segments = indexes.map((idx) => {
    const parts = [...tr.segments.get(idx).parts.entries()].sort((a, b) => a[0] - b[0]).map(([, u8]) => u8);
    if (parts.length === 1) return parts[0];
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  });
  return { init: tr.init || null, segments };
}

function trackReady(taskId, track, expected) {  if (!expected) return true;
  const s = state.get(taskId);
  const tr = s && s[track];
  if (!tr) return expected === 0;
  return tr.segments.size >= expected;
}

async function waitForChunks(taskId, tracks) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const videoOk = !tracks || !tracks.video || trackReady(taskId, 'video', tracks.video.count);
    const audioOk = !tracks || !tracks.audio || trackReady(taskId, 'audio', tracks.audio.count);
    if (videoOk && audioOk) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('分片接收超时，可能有消息尚未到达');
}

async function mergeTask({ taskId, tracks, outputName }) {
  if (isCancelled(taskId)) {
    cleanup(taskId);
    return;
  }
  lastActivity.delete(taskId); // 进入合并阶段，不再按"抓片停滞"判定
  await waitForChunks(taskId, tracks);
  if (isCancelled(taskId)) {
    cleanup(taskId);
    return;
  }
  let muxError = null;

  // 免 ffmpeg 直拼：单轨 fMP4（init + 分片）按顺序拼起来本身就是合法 mp4，
  // 不用加载 wasm、不用 memfs 复制，几百 MB 也是秒级完成。
  if (!(tracks && tracks.audio) && tracks && tracks.video && tracks.video.hasInit) {
    try {
      const data = assemble(taskId, 'video');
      if (!data.length) throw new Error('没有视频数据');
      const blob = new Blob([data], { type: 'video/mp4' });
      const blobUrl = URL.createObjectURL(blob);
      let filename = String(outputName || 'video.mp4');
      if (!/\.mp4$/i.test(filename)) filename = filename.replace(/\.(webm|mkv|ts)$/i, '') + '.mp4';
      if (isCancelled(taskId)) {
        cleanup(taskId);
        return;
      }
      send('vg:merge-progress', { taskId, percent: 100 });
      send('vg:merge-done', { taskId, blobUrl, filename, size: data.length, mergedBy: 'js-splice' });
      setTimeout(() => {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch (e) {
          /* ignore */
        }
      }, 10 * 60 * 1000);
      cleanup(taskId);
      return;
    } catch (e) {
      // 拼接失败（例如分片不是标准 fMP4）时回退 ffmpeg
    }
  }

  // 两轨都是 fMP4（X/Twitter 这类音画分离）：纯 JS 合并，同样不加载 ffmpeg。
  // 内部会校验结构（mvex、单 trak、default-base-is-moof），不满足就 throw 回退下面。
  if (
    tracks &&
    tracks.video &&
    tracks.audio &&
    tracks.video.hasInit &&
    tracks.audio.hasInit &&
    (tracks.video.ext || 'mp4') === 'mp4' &&
    (tracks.audio.ext || 'mp4') === 'mp4'
  ) {
    try {
      const video = collectTrack(taskId, 'video');
      const audio = collectTrack(taskId, 'audio');
      const made = muxFmp4({ video, audio });
      const blobUrl = URL.createObjectURL(made.blob);
      let filename = String(outputName || 'video.mp4');
      if (!/\.mp4$/i.test(filename)) filename = filename.replace(/\.(webm|mkv|ts)$/i, '') + '.mp4';
      if (isCancelled(taskId)) {
        cleanup(taskId);
        return;
      }
      send('vg:merge-progress', { taskId, percent: 100 });
      send('vg:merge-done', { taskId, blobUrl, filename, size: made.size, mergedBy: 'js' });
      setTimeout(() => {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch (e) {
          /* ignore */
        }
      }, 10 * 60 * 1000);
      cleanup(taskId);
      return;
    } catch (e) {
      muxError = String((e && e.message) || e);
    }
  }

  const ff = await getFFmpeg();
  const files = [];
  let outName = 'out.mp4';
  let mime = 'video/mp4';

  try {
    currentTaskId = taskId;
    if (isCancelled(taskId)) {
      cleanup(taskId);
      return;
    }
    let vName = null;
    let aName = null;

    if (tracks && tracks.video) {
      vName = `v.${tracks.video.ext || 'ts'}`;
      await ff.writeFile(vName, assemble(taskId, 'video'));
      files.push(vName);
    }
    if (tracks && tracks.audio) {
      aName = `a.${tracks.audio.ext || 'mp4'}`;
      await ff.writeFile(aName, assemble(taskId, 'audio'));
      files.push(aName);
    }
    if (!vName) throw new Error('缺少视频轨道');

    // 不再加 +faststart：它会让 ffmpeg 把整个文件二次重写只为把 moov 挪到头部，
    // 几百 MB 的片子在 wasm 里多花十几秒甚至更久。下载到本地播放不需要它。
    const buildArgs = (output) =>
      aName
        ? ['-i', vName, '-i', aName, '-c', 'copy', '-map', '0:v:0', '-map', '1:a:0', output]
        : ['-i', vName, '-c', 'copy', output];

    const run = async (output) => {
      lastLogs = [];
      const code = await ff.exec(buildArgs(output));
      if (code !== 0) {
        const tail = lastLogs.filter(Boolean).slice(-6).join(' | ');
        throw new Error(`ffmpeg 退出码 ${code}${tail ? '：' + tail : ''}`);
      }
    };

    try {
      await run(outName);
    } catch (e1) {
      // 容器不支持时降级 mkv
      try {
        await ff.deleteFile(outName).catch(() => {});
      } catch (e) {
        /* ignore */
      }
      outName = 'out.mkv';
      mime = 'video/x-matroska';
      await run(outName);
    }

    const data = await ff.readFile(outName);
    const blob = new Blob([data], { type: mime });
    const blobUrl = URL.createObjectURL(blob);

    let filename = String(outputName || 'video.mp4');
    if (outName.endsWith('.mkv') && !filename.toLowerCase().endsWith('.mkv')) {
      filename = filename.replace(/\.(mp4|webm)$/i, '') + '.mkv';
    }

    if (isCancelled(taskId)) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch (e) {
        /* ignore */
      }
      return;
    }
    send('vg:merge-done', { taskId, blobUrl, filename, size: data.length, mergedBy: 'ffmpeg' });

    setTimeout(() => {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch (e) {
        /* ignore */
      }
    }, 10 * 60 * 1000);
  } catch (e) {
    if (isCancelled(taskId)) return; // 取消导致的失败不报错，状态已由 SW 置为 cancelled
    const base = String((e && e.message) || e);
    send('vg:merge-fail', {
      taskId,
      message: muxError ? `${base}（纯 JS 合并也没成功：${muxError}）` : base
    });
  } finally {
    currentTaskId = null;
    for (const f of files.concat([outName])) {
      try {
        await ff.deleteFile(f);
      } catch (e) {
        /* ignore */
      }
    }
    cleanup(taskId);
  }
}

// ---------- 扩展直连抓分片（通道 A） ----------
// offscreen 是扩展页面，带 host_permissions，fetch 不受页面 CORS 约束，也不需要页面 Cookie；
// 相比"页面取流 + base64 + 两次跨上下文转发"，这里少一整条中转链路。
// 先抓 init + 第一片作为探测：失败立刻返回，让 SW 退回页面取流，不浪费整轮时间。

// 并发是自适应的：起手 6 路，按实测吞吐往上探，最多 12 路。
// 抓分片是 IO 密集，CPU 空闲与否不能当信号（合并阶段 CPU 满、抓片阶段 CPU 闲是常态）；
// 唯一可信的信号是「单位时间抓回多少字节」，所以按吞吐做爬山，遇限流就回退。
const DIRECT_START_LANES = 6;
const DIRECT_MIN_LANES = 4;
const DIRECT_MAX_LANES = 12;
const keyCache = new Map();

async function fetchBytesDirect(url, taskId) {
  const ctrl = new AbortController();
  if (taskId) {
    if (isCancelled(taskId)) throw new Error('已取消');
    let set = inflight.get(taskId);
    if (!set) {
      set = new Set();
      inflight.set(taskId, set);
    }
    set.add(ctrl);
  }
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { credentials: 'omit', cache: 'no-store', signal: ctrl.signal });
    if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (!buf || !buf.byteLength) throw new Error('分片内容为空');
    return new Uint8Array(buf);
  } catch (e) {
    if (taskId && isCancelled(taskId)) throw new Error('已取消');
    if (e && e.name === 'AbortError') throw new Error(`分片请求超时（${Math.round(FETCH_TIMEOUT_MS / 1000)}s）`);
    throw e;
  } finally {
    clearTimeout(timer);
    if (taskId) {
      const set = inflight.get(taskId);
      if (set) {
        set.delete(ctrl);
        if (!set.size) inflight.delete(taskId);
      }
    }
  }
}

function hexToBytes(hex) {
  const h = String(hex || '').replace(/^0x/i, '').padEnd(32, '0').slice(0, 32);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function decryptDirect(bytes, key, taskId) {
  if (!key || !key.uri || String(key.method || '').toUpperCase() !== 'AES-128') return bytes;
  let kb = keyCache.get(key.uri);
  if (!kb) {
    kb = await fetchBytesDirect(key.uri, taskId);
    keyCache.set(key.uri, kb);
  }
  const ck = await crypto.subtle.importKey('raw', kb, { name: 'AES-CBC' }, false, ['decrypt']);
  const iv = hexToBytes(key.ivHex);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, ck, bytes));
}

function putSeg(taskId, trackName, index, u8) {
  if (isCancelled(taskId)) throw new Error('已取消');
  const s = getTaskState(taskId);
  s.bytes += u8.length;
  if (s.bytes > MAX_ACCUM_BYTES) throw new Error('累计体积超过 1.2GB 合并上限');
  const tr = getTrack(taskId, trackName);
  const idx = Number(index);
  if (idx === -1) {
    tr.init = u8;
  } else {
    let seg = tr.segments.get(idx);
    if (!seg) {
      seg = { parts: new Map() };
      tr.segments.set(idx, seg);
    }
    seg.parts.set(0, u8);
  }
  tr.totalBytes += u8.length;
  lastActivity.set(taskId, Date.now());
}

async function grabTrackDirect(taskId, name, track, startAt) {
  const total = (track.segments || []).length;
  let done = startAt > 0 ? startAt : 0;
  let cursor = startAt || 0;
  let stopped = false;
  let failed = null;
  let bytesDone = 0;

  lastActivity.set(taskId, Date.now());

  let lanes = Math.min(DIRECT_START_LANES, Math.max(total - cursor, 1));
  let active = 0;
  const running = new Set();

  // 吞吐采样窗口：每 400ms 结算一次，和上一次最优比
  let winStart = Date.now();
  let winBytes = 0;
  let bestSpeed = 0;
  let bestLanes = lanes;

  const adjust = () => {
    const dt = Date.now() - winStart;
    if (dt < 400 || !winBytes) return;
    const speed = winBytes / dt;
    winStart = Date.now();
    winBytes = 0;
    if (speed > bestSpeed * 1.1) {
      // 加了并发确实更快：记住这个水位，再往上探两级
      bestSpeed = speed;
      bestLanes = lanes;
      if (lanes < DIRECT_MAX_LANES) lanes = Math.min(DIRECT_MAX_LANES, lanes + 2);
    } else if (speed < bestSpeed * 0.85) {
      // 变慢了（多半是源站限流或浏览器连接排队）：退回已知最优水位
      lanes = Math.max(DIRECT_MIN_LANES, bestLanes);
    }
  };

  const fetchWithRetry = async (url, attempt) => {
    try {
      return await fetchBytesDirect(url, taskId);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (isCancelled(taskId)) throw e;
      if (attempt < 2 && /HTTP (429|500|502|503|504)|Failed to fetch|network|timeout|超时/i.test(msg)) {
        // 被限流/抖动了：先缩一半，再退避重试同一片
        lanes = Math.max(DIRECT_MIN_LANES, Math.floor(lanes / 2));
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        if (isCancelled(taskId)) throw new Error('已取消');
        return fetchWithRetry(url, attempt + 1);
      }
      throw e;
    }
  };

  const pump = () => {
    while (!stopped && !isCancelled(taskId) && active < lanes && cursor < total) {
      const i = cursor++;
      active += 1;
      const p = (async () => {
        const seg = track.segments[i];
        let bytes = await fetchWithRetry(seg.url, 0);
        bytes = await decryptDirect(bytes, seg.key, taskId);
        putSeg(taskId, name, seg.index != null ? seg.index : i, bytes);
        winBytes += bytes.length;
        bytesDone += bytes.length;
      })()
        .then(() => {
          done += 1;
          send('vg:progress', { taskId, track: name, done, total, bytes: bytesDone });
        })
        .catch((err) => {
          if (isCancelled(taskId)) {
            stopped = true;
            return;
          }
          // 清单总时长大于实际分片数时，尾片 404 视为正常结束
          if (/HTTP 404/.test(String((err && err.message) || err)) && i >= total - 1) {
            stopped = true;
            return;
          }
          failed = failed || err;
          stopped = true;
        })
        .finally(() => {
          active -= 1;
          running.delete(p);
        });
      running.add(p);
    }
  };

  pump();
  while (running.size) {
    await Promise.race(running);
    if (stopped || isCancelled(taskId)) break;
    adjust();
    pump();
  }
  if (running.size) await Promise.all(running);
  if (isCancelled(taskId)) throw cancelError();
  if (failed) throw failed;
  return Math.max(done, 0);
}

async function runDirectRest(taskId, tracks, filename) {
  const meta = {};
  try {
    const names = ['video', 'audio'].filter((n) => tracks[n] && tracks[n].segments && tracks[n].segments.length);
    const results = await Promise.all(
      names.map((n) => grabTrackDirect(taskId, n, tracks[n], n === 'video' ? 1 : 0))
    );
    for (let i = 0; i < names.length; i++) {
      const n = names[i];
      meta[n] = {
        ext: tracks[n].ext || 'mp4',
        hasInit: !!tracks[n].init,
        count: results[i]
      };
    }
    await mergeTask({ taskId, tracks: meta, outputName: filename });
  } catch (e) {
    // 取消是用户主动行为，不当作失败上报（状态已由 SW 置为 cancelled）
    if (isCancelled(taskId) || (e && e.cancelled)) {
      cleanup(taskId);
      return;
    }
    send('vg:merge-fail', { taskId, stage: 'fetch', message: String((e && e.message) || e) });
    cleanup(taskId);
  }
}

async function startDirectFetch({ taskId, tracks, filename }) {
  cleanup(taskId);
  cancelled.delete(taskId); // 新任务 id 不复用；清掉同名残留，避免刚创建就被判成已取消
  state.set(taskId, { bytes: 0 });
  lastActivity.set(taskId, Date.now());
  const video = tracks && tracks.video;
  if (!video || !video.segments || !video.segments.length) {
    return { ok: false, error: '没有可下载的视频分片' };
  }

  try {
    if (video.init && video.init.url) {
      putSeg(taskId, 'video', -1, await fetchBytesDirect(video.init.url, taskId));
    }
    // 音频轨的 init（EXT-X-MAP）也必须先写进去，否则拼出来的 a.mp4 没有 moov，ffmpeg 读不了
    const audioTrack = tracks && tracks.audio;
    if (audioTrack && audioTrack.init && audioTrack.init.url) {
      putSeg(taskId, 'audio', -1, await fetchBytesDirect(audioTrack.init.url, taskId));
    }
    const first = video.segments[0];
    putSeg(
      taskId,
      'video',
      first.index != null ? first.index : 0,
      await decryptDirect(await fetchBytesDirect(first.url, taskId), first.key, taskId)
    );
    send('vg:progress', { taskId, track: 'video', done: 1, total: video.segments.length, bytes: 0 });
  } catch (e) {
    // 取消要如实报给 SW，否则它会误以为直连不可用、退回页面取流再抓一遍
    const isCancel = isCancelled(taskId) || (e && e.cancelled);
    if (isCancel) {
      markCancel(taskId);
      return { ok: true, cancelled: true };
    }
    // 直连失败：只清缓存，不能把 taskId 记成"已取消"——SW 还要用同一个 taskId 走页面取流，
    // 记成已取消会让后续 vg:chunk 全部被丢弃。停滞计时保留，由页面分片来续命。
    cleanup(taskId);
    return { ok: false, error: String((e && e.message) || e) };
  }

  runDirectRest(taskId, tracks, filename);
  return { ok: true };
}

// ---------- 页面身份整文件下载 ----------
// 页面按 2MB 分块回传，这里只按 offset 收集，最后用 Blob 直接拼（不复制成一整个大数组）。

const fileTasks = new Map(); // taskId -> { chunks: [{offset, u8}], bytes }

function fileBegin(taskId) {
  fileTasks.set(taskId, { chunks: [], bytes: 0 });
  lastActivity.set(taskId, Date.now());
}

function fileChunk(taskId, offset, u8) {
  const st = fileTasks.get(taskId);
  if (!st) return { ok: false, error: '任务已结束' };
  st.chunks.push({ offset: Number(offset) || 0, u8 });
  st.bytes += u8.length;
  lastActivity.set(taskId, Date.now());
  if (st.bytes > MAX_ACCUM_BYTES) {
    fileTasks.delete(taskId);
    return { ok: false, error: '累计体积超过 1.2GB 上限' };
  }
  return { ok: true, bytes: st.bytes };
}

function fileFinish(taskId, filename, mime) {
  const st = fileTasks.get(taskId);
  if (!st || !st.chunks.length) {
    fileTasks.delete(taskId);
    return { ok: false, error: '没有收到任何数据' };
  }
  st.chunks.sort((a, b) => a.offset - b.offset);
  const blob = new Blob(
    st.chunks.map((c) => c.u8),
    { type: mime || 'video/mp4' }
  );
  const size = blob.size;
  const blobUrl = URL.createObjectURL(blob);
  fileTasks.delete(taskId);
  lastActivity.delete(taskId);
  setTimeout(() => {
    try {
      URL.revokeObjectURL(blobUrl);
    } catch (e) {
      /* ignore */
    }
  }, 10 * 60 * 1000);
  return { ok: true, blobUrl, filename, size, mime };
}

function downloadText({ filename, content }) {  const blob = new Blob([`\ufeff${content || ''}`], { type: 'application/x-subrip;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch (e) {
      /* ignore */
    }
  }, 60 * 1000);
  // offscreen 内没有 chrome.downloads，交回 SW 落盘
  return { ok: true, blobUrl: url, filename };
}

// ---------- 停滞自检 ----------
// 源站把连接挂住、或页面被后台节流不再转发分片时，没有超时就会永远停在"抓取分片"。
// 这里以"多久没有新分片落袋"为判据自己收摊，并明确告诉用户原因，而不是静默挂着。
setInterval(() => {
  const now = Date.now();
  for (const [taskId, at] of lastActivity) {
    if (isCancelled(taskId)) {
      lastActivity.delete(taskId);
      continue;
    }
    if (now - at < STALL_LIMIT_MS) continue;
    lastActivity.delete(taskId);
    markCancel(taskId);
    send('vg:merge-fail', {
      taskId,
      stage: 'fetch',
      message: `抓取停滞：${Math.round(STALL_LIMIT_MS / 1000)} 秒没有取回新分片，已中止（可重试或换清晰度）`
    });
  }
}, 5000);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.ch !== CH) return;
  const p = msg.payload || {};

  switch (msg.type) {
    case 'vg:chunk': {
      if (isCancelled(p.taskId)) {
        sendResponse({ ok: true });
        return false;
      }
      try {
        const s = getTaskState(p.taskId);
        const track = p.track === 'audio' ? 'audio' : 'video';
        const u8 = b64ToU8(p.b64 || '');
        s.bytes += u8.length;
        if (s.bytes > MAX_ACCUM_BYTES) {
          cleanup(p.taskId);
          send('vg:merge-fail', { taskId: p.taskId, stage: 'fetch', message: '累计体积超过 1.2GB 合并上限' });
          break;
        }
        const tr = getTrack(p.taskId, track);
        if (p.index === -1) {
          tr.init = u8;
        } else {
          let seg = tr.segments.get(p.index);
          if (!seg) {
            seg = { parts: new Map() };
            tr.segments.set(p.index, seg);
          }
          seg.parts.set(p.part || 0, u8);
        }
        tr.totalBytes += u8.length;
        lastActivity.set(p.taskId, Date.now());
      } catch (e) {
        cleanup(p.taskId);
        send('vg:merge-fail', { taskId: p.taskId, stage: 'fetch', message: `分片接收失败：${(e && e.message) || e}` });
      }
      sendResponse({ ok: true });
      return false;
    }

    case 'vg:fetch-tracks-direct': {
      startDirectFetch(p)
        .then((r) => sendResponse(r))
        .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true;
    }

    case 'vg:merge': {
      mergeTask(p);
      sendResponse({ ok: true });
      return false;
    }

    case 'vg:merge-cancel':
    case 'vg:cancel-task': {
      markCancel(p.taskId);
      if (ffmpeg && ffmpeg.loaded) {
        try {
          ffmpeg.terminate();
        } catch (e) {
          /* ignore */
        }
        ffmpeg = null;
        ffmpegLoading = null;
      }
      sendResponse({ ok: true });
      return false;
    }

    case 'vg:watch-task': {
      // SW 建完任务就报一次，这里开始计时：即便之后 SW 被回收，也能判定"抓片停滞"
      cancelled.delete(p.taskId);
      lastActivity.set(p.taskId, Date.now());
      sendResponse({ ok: true });
      return false;
    }

    case 'vg:warmup': {
      sendResponse({ ok: true });
      return false;
    }

    case 'vg:download-text': {
      sendResponse(downloadText(p));
      return false;
    }

    case 'vg:file-begin': {
      fileBegin(p.taskId);
      sendResponse({ ok: true });
      return false;
    }

    case 'vg:file-chunk': {
      const r = fileChunk(p.taskId, p.offset, b64ToU8(p.b64 || ''));
      sendResponse(r);
      return false;
    }

    case 'vg:file-finish': {
      (async () => {
        // 与 last chunk 抢跑时补等一下，避免落出一个残缺文件
        for (let i = 0; i < 8; i++) {
          const st = fileTasks.get(p.taskId);
          if (!st) break;
          const total = Number(p.total) || 0;
          if (!total || st.bytes >= total || total - st.bytes < 262144) break;
          await new Promise((r) => setTimeout(r, 300));
        }
        const r = fileFinish(p.taskId, p.filename, p.mime);
        if (r.ok) {
          send('vg:file-done', { taskId: p.taskId, blobUrl: r.blobUrl, filename: r.filename, size: r.size, mime: r.mime });
        } else {
          send('vg:file-fail', { taskId: p.taskId, message: r.error });
        }
        sendResponse(r);
      })();
      return true;
    }

    default:
      return false;
  }
});

