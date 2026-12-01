# 通用视频嗅探下载器（Chrome/Edge MV3）

不区分站点：只要页面以常规 HTTP 播放媒体（直链 mp4/webm、HLS、DASH），就能嗅探并下载。
分片流在本地合并：fMP4 直拼或纯 JS 重封装，老式 TS 分片在本机转封装成 mp4；全程不上传任何数据。

## 安装（本地加载）

1. Chrome/Edge 打开 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 打开右上角「开发者模式」。
3. 点「加载已解压的扩展程序」，选择本目录 `video-grabber/`。
4. 打开目标网页并播放视频，点工具栏插件图标查看候选。

> 需要 Chrome 116+（用到了 `chrome.offscreen` / `chrome.runtime.getContexts`）。

## 使用

1. 播放视频，等待嗅探到候选（图标角标显示数量）。
2. 点插件图标：
   - `M3U8` / `MPD`：点「解析」，选择清晰度（默认最高且 ≤1080p），点「开始下载」；解析页顶部显示该流总时长，每个清晰度后标注分片数与时长。
   - `MP4` / `WEBM`：点「下载」直接落盘。
   - `VTT` / `SRT`：点「下载字幕」，统一转成 SRT 外挂文件。
3. 下载进度在弹窗底部与「任务」面板中查看。

### 时长与分辨率展示

候选卡片在 URL 下方显示一行元信息（形如 `1280x720 · 3:12 · 770KB`），来源按类型分三档：

| 类型 | 来源 | 说明 |
|---|---|---|
| 页面 `<video>` | `duration` / `videoWidth` / `videoHeight` | 页面自绘播放器也能覆盖；`loadedmetadata` 后自动补扫 |
| `MP4` 直链 | Range 读 `moov`（`mvhd` 时长 + `tkhd` 宽高 + 有无 `soun` 轨） | 只读首 128KB / 尾 1MB，不整包下载；打开面板自动探测前 3 个 |
| `M3U8` / `MPD` | 清单解析 | master 清单会额外抓一次最高清子清单补时长；解析页展示总时长与各变体时长 |

体积按 B / KB / MB / GB 自动换算，取不到就不显示（不再出现 `0MB`）。
只有视频轨没有音频轨的流（音画分离站点的一条）会标 `无音轨`，下载后是无声视频。
`WEBM` 暂不解析时长（EBML 未实现），分辨率靠页面 `<video>` 兜底。

### 视频预览

卡片上的「预览」按钮按类型分三种走法：

| 候选类型 | 预览方式 | 说明 |
|---|---|---|
| `mp4` / `webm` / `mov` | 直接内嵌 `<video>` 播放原地址 | 带页面 Cookie，无需下载 |
| `m3u8` / `mpd`（fMP4 分片） | 取 init + 前两段拼成 Blob 播放 | 只预览开头几秒，不落盘 |
| `ts` / `mkv` 直链，或 TS 分片、AES-128 加密、DRM | 不提供预览 | 提示原因，下载后观看 |

再点一次「预览」收起并释放 Blob。预览失败（防盗链/跨域）不影响下载。

### 下载任务管理

弹窗底部最多同时显示 4 条任务，抓取阶段会给出明细：`视频 123/456 片 · 共 12.3MB`。

| 操作 | 行为 |
| --- | --- |
| 进行中点「取消」 | 真正中断：页面通道发 `ABORT_TASK`、offscreen 立即 `abort` 在途分片、`chrome.downloads.cancel` 三路一起断，不留后台继续抓 |
| 抓取停滞 | 单片 45s 超时；整任务 150s 无任何进展即自愈收尾为「抓取停滞」，不再永久停在 fetching |
| 终态任务 | 行尾「清除」单独移除 |
| 任务区顶部「全部清除」 | 先逐个取消进行中的任务，再清空列表（含内存里的进度缓存） |
| 扩展重载 / 浏览器重启后 | 30 分钟无进展的 queued/fetching/merging 任务会被统一收尾为失败并同步给 offscreen 断开，避免残留抓取 |

## 能力概览

