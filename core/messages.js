// 全插件共用的消息类型常量。页面主世界与隔离世界通过 window.postMessage 通信，
// 扩展内部通过 chrome.runtime 消息通信，两边共用同一套 type 字符串，便于排障。

export const CH = 'vg';

export const T = {
  // 页面主世界 -> 隔离世界 / 隔离世界 -> 主世界
  MAIN_CANDIDATE: 'vg:main:candidate',
  MAIN_CHUNK: 'vg:main:chunk',
  MAIN_SEG_DONE: 'vg:main:seg-done',
  MAIN_TRACK_DONE: 'vg:main:track-done',
  MAIN_STREAM_DONE: 'vg:main:stream-done',
  MAIN_ERROR: 'vg:main:error',
  MAIN_RESPONSE: 'vg:main:response',
  // 页面身份整文件下载（直链被防盗链/CORS 拦住时走这条路）
  MAIN_FILE_CHUNK: 'vg:main:file-chunk',
  MAIN_FILE_DONE: 'vg:main:file-done',
  MAIN_FILE_ERROR: 'vg:main:file-error',
  MAIN_FILE_PROGRESS: 'vg:main:file-progress',

  ISO_REQUEST: 'vg:iso:request',
  ISO_RESPONSE: 'vg:iso:response',

  // 运行时消息
  CANDIDATES_ADD: 'vg:sw:candidates',
  FETCH_TEXT: 'vg:fetch-text',
  FETCH_STREAM: 'vg:fetch-stream',
  // 扩展直连抓分片（offscreen 自己 fetch，不经过页面；失败回退 FETCH_STREAM）
  FETCH_TRACKS_DIRECT: 'vg:fetch-tracks-direct',
  PROBE_MEDIA: 'vg:probe-media',
  PROBE_HEAD: 'vg:probe-head',
  RESCAN: 'vg:rescan',
  ABORT_TASK: 'vg:abort-task',
  CHUNK: 'vg:chunk',
  PROGRESS: 'vg:progress',
  TRACK_DONE: 'vg:track-done',
  STREAM_DONE: 'vg:stream-done',
  STREAM_ERROR: 'vg:stream-error',
  MERGE_REQ: 'vg:merge',
  MERGE_PROGRESS: 'vg:merge-progress',
  MERGE_DONE: 'vg:merge-done',
  MERGE_FAIL: 'vg:merge-fail',
  DOWNLOAD_TEXT: 'vg:download-text',
  DOWNLOAD_FILE: 'vg:download-file',
  // 取消任务：offscreen 收到后立刻中断在途 fetch、丢弃已攒数据，合并中的则终止 ffmpeg。
  // MERGE_CANCEL 是旧名，两个字符串 offscreen 都接，避免历史页面/缓存里的旧消息失效。
  CANCEL_TASK: 'vg:cancel-task',
  // 告诉 offscreen「这个任务开始抓了」：它据此起停滞计时，SW 被回收也不会漏判卡死
  WATCH_TASK: 'vg:watch-task',
  MERGE_CANCEL: 'vg:merge-cancel',
  WARMUP: 'vg:warmup',
  // 页面身份整文件下载
  FETCH_FILE: 'vg:fetch-file',
  FILE_BEGIN: 'vg:file-begin',
  FILE_CHUNK: 'vg:file-chunk',
  FILE_FINISH: 'vg:file-finish',
  FILE_DONE: 'vg:file-done',
  FILE_FAIL: 'vg:file-fail',
  FILE_COMPLETE: 'vg:file-complete',

  // UI
  UI_CANDIDATES: 'vg:ui:candidates',
  UI_PROBE_MEDIA: 'vg:ui:probe-media',
  UI_RESOLVE: 'vg:ui:resolve',
  UI_PREVIEW: 'vg:ui:preview',
  UI_START: 'vg:ui:start',
  UI_TASKS: 'vg:ui:tasks',
  UI_CANCEL: 'vg:ui:cancel',
  UI_REMOVE_TASK: 'vg:ui:remove-task',
  UI_CLEAR_TASKS: 'vg:ui:clear-tasks',
  UI_CLEAR_ALL: 'vg:ui:clear-all-tasks',
  UI_OPEN_PANEL: 'vg:ui:open-panel',
  UI_DOWNLOAD_SUBTITLE: 'vg:ui:download-subtitle'
};

export function envelope(type, payload) {
  return { ch: CH, type, payload };
}
