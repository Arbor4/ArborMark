/**
 * 活跃编辑器注册表：编辑态为 Milkdown（ProseMirror），源码态为 CodeMirror。
 * 工具栏与原生菜单命令通过统一接口分发到当前活跃编辑器。
 */
import type { EditorView } from "@codemirror/view";
import type { Editor } from "@milkdown/core";

export type ActiveEditor =
  | { kind: "cm6"; view: EditorView }
  | { kind: "milkdown"; editor: Editor }
  | null;

let active: ActiveEditor = null;

const userEditListeners = new Set<() => void>();

export function onUserEdit(fn: () => void): () => void {
  userEditListeners.add(fn);
  return () => {
    userEditListeners.delete(fn);
  };
}

export function notifyUserEdit() {
  for (const fn of userEditListeners) {
    try {
      fn();
    } catch {
      // 容错
    }
  }
}

export function setActiveEditor(a: ActiveEditor) {
  active = a;
}
export function getActiveEditor(): ActiveEditor {
  return active;
}
export function getMilkdown(): Editor | null {
  return active?.kind === "milkdown" ? active.editor : null;
}
export function getCm6(): EditorView | null {
  return active?.kind === "cm6" ? active.view : null;
}

let activeFlusher: (() => void) | null = null;

export function registerEditorFlusher(fn: (() => void) | null) {
  activeFlusher = fn;
}

export function flushActiveEditor() {
  try {
    activeFlusher?.();
  } catch {
    // 容错
  }
}

let programmaticScrollUntil = 0;

/** 标记即将执行程序化聚焦与滚动（搜索跳转、视图切换、大纲跳转），放行后续聚焦滚动。 */
export function allowProgrammaticFocusScroll(ms = 350) {
  programmaticScrollUntil = Math.max(programmaticScrollUntil, performance.now() + ms);
}

export function isProgrammaticFocusScrollAllowed(): boolean {
  return performance.now() < programmaticScrollUntil;
}

/** 读取当前活跃编辑器的垂直滚动偏移（供跳转历史后退/前进恢复）。 */
export function getActiveEditorScrollTop(): number {
  if (!active) return 0;
  try {
    if (active.kind === "milkdown") {
      const host = document.querySelector(".am-milkdown-host") as HTMLElement | null;
      return host?.parentElement?.scrollTop ?? 0;
    }
    return active.view.scrollDOM.scrollTop ?? 0;
  } catch {
    return 0;
  }
}