支持：
- 直链 mp4 / webm / mov / mkv / ts；HLS（master/media、AES-128、EXT-X-MAP、fMP4）；DASH（SegmentTemplate / SegmentList / 单文件）
- 字幕：`<track>`、网络 VTT/SRT、HLS 内嵌字幕，统一转 SRT
- 元信息展示：页面 `<video>` 的时长/分辨率、MP4 直链 moov 探测、HLS/DASH 清单时长与分辨率
- 视频预览：卡片内直接播放；HLS/DASH 取前两段拼成 fMP4 播放
- 合并产物：fMP4 输出 mp4（单轨直拼或两轨重封装）；老式 TS 分片在本机转封装成 mp4（内置 mux.js，H.264+AAC），只有转封装不可用（如 HEVC）时才退回按原样拼接的 `.ts`（VLC/PotPlayer 可播，剪映等不接受该容器）
- 合并上限：清晰度 ≤1080p 且预估体积 ≤1.5GB；超出直接拒绝并提示（v1 不提供超限分片打包）

候选范围：
- 保留：`mp4`、`webm`、`mov`、`mkv`、`ts` 直链，`m3u8`、`mpd` 清单，以及 `vtt` / `srt` 字幕
- 排除：`m4s`、`m4a` 等分片/音频，以及 `init-*.mp4`、`seg-*.m4s` 这类**初始化段/分片段**，避免列表被刷屏

### 分片混杂时的处理（DASH/MSE 站点）

DASH/MSE 播放器通常只请求 `xxx.mp4/init-v1-a1.mp4` 之类的初始化段，
列表里就会出现一条「0MB、点了下载没反应」的假候选。现在按 URL 结构做两件事：

1. **分片不当作可下载视频**：`init*`、`seg*`、`.m4s` 等特征命中后直接不进列表；
2. **反推父资源**：`xxx.mp4/init-...` 会把 `xxx.mp4` 作为候选补进来（query 签名原样保留），
   并用页面身份探测一次文件头确认它真是媒体。

### 直链被防盗链拦住时

下载前先用 Range 探一次响应类型。若拿到 **401/403，或扩展侧根本请求不到（CORS/跨域）**，
不再报「无法下载」，而是自动切到**页面身份整文件取流**：

```
页面 fetch（带 Cookie/Referer）→ 2MB 分块 → offscreen 攒 Blob → chrome.downloads 落盘
```

全程本地，不依赖 `chrome.downloads` 的网络栈，因此不受 Referer 校验影响；进度显示在任务条上，
上限同合并体积（1.5GB）。

### HLS 音画分离（社交/短视频平台常见）

部分站点的 master 清单把音频单独放进 `#EXT-X-MEDIA TYPE=AUDIO`，`#EXT-X-STREAM-INF` 用
`AUDIO="组名"` 引用，视频流本身没有音频轨。现在会：

1. 解析 `EXT-X-MEDIA` 的音频组，把音频清单地址挂到对应变体；
2. 点下载时同时抓视频、音频两条轨，用纯 JS 重封装成 mp4；
3. 变体列表显示「含音轨」；音频清单取不到时照常下视频轨（无声），不会整单失败。

这类清单的分片地址常写成 `/xxx.m3u8/1.m4s`（把清单 URL 当目录）的形式，按绝对路径解析即可，
不做「猜目录」的路径改写。

解析失败时不再只报一句「解析失败」，会带上具体原因：HTTP 状态、`content-type`、以及返回内容开头，
用来区分 403 拦截页、JSON 接口和 HTML 错误页。

### 为什么比在线下载站慢（性能结构）

在线下载站是**服务端**干活：服务器直连源站、多路并发抓分片、在服务端转好封装、存成成品，
浏览器只是下载一个几百 MB 的 mp4，所以看起来"秒出链接、下载满速"。

插件是**浏览器内全链路**，耗时分成四段：

| 环节 | 成本 | 状态 |
| --- | --- | --- |
| 分片下载 | 一片一个请求，31 分钟视频约 600+ 片，串行时几乎全耗在 RTT | 0.1.9 起每轨 4 路并发；0.2.0 起 offscreen 直连按吞吐自适应（6 → 12 路） |
| 跨上下文传输 | MV3 消息只能传 JSON，二进制要 base64；main → isolated → offscreen 两次转发 | **0.2.0 已优化**：offscreen 用扩展权限自己抓分片，正常路径不再经页面中转；首片探测失败才回退页面取流 |
| 合并 | 早期走 ffmpeg.wasm 单线程，`-c copy` 也要把整包读进 memfs 再写出 | **0.2.5 起彻底移除 ffmpeg**：单轨 fMP4 顺序直拼；两轨 fMP4 用纯 JS 合并 moov + 交错分片；**0.2.6 起老式 TS 分片用内置 mux.js（Apache-2.0，纯 JS）转封装成 mp4**，仅 H.264+AAC，不可用时退回 `.ts` 拼接 |
| 落盘 | Blob → `chrome.downloads` | 快，可忽略 |

