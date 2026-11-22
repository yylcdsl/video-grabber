// 站点专用适配器注册表（v1 为空，全部走通用抓取层）。
// 未来新增站点：实现 detect / getCandidates / enrichManifest / getSubtitles，
// 在 ADAPTERS 中注册即可，通用管线无需改动。

export const ADAPTERS = [
  // 示例（未启用）：
  // {
  //   id: 'example',
  //   match(url) { return /example\.com/.test(url); },
  //   async getCandidates(pageContext) { return []; }
  // }
];

export function matchAdapter(url) {
  for (const adapter of ADAPTERS) {
    try {
      if (adapter.match(url)) return adapter;
    } catch (e) {
      /* ignore */
    }
  }
  return null;
}
