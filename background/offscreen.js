// offscreen 文档管理：ffmpeg.wasm 的运行容器。

let creating = null;

export async function ensureOffscreen() {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT']
    });
    if (contexts && contexts.length) return;
  } else if (chrome.offscreen.hasDocument) {
    if (await chrome.offscreen.hasDocument()) return;
  }

  if (creating) {
    await creating;
    return;
  }
  creating = chrome.offscreen
    .createDocument({
      url: 'offscreen/index.html',
      reasons: ['BLOBS', 'WORKERS'],
      justification: '使用 ffmpeg.wasm 在本地合并音视频分片'
    })
    .catch((e) => {
      if (!String(e.message || e).includes('single offscreen')) throw e;
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

export async function sendToOffscreen(message) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage(message);
}

// 确保 offscreen 的监听器已经就绪（避免首批分片丢失）
export async function waitOffscreenReady(attempts = 8) {
  await ensureOffscreen();
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await chrome.runtime.sendMessage({ ch: 'vg', type: 'vg:warmup', payload: {} });
      if (res && res.ok) return true;
    } catch (e) {
      /* not ready */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('合并模块未就绪，请稍后重试');
}
