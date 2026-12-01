// 本地演示用 HTTP 服务：给「商店截图」准备一个干净、可重复的播放环境。
// 用法： node tools/demo-server.js     然后浏览器打开 http://127.0.0.1:8901
// 依赖： 本机装 ffmpeg（仅用于生成素材，不随扩展分发）。素材写在系统临时目录，不入库。

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const PORT = Number(process.env.VG_DEMO_PORT || 8901);
const DIR = path.join(os.tmpdir(), 'vgdemo');
fs.mkdirSync(DIR, { recursive: true });

function has(bin) {
  try {
    execFileSync(bin, ['-version'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function build() {
  const mp4 = path.join(DIR, 'sample.mp4');
  const playlist = path.join(DIR, 'hls.m3u8');
  if (fs.existsSync(mp4) && fs.existsSync(playlist)) {
    console.log('素材已存在，跳过生成：', DIR);
    return;
  }
  if (!has('ffmpeg')) {
    console.error('未找到 ffmpeg：本机装了 ffmpeg 才能自动生成演示素材。');
    console.error('也可以把任意 mp4 放到 %s 并命名为 sample.mp4。', DIR);
    return;
  }
  const base = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=12',
    '-f', 'lavfi', '-i', 'sine=frequency=320:duration=12',
    '-c:v', 'libx264', '-preset', 'veryfast', '-g', '60', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k'
  ];
  console.log('生成演示 mp4 ...');
  execFileSync('ffmpeg', [...base, '-movflags', '+faststart', mp4]);
  console.log('生成演示 HLS（TS 分片）...');
  execFileSync('ffmpeg', [
    ...base, '-f', 'hls', '-hls_time', '3', '-hls_list_size', '0',
    '-hls_segment_filename', path.join(DIR, 'seg%d.ts'), playlist
  ]);
  console.log('素材就绪：', DIR);
}
build();

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>演示页 · 本地媒体</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;
       background:#101418;color:#e6edf3;font:16px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  .wrap{width:min(90vw,1080px)}
  video{width:100%;border-radius:12px;background:#000;display:block}
  .meta{margin-top:14px;color:#93a1b0;font-size:14px;display:flex;gap:18px;flex-wrap:wrap}
  code{color:#9ecbff}
</style></head>
<body><div class="wrap">
  <video id="v" src="/media/sample.mp4" controls autoplay muted loop playsinline></video>
  <div class="meta">
    <span>演示素材 1280×720 / 12s（本地生成）</span>
    <span>直链：<code>/media/sample.mp4</code></span>
    <span>HLS：<code>/media/hls.m3u8</code></span>
  </div>
</div>
<script>
  // 页面数据里放一条清单地址，用来验证 page-data 识别路径（截图时列表里会出现 M3U8 候选）
  window.__demoHls = "/media/hls.m3u8";
</script>
</body></html>`;

const MIME = {
  '.mp4': 'video/mp4',
  '.m4s': 'video/iso.segment',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.html': 'text/html; charset=utf-8'
};

function serveFile(res, file, ext) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const type = MIME[ext] || 'application/octet-stream';
    const range = res.req.headers.range;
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
  });
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = decodeURIComponent(url.pathname);
    if (p === '/' || p === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(PAGE);
      return;
    }
    if (p.startsWith('/media/')) {
      const name = path.basename(p);
      const file = path.join(DIR, name);
      serveFile(res, file, path.extname(name).toLowerCase());
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`\n演示页已启动： http://127.0.0.1:${PORT}`);
    console.log('流程：加载已解压的扩展 → 打开本页（视频会自动播放）→ 点扩展图标 → 截图。');
    console.log('按 Ctrl+C 停止。\n');
  });