并发实测（30 个分片、每片人为加 300ms 延迟）：串行约 9.0s，4 路并发达 4.6s（含合并约 0.8s）；
0.2.0 改直连通道后：固定 6 路 4.3s、固定 12 路 3.9s、固定 20 路直接劣化到 30s 未完成；
自适应（6 起手、按吞吐爬到 12）3.9s，等于用最优固定值的成绩而不用手调。

#### 并发为什么不写死成一个大数字

抓分片是 **IO 密集**，CPU 几乎全程空闲，用「CPU 空闲度」来判断该不该加并发没有意义
（真正吃 CPU 的是后面的合并阶段，那时不该再加抓片并发）。
更关键的约束来自别处：

- 浏览器对同一主机的 HTTP/1.1 连接数有上限（Chromium 系为 6），超过就排队，加了也不快；
- HTTP/2 站点同一连接多路复用，能吃到更多并发，但源站/CDN 会按 IP 限流；
- 分片本身受磁盘与内存写入速度影响，20 路在本地实测已经明显劣化。

所以实现成吞吐自适应的爬山：起手 6 路 → 每 400ms 结算一次「单位时间抓回多少字节」，
比上一档快 10% 以上就 +2 路（上限 12）；比最优档慢 15% 以上就退回已知最优水位；
遇到 `429/500/502/503/504`、网络错误或超时，先减半再退避重试同一片，最多重试两次。
顺带把尾片 404 排除在错误之外（清单总时长大于实际分片数是常见现象）。

#### 纯 JS mux 怎么做的（0.2.2）

音画分离的片子（社交/短视频平台常见）早期要整包丢给 ffmpeg 重组，几百 MB 就是十几秒起步。
现在 `core/fmp4mux.js` 自己做：

1. 从两轨各自的 `init` 里取出 `moov`、`trak`、`mvex/trex`，校验「单 trak + 有 mvex」；
2. 把视频 trak 的 `track_ID` 改成 1、音频的改成 2，重建 `mvex`（两个 `trex`），拼出新 `moov`；
3. 逐片校验 `tfhd` 带 `default-base-is-moof`（`0x020000`），把 `track_ID` 就地改成 1/2；
4. 按 `tfdt` 的 `baseMediaDecodeTime` 把两轨分片交错排序，紧跟在 `moov` 后面追加；
5. `ftyp + moov + 分片…` 直接组装成 Blob，`moov` 天然在头部（比 `+faststart` 还干净）。

不做的事也很明确：**任何结构不符合预期就抛错并给出明确提示**，包括缺 `mvex`、多 `trak`、
`moof` 与 `mdat` 不相邻、偏移不是 default-base-is-moof、总量超过 1.5GB 阈值。
半对的文件比慢更糟，所以宁可回退。

合并结果里会带上 `mergeEngine`（`js` / `js-splice` / `ts-remux` / `ts-splice`），可在 `vg:ui:tasks` 返回里看到，
方便确认这次到底走了哪条路。

- **通道 A（默认）**：offscreen 是扩展页面，带 `host_permissions`，`fetch` 不受页面 CORS 约束，
  直接用扩展身份抓 init 和分片，二进制只在 offscreen 内部流转，不经过页面、不做 base64。
  先抓「video init + 首片 + audio init」做探测，任何一步失败立刻返回 `{ok:false}`。
- **通道 B（回退）**：探测失败时把任务交回主世界页面取流（带 Cookie / Referer），
  也就是 0.1.x 的老路径，适合强防盗链或需要登录态的 CDN。

`vg:ui:start` 返回的 `via` 字段会标明走了哪条（`direct` / `page`），popup 底部状态栏据此提示。

页面取流默认带 Cookie。跨域 CDN 常返回 `Access-Control-Allow-Origin: *`，这与带凭据的请求互斥，
会直接被 CORS 拒绝；因此请求失败或返回 401/403 时会自动去掉凭据重试一次。清单、分片、整文件取流
三条路径都走这套逻辑。


