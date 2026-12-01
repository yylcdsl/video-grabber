# Edge Partner Center · Privacy 页逐字段（可直接粘贴）

对应页面：**Edge → 通用视频嗅探下载器 → Privacy**
所有字段限 1000 字符，下面每段都在 700 字符以内；语言与商店界面一致，用英文。

---

## 1. Single purpose description

```
Find the media URLs that the current page is already loading, and — only when the user asks — save them as a file. When the format is a segmented stream (HLS/DASH), the segments are merged locally on the user's device as part of that same download action. The extension does not modify pages, inject advertising, or provide any other function.
```

## 2. storage justification

```
chrome.storage.session holds the media candidates discovered in the active tab so the popup can display them; chrome.storage.local holds a short local history of the user's own download tasks (title, progress, output size) so the task panel survives the service worker being recycled. Nothing is synced, uploaded or shared with any third party. Records stay on the device and are removed by the user's "Clear all" action.
```

## 3. downloads justification

```
Used only after the user presses a Download button: chrome.downloads writes the finished file (a direct media file, or a locally merged .mp4 / .ts) into the user's Downloads folder and reports progress. The extension does not enumerate, read, modify or delete any other download in the browser.
```

## 4. offscreen justification

```
Manifest V3 service workers have no DOM, no Blob URL and no MediaSource, so merging segments into one playable file cannot run there. The offscreen document is created only while a merge is in progress: it receives segment bytes, concatenates or repackages them, creates a Blob URL and hands it to chrome.downloads. It is closed as soon as the task ends.
```

## 5. scripting justification

```
Used to re-inject the extension's read-only content scripts into tabs that were already open before the extension was installed, updated or reloaded — without this, such a page would never be scanned until the user reloaded it. Injection targets only the tab the user opened the popup on, and the injected scripts only observe media URLs the page has already requested itself.
```

## 6. webRequest justification

```
Read-only observation, no blocking: request URLs and Content-Type response headers are inspected to recognise media that carries no file extension, such as HLS manifests or DASH manifests served from extension-less URL paths. No request is modified, redirected, blocked or cancelled, and no request or response body is read or stored.
```

## 7. Host permission justification (`<all_urls>`)

```
Media can be played on any website and inside any embedded player frame, and the extension intentionally keeps no per-site allow-list, so host access cannot be enumerated in advance. Access is limited to (a) the URLs the page has already requested, read through webRequest, performance entries and DOM attributes, and (b) fetching those same media URLs when the user explicitly starts a download. The extension never reads page text, form fields, cookies, credentials, clipboard or browsing history, and has no server endpoint of its own.
```

## 8. 其余勾选项

| 问题 | 选 |
|---|---|
| Does this extension use remote code?（是否加载远程脚本 / eval） | **No** |
| Does this extension collect or transmit user data?（数据收集类别勾选） | **全部不勾（No data collected）** |
| Does it include mature content? | **不勾** |
| Privacy policy URL | `https://yylcdsl.github.io/video-grabber/` |
| 是否需要登录 / 账号 | 不需要，无账号体系 |

## 9. 一句话补充（若审核在备注里追问）

```
No analytics, no telemetry, no remote configuration. The package contains no third-party binaries or wasm and no remote URLs; CSP is script-src 'self'. Content protected by DRM (Widevine / PlayReady / FairPlay / CENC) is detected and refused, and no decryption is implemented.
```
