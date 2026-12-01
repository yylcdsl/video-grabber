# 商店评论文案（可直接粘贴）

两个平台上架用的是同一份 zip、同一套说法，字段名略有差别，按标签取用。

---

## 1. 名称

- Chrome「名称」：`通用视频嗅探下载器`（≤75 字符，已合规）
- Edge 名称自动取 `manifest.json` 的 `name`，不用另填

---

## 2. Chrome「简短说明」（≤132 字符）

```
嗅探页面里的直链、HLS、DASH 视频与字幕，选清晰度下载，分片在本机合并，不上传任何数据。
```

---

## 3. 详细说明（Chrome / Edge 通用，中文）

```
通用视频嗅探下载器会识别当前页面正在播放的媒体地址，把视频和字幕后缀列出来供你选择下载。

【能做什么】
· 直链：mp4 / webm / mov / mkv / ts，点一下即可下载
· 分片流：HLS（m3u8）与 DASH（mpd），自动解析清单，列出各档分辨率与时长，支持选择清晰度
· 字幕：页面内嵌 track、网络 vtt / srt、HLS 内嵌字幕，统一另存为 srt
· 预览：候选卡片内可直接播放，先确认是不是你要的那条再下载
· 合并：分片下载完成后在本机拼成完整文件。结构合规的 fMP4 走纯 JS 拼接 / 重封装；老式 TS 分片在本机转封装为 mp4（内置纯 JS 实现，H.264 可用；源不是 H.264 时保留 `.ts`）

【怎么用】
1. 打开网页并播放视频，工具栏图标的角标会显示嗅探到的候选数量
2. 点图标 → 选一条候选 → 直链直接"下载"，m3u8/mpd 先"解析"再选清晰度
3. 进度在弹窗底部和"任务"面板里查看，完成后文件落在浏览器的下载目录

【边界（请先读完再装）】
· 只处理以常规 HTTP 播放的媒体；检测到 DRM 加密内容（Widevine / PlayReady / FairPlay / CENC）会直接拒绝，不做任何解密
· 不绕过登录、付费墙、地区限制，也不修改任何请求，只读取浏览器本来就发出/收到的东西
· 不支持 YouTube：按 Chrome 商店政策，本扩展主动屏蔽 YouTube 及其媒体域名
· 请只下载你拥有版权、已获授权或明确允许保存的内容；下载后的使用由你自己负责

【隐私】
不上传任何数据。候选地址、任务进度存在浏览器会话存储里，关掉浏览器即清空；设置项存在本地存储。没有统计、没有账号、没有服务器。完整说明见隐私政策。
```

（若平台限制长度，保留「能做什么 / 怎么用 / 边界 / 隐私」四段即可，删掉空行不影响语义。）

---

## 4. Edge「描述」（要求 250~10000 字符）

直接粘贴上面第 3 节全文（约 900 字符，满足下限）。

英文版（可选，想覆盖海外用户时填）：

```
Generic Video Sniffer & Downloader detects the media your current page is already playing and lists it for download.

What it does
· Direct links: mp4 / webm / mov / mkv / ts — one click to save.
· Segmented streams: HLS (m3u8) and DASH (mpd) — parses the manifest, shows each quality with duration, lets you pick one.
· Subtitles: page tracks, network vtt/srt, and HLS embedded subtitles, exported as .srt.
· Preview: play a candidate inline before downloading.
· Merge: segments are joined locally — standards-compliant fMP4 is spliced or repackaged with pure JS, and legacy TS segments are remuxed to mp4 in the browser (pure JS, H.264 only; kept as `.ts` for other codecs).

How to use
1. Open a page and play the video; the toolbar badge shows how many candidates were found.
2. Click the icon, pick a candidate. Direct links download immediately; m3u8/mpd open a quality picker.
3. Progress is shown in the popup and the Tasks panel; finished files land in your Downloads folder.

Limits — please read
· Only plain-HTTP media. DRM-protected content (Widevine / PlayReady / FairPlay / CENC) is detected and refused; nothing is decrypted.
· No bypass of logins, paywalls or region locks; no request modification. It only observes what your browser already sends and receives.
· YouTube is not supported: the extension blocks YouTube and its media hosts to comply with Chrome Web Store policy.
· Download only content you own, are licensed for, or are otherwise permitted to save.

Privacy
No data leaves your device. Candidate URLs and task progress live in session storage and are cleared when the browser closes; preferences stay in local storage. No analytics, no accounts, no servers.
```