下载前内容校验：
- 直链下载前先用 Range 请求探一次响应类型；`text/plain`、JSON、HTML 等直接拒绝并提示
  「该地址返回的不是视频文件（可能是接口、清单或错误页）」，不再产出 `.txt`
- 清单类型（m3u8/mpd）会提示改用「解析」
- HTTP 401/403 提示需要登录或防盗链拦截

不适用场景：
- **DRM**（Widevine/PlayReady/FairPlay）：检测到即拒绝，不实现规避
- **直播流**（m3u8 无 ENDLIST）
- 自定义加密分片、WebRTC/私有协议播放器
- 跨域但既无 CORS 又不带 Referer 保护的直链：由 `chrome.downloads` 直接下载，可能失败

## 实测记录（headless Chromium 146，本地 HTTP 服务）

| 场景 | 结果 |
| --- | --- |
| HLS 单 TS（720p，12s，无 EXT-X-MAP） | 通过：抓片 → 内置 mux.js 转封装为 `.mp4`（`mergeEngine: ts-remux`，1280x720 / h264+aac / 12.07s，ffprobe 可读） |
| HLS 单 TS 转封装失败（HEVC 等） | 待测：mux.js 只支持 H.264，产物无 `avc1` 时自动退回字节拼接的 `.ts` |
| DASH 音画分离（`$Number%05d$`，尾段 404） | 通过：video 1 片 + audio 2 片合并，640x360 / h264+aac / 6.0s |
| HLS AES-128（EXT-X-KEY，IV 缺省按序号派生） | 通过：WebCrypto 解密后合并，6.04s |
| 直链 MP4 | 通过：`chrome.downloads` 直接落盘（1.2MB） |
| VTT 字幕 | 通过：转 SRT 外挂落盘（`application/x-subrip` 保证扩展名不被改写） |
| MP4 moov 探测（moov 前置 / 尾置两种布局） | 通过：Range 读头/尾，10.027s / 320x176 / 788,493B |
| 页面 `<video>` 元信息 | 通过：候选 hint 为 `10s / 320x176`，`loadedmetadata` 后补扫生效 |
| HLS master 补时长 | 通过：总时长 6s，1280x720 与 640x360 两个变体均 6s |
| DASH 时长 | 通过：`mediaPresentationDuration` → 总时长 6s、变体 640x360 6s 2 片 |
| 弹窗渲染 | 通过：卡片 `320x176 · 0:10 · 1MB`，变体 `1280x720 · 2 片 · 0:06`，顶部 `总时长 0:06` |
| 候选类型过滤 | 通过：同页 mp4 + webm + 伪 mp4 三个候选，列表只剩两个 mp4，webm 不出现 |
| 伪 mp4（源站返回 text/plain） | 通过：拒绝下载并提示「不是视频文件」，不再产出 `.txt` |
| 真 mp4 直链 | 通过：Range 探测放行，落盘 `VG Mix Test.mp4`（788,493B） |
| 放开全部视频类型 | 通过：同页 mp4 + webm 同时进候选，webm 落盘为 `.webm` |
| 卡片预览（直链） | 通过：`readyState=4`、`videoWidth=320`，popup 内实际出画 |
| 预览计划（HLS TS） | 通过：返回「TS 分片浏览器无法直接播放」 |
| 预览计划（HLS fMP4） | 通过：返回 `init.mp4 + s1.m4s + s2.m4s` 三段 |
| 并发候选写入 | 修复前同页多请求会互相覆盖丢候选，串行化后三个视频全部保留 |
| 无扩展名 + `octet-stream` | 通过：`/noext/stream` 经文件头判定为 mp4 进列表 |
| 无扩展名 + `video/mp4` | 通过：`/noext/mime` 仅凭响应头即识别 |
| 页面内嵌地址（脚本/JSON） | 通过：只出现在脚本里的 mp4 地址被扫到（3 条） |
| `og:video` / `rel=preload` | 通过：元信息声明的地址被扫到 |
| 刷新页面（请求命中缓存） | 通过：webRequest 不再触发时，DOM 扫描 + 页面内文件头探测把两条无扩展名地址重新识别（7/7 稳定复现） |
| 纯 `performance` 补扫 | 通过：清空候选并破坏 DOM 后，靠 resource timing 恢复 4 个候选（含两条无扩展名） |
| 全站无关场景合集（7 个候选） | 通过：首次加载与刷新页面均 7/7 命中，`dom` / `hook` / `page-data` 三条路径全覆盖 |
| `xxx.mp4/init-v1-a1.mp4` 分片 | 通过：分片不进列表，父资源 `xxx.mp4` 自动补探入列（source=parent） |
| 父资源带防盗链（无 Referer 403） | 通过：直链探测 403 → 自动切页面身份取流 → 落盘 788,493B，任务状态 done |
| 体积显示 | 通过：`filesize=0` 不显示、300B 显示 `1KB`、正常值显示 `770KB`；无音轨流追加 `无音轨` |
| 社交平台风格 HLS（`EXT-X-MEDIA` 音频分离 + `?tag=` 签名 + `.m4s` 分片） | 通过：解析出 2 个变体且均标「含音轨」，下载同时抓 video 3/3、audio 3/3 两轨 |
| 竖屏 HLS（1080x1924 / 720x1282 / 480x854 / 320x570） | 通过：按短边判定，1080x1924 不再被当成超限，默认可选 1080p 并正常创建任务 |
| 分片并发（30 片 × 300ms 延迟） | 通过：4 路并发 + 两轨并行，总耗时 9.0s → 4.6s，产物顺序正确、合并成功 |
| 扩展直连抓分片（本地无 CORS 头的 8901） | 通过：`via=direct`，30/30 与 4/4 分片全部抓到，证明扩展特权不受页面 CORS 限制 |
| 单轨 fMP4 免 ffmpeg 直拼（真 HLS fMP4：init + 2 片） | 通过：556ms 完成，无 `merge-percent` 事件；ffprobe `h264 320x176 10.08s`，未走 ffmpeg |
| 音画分离 fMP4（`EXT-X-MEDIA` 音频组，真 AAC + H.264） | 通过：direct 抓两轨（video 2/2、audio 4/4），`mergeEngine=js`，产物 `h264+aac 10.08s` |
| 纯 JS mux 产物结构 | 通过：ffprobe video 10.0s / audio 10.0267s；`ffmpeg -v error -f null` 全解码 exit=0、零报错 |
| 单轨 fMP4 直拼 | 通过：`mergeEngine=js-splice`，553ms，无 ffmpeg 加载 |
| 单轨 TS 去掉 `+faststart` | 通过：总耗时 1074ms → 581ms，产物仍 `h264+aac 10.03s` |
| 并发调参（30 片 × 300ms 延迟） | 4 路 4.8s / 6 路 4.3s / 12 路 3.9s / 20 路劣化（30s 未完成）→ 上限定 12 |
| 吞吐自适应并发 | 通过：自适应 3.9s，与固定 12 路持平；起手 6 路不伤小文件（2 片场景 0.55s） |

