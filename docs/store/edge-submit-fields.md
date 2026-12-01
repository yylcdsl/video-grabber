# Edge / Chrome 上架填表（可直接复制）

上传包：`dist/video-grabber-0.2.5.zip`（91 KB / 30 条目 / manifest 在包根）
隐私政策：`https://yylcdsl.github.io/video-grabber/`（英文 `/en.html`）

---

## 一、基本信息

| 字段 | 填什么 |
|---|---|
| 显示名称 | `通用视频嗅探下载器` |
| 英文名称（可选） | `Video Grabber` |
| 类别 / Category | `Productivity`（Chrome 选 `Productivity` → 子类 `Tools`） |
| 语言 | 中文（简体）、English |
| 官网 / Website | `https://github.com/yylcdsl/video-grabber` |
| 支持邮箱 | `yylcdsl@163.com` |
| 隐私政策 URL | `https://yylcdsl.github.io/video-grabber/` |

## 二、简短描述（≤132 字符，两平台都用这一段）

```
识别页面里的视频流地址，支持直链下载、HLS/DASH 清晰度选择与本地合并，全程不上传数据。
```

```
Sniff video URLs on any page, download direct links, pick HLS/DASH qualities, and merge locally — nothing uploaded.
```

## 三、详细描述（中文）

```
一个站点无关的视频嗅探与下载工具：不依赖站点名单，靠只读观察网络请求与页面数据来发现媒体地址。

【能做什么】
· 识别直链 mp4 / webm / mov / mkv / ts，以及 HLS（m3u8）、DASH（mpd）清单与 vtt / srt 字幕
· HLS / DASH 可先「解析」，选择清晰度后下载；默认最高且不超过 1080p
· 分片流在本机合并：结构规范的 fMP4 直拼或纯 JS 重封装为 mp4；老式 TS 分片在本机转封装为 mp4（内置纯 JS 实现，仅 H.264 可用，HEVC 等情形保留 .ts）
· 候选卡片直接预览，不必先下载；下载中可查看分片进度、随时取消
· 任务面板支持取消、清除与一键全部清除；抓取停滞会自动收尾，不会永久卡住

【怎么用】
1. 在任意播放视频的页面点工具栏图标
2. 弹窗列出候选：MP4 / WEBM 直接「下载」，M3U8 / MPD 点「解析」选清晰度
3. 进度在弹窗底部与任务面板查看

【边界】
· 不处理 DRM（Widevine / PlayReady / FairPlay / CENC），检测到即拒绝，不提供解密
· 不支持无结束标记的直播流
· 不绕过登录、付费墙或地区限制
· 请仅下载你有权保存的内容，并遵守来源站点的条款
```

## 四、详细描述（English）

```
A site-agnostic video sniffer and downloader. It keeps no site allow-list: it discovers media by observing network requests and page data read-only.

WHAT IT DOES
· Detects direct mp4 / webm / mov / mkv / ts links, HLS (m3u8) and DASH (mpd) manifests, and vtt / srt subtitles
· Resolve HLS/DASH first, pick a quality (defaults to the best up to 1080p), then download
· Segments are merged locally: standards-compliant fMP4 is spliced or repackaged to mp4 with pure JS; legacy TS segments are remuxed to mp4 in the browser (pure JS, H.264 only; kept as .ts when the source is not H.264)
· Preview candidates before downloading; watch per-segment progress and cancel at any time
· Task panel supports cancel, clear, and clear-all; stalled fetches self-terminate instead of hanging

HOW TO USE
1. Play a video on any page, then click the toolbar icon
2. The popup lists candidates: download MP4 / WEBM directly, or resolve M3U8 / MPD to pick a quality
3. Progress appears in the popup and the task panel

LIMITS
· No DRM (Widevine / PlayReady / FairPlay / CENC) — refused outright, no decryption is provided
· Live streams without an ENDLIST marker are not supported
· No bypassing of logins, paywalls, or region locks
· Only download content you are entitled to save, and respect the source site's terms
```

## 五、截图（3 张，1280×800，直角无留白）