---

## 5. Chrome「隐私权」标签 —— 逐项答案

**单一用途说明**

```
识别当前页面正在播放的视频/字幕地址，并把这些媒体（含分片流）下载到本机。
```

**权限理由（Chrome 会逐项要求填写，直接抄）**

| 权限 | 理由（粘贴这段） |
|---|---|
| `storage` | 保存当前标签页的候选列表（chrome.storage.session，关浏览器即清）与用户的少量偏好（清晰度上限、面板状态，chrome.storage.local）。全部仅存本机。 |
| `downloads` | 把合并后的成品文件和字幕写入用户选择的下载目录。除了用户点"下载"之外不会触发任何写入。 |
| `offscreen` | Manifest V3 的 Service Worker 没有 DOM/Blob URL，分片合并需要一个 offscreen 文档承载。仅在做合并时创建，完成后关闭。 |
| `scripting` | 用户点"重新扫描"时，向当前标签页补齐注入嗅探脚本，用于覆盖扩展安装前就已加载的页面与子框架。不用于向其他页面注入。 |
| `webRequest` | **只读**观察请求的 URL 与响应类型（观察型监听），用于判断哪个地址是视频/字幕。不修改、不阻断、不重定向任何请求。 |
| 主机权限 `<all_urls>` | 本扩展不针对特定站点：任何域名都可能是自建服务、企业内网或小众站点的媒体源。要识别 m3u8/mp4 地址必须先能读取请求元数据；且下载的是用户当前页面正在播放的内容，不是后台批量抓取。 |

**数据用途勾选**

- 是否收集用户数据：**否**（不上传、无服务器）
- 若表单强制要求勾选"处理的数据类型"：只勾 **Website content**，并在说明里注明"仅在设备本地读取，用于当次下载，不上传、不存储到远端"
- 是否出售给第三方：否
- 是否用于与扩展单一用途无关的目的：否
- 是否用于判定信用度/贷款资格：否

---

## 6. Edge「Notes for certification」模板

```
测试步骤：
1. 安装后打开任意一个会播放视频的网页（例如自建测试页：本地起 http.server，页面里放 <video src="sample.mp4">）。
2. 播放几秒，工具栏图标右上角出现数字角标，说明嗅探到候选。
3. 点图标 → 弹窗列出候选（MP4 直链 / M3U8 / MPD / 字幕）。
4. 点直链卡片上的"下载"，文件应落到系统下载目录，任务面板显示进度。
5. 点 M3U8 卡片的"解析"，进入清晰度选择页，选一档 → "开始下载"，完成后得到一个可播放的 mp4。

说明：
· 扩展不区分站点，靠 webRequest 只读观察识别媒体地址，没有任何站点白名单/黑名单逻辑，唯一例外是按商店政策屏蔽了 YouTube（命中后直接不显示，并在面板上计数提示）。
· DRM 内容（Widevine/PlayReady/CENC）会被主动拒绝并提示，不提供解密。
· 全部处理在本地完成，不联网上传；无遥测、无账号。
· 合并全部在本地用纯 JS + Blob 完成（TS 转封装用的是随包内置的 Apache-2.0 开源 JS 库，不从网络加载），包内不含任何第三方二进制或 wasm 依赖，也不含远程 URL；CSP 为 `script-src 'self'`，物理上无法加载外部脚本。
```

---

## 7. 分类与标签

- Chrome 分类：`工具`（Tools）
- Edge 分类：`Productivity` 或 `Utilities`
- 语言：中文（简体）；如需海外曝光再加 English（用第 4 节的英文版）