已知实现细节：
- WebCrypto 的 AES-CBC 自动完成 PKCS#7 去填充，主世界不再手工 strip，避免误删真实尾部数据。
- 字幕文本在 offscreen 生成 Blob，由 Service Worker 调 `chrome.downloads` 落盘（offscreen 无该 API）。
- DASH 实际分片数可能少于 `ceil(duration/segmentDuration)`，尾部 HTTP 404 视为正常结束。
- 音画分离的 fMP4 必须连音频轨的 `EXT-X-MAP`（init）一起抓：漏掉后拼出的 `a.mp4` 没有 moov，
  播放器会报 `could not find corresponding trex (id 1)` / `Invalid data found when processing input`。
- offscreen 直连只用 `credentials:'omit'`：签名 URL 一般不需要 Cookie；若源站要求登录态，
  探测会失败并回退页面取流，不会留下半截产物。

## 项目结构

```
video-grabber/
├── manifest.json
├── background/        # SW：路由、候选、任务、下载回写、网络嗅探
├── content/
│   ├── main-world.js  # 页面身份嗅探 + 分片/父资源判定 + 抓流/整文件取流 + 元信息指令
│   ├── mp4-probe.js   # 直链 MP4 的 moov 探测（Range + mvhd/tkhd + 音轨判定）
│   └── isolated.js    # 桥接
├── core/              # 站点无关：hls/dash 解析、计划、字幕、模型、分片识别、fMP4 纯 JS 合并
├── offscreen/         # 抓片 + 合并（纯 JS mux / 直拼）
├── adapters/          # 适配器扩展点（个性化解析接入位）
├── icons/             # 扩展图标 16/32/48/128（蓝色底 + 播放三角 + 音频波形 + 下载箭头）
├── ui/popup|panel
```

