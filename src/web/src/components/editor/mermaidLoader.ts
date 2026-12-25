/**
 * Mermaid 图表引擎按需懒加载入口。
 * 仅在文档实际渲染到图表节点时动态 import("mermaid")，避免无图表文档首屏加载大型依赖。
 */
type MermaidApi = (typeof import("mermaid"))["default"];

let pending: Promise<MermaidApi> | null = null;

export function loadMermaid(): Promise<MermaidApi> {
  if (!pending) {
    pending = import("mermaid")
      .then((m) => m.default)
      .catch((err) => {
        pending = null;
        throw err;
      });
  }
  return pending;
}
