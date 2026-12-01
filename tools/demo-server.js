// 本地演示用 HTTP 服务：给「商店截图」准备一个干净、可重复的播放环境。
// 用法： node tools/demo-server.js     然后浏览器打开 http://127.0.0.1:8901
// 依赖： 本机装 ffmpeg（仅用于生成素材，不随扩展分发）。素材写在系统临时目录，不入库。
//
// 生成的东西：
//   sample.mp4            720p / 12s 直链视频（候选列表里的「下载」）
//   master.m3u8           三档清晰度的 fMP4 清单（1920/1280/854，24s，EXT-X-MAP）
//   v0..v2_seg%d.m4s      分片；播放与下载会被轻微限速，方便截到「下载中」的画面
//   sub.vtt               字幕候选

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const PORT = Number(process.env.VG_DEMO_PORT || 8901);
const DIR = path.join(os.tmpdir(), 'vgdemo');
// 分片限速：每片多等这么久，浏览器里下载 12 片大约 2 秒，够点开面板截图
const SEG_DELAY_MS = Number(process.env.VG_DEMO_DELAY || 160);

fs.mkdirSync(DIR, { recursive: true });

function has(bin) {
  try {
    execFileSync(bin, ['-version'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

// 演示画面：深蓝—青色的缓慢渐变（不是彩条测试图，截图里看着像正常视频）
function GRADIENT(size, dur) {
  return (
    'gradients=size=' + size + ':rate=30:duration=' + dur +
    ':nb_colors=4:c0=0x0d1b2a:c1=0x16496b:c2=0x0e7c7b:c3=0x101a26:seed=5:speed=0.012'
  );
}

function build() {
  const mp4 = path.join(DIR, 'sample.mp4');
  const master = path.join(DIR, 'master.m3u8');
  const vtt = path.join(DIR, 'sub.vtt');

  if (!fs.existsSync(vtt)) {
    fs.writeFileSync(
      vtt,
      'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n演示字幕：本地生成，用于验证字幕候选与下载\n\n' +
        '00:00:05.000 --> 00:00:09.000\n第二段字幕\n',
      'utf8'
    );
  }

  if (fs.existsSync(mp4) && fs.existsSync(master) && fs.existsSync(path.join(DIR, 'ts.m3u8'))) {
    console.log('素材已存在，跳过生成：', DIR);
    return;
  }
  if (!has('ffmpeg')) {
    console.error('未找到 ffmpeg：本机装了 ffmpeg 才能自动生成演示素材。');
    console.error('也可以把任意 mp4 放到 %s 并命名为 sample.mp4。', DIR);
    return;
  }

  if (!fs.existsSync(mp4)) {
    console.log('生成直链 mp4 ...');
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', GRADIENT('1280x720', 12),
      '-f', 'lavfi', '-i', 'sine=frequency=320:duration=12',
      '-c:v', 'libx264', '-preset', 'veryfast', '-g', '60', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart', mp4
    ]);
  }

  if (!fs.existsSync(master)) {
    console.log('生成三档清晰度的 fMP4 清单（1920/1280/854，各 24s）...');
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', GRADIENT('1920x1080', 24),
      '-f', 'lavfi', '-i', 'sine=frequency=320:duration=24',
      '-map', '0:v', '-map', '1:a', '-map', '0:v', '-map', '1:a', '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-g', '48', '-keyint_min', '48', '-sc_threshold', '0',
      '-filter:v:0', 'scale=1920:1080', '-filter:v:1', 'scale=1280:720', '-filter:v:2', 'scale=854:480',
      '-b:v:0', '2600k', '-b:v:1', '1300k', '-b:v:2', '650k',
      '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
      '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod',
      '-hls_segment_type', 'fmp4',
      '-hls_fmp4_init_filename', 'init_v%v.mp4',
      '-hls_segment_filename', path.join(DIR, 'v%v_seg%d.m4s'),
      '-master_pl_name', 'master.m3u8',
      '-var_stream_map', 'v:0,a:0,name:1080p v:1,a:1,name:720p v:2,a:2,name:480p',
      path.join(DIR, 'v%v.m3u8')
    ], { cwd: DIR });
  }
  const tsList = path.join(DIR, 'ts.m3u8');
  if (!fs.existsSync(tsList)) {
    // 老式 TS 清单：每片是独立 .ts、没有 EXT-X-MAP，正是"下载完是 ts"的那类流
    console.log('生成老式 TS 单档清单（1280x720，12s，2s 一片，无 EXT-X-MAP）...');
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', GRADIENT('1280x720', 12),
      '-f', 'lavfi', '-i', 'sine=frequency=340:duration=12',
      '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-g', '48', '-keyint_min', '48', '-sc_threshold', '0', '-b:v', '1300k',
      '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
      '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod',
      '-hls_segment_type', 'mpegts',
      '-hls_segment_filename', path.join(DIR, 'ts_seg%d.ts'),
      tsList
    ], { cwd: DIR });
  }
  console.log('素材就绪：', DIR);
}
build();

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>演示视频 · 本地媒体</title>
<style>
  body{margin:0;height:100vh;background:#0d1117;
       color:#e6edf3;font:16px/1.65 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  .app{display:flex;gap:28px;align-items:center;padding:28px 32px;height:100vh;box-sizing:border-box}
  .player{flex:0 0 38%;min-width:0}
  video{width:100%;border-radius:14px;background:#000;display:block;
        box-shadow:0 22px 56px rgba(0,0,0,.55)}
  .now{margin-top:14px;color:#8b98a6;font-size:14px}
  .side{flex:1 1 auto;min-width:0;padding-top:70px}
  .side h1{font-size:19px;margin:0 0 6px;font-weight:600}
  .side p{color:#95a2b0;font-size:14px;margin:0 0 18px}
  .kv{display:grid;gap:10px;font-size:13px;color:#8b98a6}
  .kv div{background:#161b22;border:1px solid #222b36;border-radius:9px;padding:10px 12px;
          overflow-wrap:anywhere;line-height:1.5}
  code{color:#9ecbff}
</style></head>
<body><div class="app">
  <div class="player">
    <video id="v" src="/media/sample.mp4" controls autoplay muted loop playsinline>
      <track kind="captions" src="/media/sub.vtt" srclang="zh" label="中文字幕" default />
    </video>
    <div class="now">演示素材 · 1280×720 · 12s（本机生成，不联网）</div>
  </div>
  <aside class="side">
    <h1>演示视频 · 本地媒体</h1>
    <p>本地生成的测试素材，用于验证嗅探、解析与下载流程。</p>
    <div class="kv">
      <div>直链 MP4<br /><code>http://127.0.0.1:${PORT}/media/sample.mp4</code></div>
      <div>三档 HLS（1080 / 720 / 480）<br /><code>http://127.0.0.1:${PORT}/media/master.m3u8</code></div>
      <div>字幕<br /><code>http://127.0.0.1:${PORT}/media/sub.vtt</code></div>
    </div>
  </aside>
</div>
<script>
  // 页面数据里放清单的绝对地址：命中 page-data 识别路径（候选列表会出现 M3U8）
  window.__demoHls = "http://127.0.0.1:${PORT}/media/master.m3u8";
  // 字幕轨保留在 DOM 里（候选识别要用），但别把字幕烧在画面中间影响截图
  try {
    const tr = document.querySelector('#v track');
    if (tr && tr.track) tr.track.mode = 'hidden';
  } catch (e) {}
</script>
</body></html>`;

const MIME = {
  '.mp4': 'video/mp4',
  '.m4s': 'video/iso.segment',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.vtt': 'text/vtt; charset=utf-8',
  '.html': 'text/html; charset=utf-8'
};

function serveFile(req, res, file, ext) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const type = MIME[ext] || 'application/octet-stream';

    const send = () => {
      const range = req.headers.range;
      if (range && /^bytes=/.test(range)) {
        const m = range.match(/^bytes=(\d*)-(\d*)$/);
        const start = m && m[1] ? Number(m[1]) : 0;
        const end = m && m[2] ? Number(m[2]) : st.size - 1;
        if (start >= st.size) {
          res.writeHead(416, { 'content-range': `bytes */${st.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'content-type': type,
          'content-range': `bytes ${start}-${end}/${st.size}`,
          'accept-ranges': 'bytes',
          'content-length': end - start + 1
        });
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        'content-type': type,
        'accept-ranges': 'bytes',
        'content-length': st.size,
        'cache-control': 'no-store'
      });
      fs.createReadStream(file).pipe(res);
    };

    // 只给分片加延迟，清单和 mp4 立即返回（避免播放起不来）
    if (ext === '.m4s' && SEG_DELAY_MS > 0) setTimeout(send, SEG_DELAY_MS);
    else send();
  });
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = decodeURIComponent(url.pathname);
    if (p === '/' || p === '/index.html') {
      // ?ts=1 时页面只出现老式 TS 清单，用来验证"TS 转封装成 mp4"这条路径
      let page = PAGE;
      if (url.searchParams.get('ts')) {
        page = page
          .split(`http://127.0.0.1:${PORT}/media/master.m3u8`)
          .join(`http://127.0.0.1:${PORT}/media/ts.m3u8`)
          .split('三档 HLS（1080 / 720 / 480）')
          .join('老式 TS 单档（720）');
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(page);
      return;
    }
    if (p.startsWith('/media/')) {
      const name = path.basename(p);
      serveFile(req, res, path.join(DIR, name), path.extname(name).toLowerCase());
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`\n演示页已启动： http://127.0.0.1:${PORT}`);
    console.log('流程：加载已解压的扩展 → 打开本页（视频自动播放）→ 点扩展图标 → 截图。');
    console.log('按 Ctrl+C 停止。\n');
  });