## 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `storage` | 存候选（`storage.session`）与任务记录（`storage.local`），均为本地 |
| `downloads` | 把合并好的 Blob / 直链写进系统下载目录，仅调用一次 `chrome.downloads.download` |
| `offscreen` | 建离屏文档承载 `fetch` 抓分片与本地合并（MV3 的 Service Worker 没有 DOM 与 Worker 能力） |
| `scripting` | 扩展重载后给已打开的页面补注入嗅探脚本 |
| `webRequest` | **只读观察**请求与响应头，用来识别媒体地址；不修改、不拦截、不重定向任何请求 |
| `host_permissions: <all_urls>` | 媒体地址出现在任意站点和任意内嵌播放器帧里，识别层不维护站点名单 |

隐私：

- 全部处理在本地完成，抓流、合并、落盘都不经过任何自建服务器，也没有遥测、统计 SDK、账号体系；
- 候选只存 `storage.session`（随浏览器会话结束清空），任务记录最多保留 100 条且仅在本机；
- 唯一的外发请求是去源站取媒体本身，与你正常播放时浏览器发出的请求同源同权限；
- 不在本地保存 Cookie 或登录凭据，抓流用的凭据只在当次请求的页面上下文中使用。

商店用隐私政策文本见 `docs/store/privacy-policy.zh-CN.md` / `privacy-policy.en.md`。

## 打包与发布

```powershell
# 生成可上传的商店包（dist/ 已在 .gitignore，不入库）
pwsh tools/package.ps1        # → dist/video-grabber-<version>.zip，manifest 在包根

# 生成商店素材（Logo 300 / 促销图 440x280 / 头图 1400x560）
pwsh tools/make-store-assets.ps1
```

- 包内文件数、`manifest.json` 位置、版本号由脚本自检后打印；
- 上传前把 `manifest.json` 的 `version` 上调一档（商店不接受同版本覆盖）；
- 上架文案、权限理由、提交步骤见 `docs/store/`：`listing-copy.md`、`提交手册.md`、两份隐私政策。

## 实现要点

**识别分五路，任一路命中即可进列表**（类型判定不再只依赖 URL 扩展名）：

| 路径 | 触发时机 | 能覆盖什么 |
| --- | --- | --- |
| `webrequest` | 请求发出时按 URL 扩展名 | 常规 `.mp4` / `.m3u8` / `.mpd` |
| `mime` | 响应头 `content-type` | 无扩展名但返回 `video/*` / `mpegurl` / `dash+xml` |
| `magic`（页面内） | 读前 2KB 文件头 | `octet-stream`、无扩展名；识别 ftyp / EBML / TS 同步字节 / `#EXTM3U` |
| `perf` | 打开面板时扫 `performance.getEntriesByType('resource')` | 插件装载前、命中缓存、非 DOM 方式发起的流 |
| `page-data` / `dom` | 扫内联脚本、JSON、`og:video`、`rel=preload`、`<video>` 属性 | 播放器把地址藏在页面数据里、`blob:` 播放时的真实地址 |

- 「可疑地址」（无扩展名、来自 `<video>` 或视频类请求）在**页面上下文**读前 2KB 定性：
  天然带页面 Cookie/Referer，不受 CORS 与防盗链影响，也不依赖 Service Worker 存活；
  单个 URL 只探一次（并发 4），失败不重试，避免刷请求。
- 后台只在响应头阶段兜底（`webRequest.onHeadersReceived` 拿到 `octet-stream` 时），
  探测优先走页面身份、其次扩展身份，单个 URL 10 分钟冷却（按 `tabId+URL`），刷新页面清冷却。
- 打开面板会触发一次强制重扫（清空页面侧去重表），所以「先播视频、再打开面板」能拿到完整列表。

- 抓流在 MAIN world 执行，天然携带页面 Cookie/Referer，绕过 CORS 与防盗链；
  分片以 base64 分块经消息通道送入 offscreen，逐块解码累积（避免二次拷贝峰值）。