素材来源：本机跑 `node tools/demo-server.js` → 浏览器打开 `http://127.0.0.1:8901`（页面自动播放一段 1280×720 的演示视频，并额外暴露一条 HLS 清单地址）。

| # | 截什么 | 画面要点 |
|---|---|---|
| 1 | 弹窗候选列表 | 至少出现 MP4 与 M3U8 两种候选卡片，工具栏角标有数字 |
| 2 | 解析页（清晰度选择） | 顶部总时长、每档分辨率与分片数、「开始下载」按钮 |
| 3 | 任务进行中 | 进度条 + `视频 12/45 片 · 共 3.1MB` 这类明细 |

裁法：`Win + Shift + S` 框选弹窗矩形 → 缩放到 1280×800，不要留黑边、不要带浏览器标题栏以外的大片空白。

尺寸归一：区域框不准时，用 `pwsh tools/shot-fit.ps1 -In .\shot1.png -Out .\store-1.png`（等比缩放 + 居中 + 与界面同色的留白，输出精确 1280×800）。

想要更干净的界面图：在标签页里直接打开 `chrome-extension://<扩展ID>/popup.html`（ID 见 `chrome://extensions`），弹窗 UI 会以页面形式铺开，截图后再归一；比截工具栏弹窗更容易凑满 1280×800。

## 六、认证备注（Notes for certification，两平台通用）

```
This extension has no account system and requires no login. It works on any page that plays media over regular HTTP.

To test:
1. Open any page that plays a video (a plain HTML5 <video> page works; there is also a local demo described below).
2. Click the toolbar icon: discovered candidates are listed with an MP4 / M3U8 / MPD badge.
3. For MP4, press Download — the file is saved to the Downloads folder via chrome.downloads.
4. For M3U8, press Resolve, pick a quality, press Start — segments are fetched by the extension and merged locally in an offscreen document, then saved.

Notes:
· Merging is pure JavaScript: fMP4 is byte-concatenated or repacked, legacy TS is remuxed to mp4 in-process by a locally bundled Apache-2.0 library (mux.js, JS only, no remote loading). The package contains no third-party binaries or wasm, and no remote URLs; the CSP is script-src 'self', so no external script can be loaded or evaluated.
· webRequest is used read-only: request URLs and response headers are observed to identify media. No request is modified, blocked, or redirected.
· Content requiring DRM (Widevine / PlayReady / FairPlay / CENC) is refused with a message; no decryption is implemented.
· YouTube and its media hosts are blocked by design.
· No analytics, no telemetry, no server: everything runs on the user's device.
```

## 七、权限理由（Chrome「权限理由」栏，逐项粘贴）

| 权限 | 理由（直接粘） |
|---|---|
| `storage` | 保存当前页面发现的媒体候选（storage.session）与下载任务记录（storage.local），全部在本机，不上传。 |
| `downloads` | 用户点击下载后，把成品文件写入系统下载目录。 |
| `offscreen` | MV3 的 Service Worker 没有 DOM 与 Blob URL，分片合并在离屏文档中完成。 |
| `scripting` | 扩展重载后，向已打开的标签页补齐注入嗅探脚本，否则旧页面无法识别媒体。 |
| `webRequest` | 只读观察请求 URL 与响应头（content-type）以识别媒体地址；不修改、不拦截、不重定向任何请求。 |
| `<all_urls>` / host permissions | 媒体地址可能出现在任意站点与任意内嵌播放器帧中，识别层不维护站点名单，因此需要覆盖所有站点；仅读取页面已有的媒体地址，不上报页面内容。 |

## 八、单一用途声明（Chrome「Single purpose」）

```
发现并下载当前页面正在播放的媒体，必要时在本机把分片合并成一个可播放文件——这是本扩展唯一的功能。
```

## 九、提交顺序

1. Edge Add-ons 先提（免费、审核快、无 Blue Zinc 类条款）；审核期 1~5 个工作日。
2. 拿到在架状态后提 Chrome（需已注册的 5 美元开发者账号 + 身份验证）。
3. 两边都填同一个隐私政策 URL；Edge 的「Notes for certification」用第六节原文。
