# vendor

本目录存放第三方运行时库，随扩展一起打包（不涉及远程加载）。

## mux.js 6.3.0（`mux-mp4.min.js`）

- 用途：把老式 MPEG-TS 分片（HLS 里没有 `EXT-X-MAP` 的那种）在浏览器本地转封装成 mp4（fMP4），
  让这类流下载后得到 `.mp4`，而不是只能拿到 `.ts`。由 `offscreen/offscreen.js` 调用，只在
  offscreen 文档里运行，不接触页面。
- 版本：6.3.0（`dist/mux-mp4.min.js`，72 KB）
- 许可证：Apache License 2.0，全文见 `mux.js.LICENSE.txt`，上游 https://github.com/videojs/mux.js
- 限制：只支持 H.264 + AAC。HEVC 等其它编码转封装会得到空输出，调用方会回退成按字节拼接的 `.ts`。
- 升级方式：`npm pack mux.js@<版本>` 后替换 `mux-mp4.min.js` 与 `mux.js.LICENSE.txt`，
  改这里的版本号，并在 `docs/` 的隐私政策里复核表述。