- 合并只做 `-c copy` remux；mp4 容器失败时降级 mkv。
- 合并全部是纯 JS + Blob 拼接，不加载任何 wasm；CSP 仍保留 `wasm-unsafe-eval` 以备将来扩展。
- 候选不落盘、只存 `storage.session`；任务存 `storage.local`（最多 100 条）。
- 元信息探测走 MAIN world（带页面 Cookie），Range 请求不整包下载；候选去重键包含时长与分辨率，
  保证 DOM 元数据后到时能补报（否则会被首次空 hint 上报去重掉）。
- 候选写入全部串行化：同一页面多个媒体并发加载时，各自「读-改-写」storage 会互相覆盖，
  串行后不再丢候选。

## 排障

| 现象 | 处理 |
|---|---|
| 列表为空 | 先播放视频再打开弹窗（打开面板会强制重扫一次）；刷新页面重试；部分站点需登录 |
| 重载扩展后一条候选都没有 | 0.1.7 起重载/启动会自动给已打开的页面补注入，打开面板也会检测并补注入；若状态栏显示「页面未注入嗅探脚本」，刷新一次本页即可 |
| 候选标题显示域名或「未命名视频」 | 该候选由网络层嗅探到，页面标题尚未就绪；标题就绪后会自动补写，刷新候选列表即可 |
| 下载提示「该地址返回的是 text/plain，不是视频文件」 | 该候选的 URL 实际是接口/清单/错误页，不是媒体文件；HLS/DASH 请走「解析」 |
| 列表里没有 webm/mov 资源 | 0.1.3 起候选只保留能落成 mp4 的类型；0.1.4 起全部视频类型放开 |
| 预览一直转圈或提示加载失败 | 该地址被防盗链/跨域策略限制，下载不受影响，可下载后观看 |
| 预览只有画面没有声音 | HLS/DASH 预览只拼视频分片，不含音轨，属正常 |
| 解析报「页面上下文取流失败」 | 0.1.7 起提示会带 HTTP 状态与 content-type：403 多为签名过期，重新播放一次视频再嗅探；返回 HTML/JSON 说明请求被拦或地址不是真清单 |
| 竖屏视频（1080x1924）报「超出合并上限 1080p」 | 已修（0.1.8）：清晰度等级与合并上限改按**短边**判定，1080x1924 属于 1080p；排序也按短边 |
| 视频能播但列表没有它 | 播放器地址可能是 `blob:` 或藏在 JS 里：打开面板会扫 `performance` 资源与内联脚本；仍没有则多半是 MediaSource 分片流（播放器自行组帧） |
| 列表里出现 `init-xxx.mp4` 这类条目 | 0.1.6 起分片已不进列表；若仍出现，说明该 CDN 用了别的分片命名，把 URL 发我补规则 |
| 点「下载」没反应 | 0.1.6 起被防盗链/CORS 拦住会自动切页面取流并在任务条显示进度；若仍无反应，看任务条里的失败原因 |
| 显示 `0MB` | 已修：体积按 KB/MB 换算，取不到就不显示 |
| 下载后没有声音 | 音画分离的视频轨（列表标 `无音轨`）。0.1.7 起清单带 `EXT-X-MEDIA TYPE=AUDIO` 的会显示「含音轨」并自动合并音频轨；不带的下载后为无声视频 |
| 无扩展名的地址显示为「未命名视频」 | 该地址靠文件头判定，标题取页面标题；属正常表现 |
| 合并提示「封装结构不支持本地合并」 | 该流缺 `EXT-X-MAP` 初始化段或封装不标准，无法在本地重封装；可换其他清晰度 |
| 合并超时 | 1080p 长视频耗时数分钟，属正常；保持页面与浏览器开启 |
| 下载 403 | 防盗链站点由页面抓流可绕过，直链下载可能失败 |

## 许可提示

- 本仓库代码未附开源许可，默认保留所有权利。
- 包内不含任何第三方二进制或 wasm（0.2.5 起移除 ffmpeg.wasm），因此不涉及 FFmpeg 的 LGPL/GPL 义务。
- `vendor/mux.js`：mux.js 6.3.0，Apache License 2.0，全文随包附带在 `vendor/mux.js.LICENSE.txt`，上游见 https://github.com/videojs/mux.js 。


