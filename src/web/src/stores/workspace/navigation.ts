/**
 * 文档标签页与浏览历史（前进 / 后退）的纯状态转换工具。
 * 保持零副作用，便于在工作区 store 中统一重映射、清理与截断。
 */
export interface NavEntry {
  path: string;
  scrollTop: number;
}

export const MAX_NAV_HISTORY = 50;
export const MAX_CLOSED_TABS = 20;

export function pushTab(tabs: string[], path: string): string[] {
  if (!path || tabs.includes(path)) return tabs;
  return [...tabs, path];
}

export function pushClosedTab(closed: string[], path: string): string[] {
  if (!path || path.startsWith("help://")) return closed;
  const next = [...closed.filter((p) => p !== path), path];
  return next.length > MAX_CLOSED_TABS ? next.slice(next.length - MAX_CLOSED_TABS) : next;
}

export function removeTab(
  tabs: string[],
  path: string,
): { nextTabs: string[]; fallbackPath: string | null } {
  const idx = tabs.indexOf(path);
  if (idx < 0) return { nextTabs: tabs, fallbackPath: tabs[tabs.length - 1] ?? null };
  const nextTabs = tabs.filter((p) => p !== path);
  if (nextTabs.length === 0) return { nextTabs, fallbackPath: null };
  // 优先激活右侧标签；若关闭的是末尾标签则回退到左侧标签
  const fallbackIdx = Math.min(idx, nextTabs.length - 1);
  return { nextTabs, fallbackPath: nextTabs[fallbackIdx] ?? null };
}

export function reorderTabs(tabs: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= tabs.length || to >= tabs.length) {
    return tabs;
  }
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function updateNavScrollTop(
  history: NavEntry[],
  index: number,
  scrollTop: number,
): NavEntry[] {
  if (index < 0 || index >= history.length) return history;
  const cur = history[index];
  const safeTop = Math.max(0, Math.round(scrollTop));
  if (cur.scrollTop === safeTop) return history;
  const next = [...history];
  next[index] = { ...cur, scrollTop: safeTop };
  return next;
}

export function pushNavHistory(
  history: NavEntry[],
  index: number,
  path: string,
): { navHistory: NavEntry[]; navIndex: number } {
  if (!path) return { navHistory: history, navIndex: index };
  const base = index >= 0 ? history.slice(0, index + 1) : [];
  if (base.length > 0 && base[base.length - 1].path === path) {
    return { navHistory: base, navIndex: base.length - 1 };
  }
  const next = [...base, { path, scrollTop: 0 }];
  if (next.length > MAX_NAV_HISTORY) {
    const trimmed = next.slice(next.length - MAX_NAV_HISTORY);
    return { navHistory: trimmed, navIndex: trimmed.length - 1 };
  }
  return { navHistory: next, navIndex: next.length - 1 };
}

export function remapNavAndTabs(
  tabs: string[],
  closed: string[],
  history: NavEntry[],
  index: number,
  remap: (p: string) => string,
): {
  openTabs: string[];
  closedTabs: string[];
  navHistory: NavEntry[];
  navIndex: number;
} {
  return {
    openTabs: Array.from(new Set(tabs.map(remap))),
    closedTabs: Array.from(new Set(closed.map(remap))),
    navHistory: history.map((entry) => ({ ...entry, path: remap(entry.path) })),
    navIndex: index,
  };
}

export function pruneNavAndTabs(
  tabs: string[],
  closed: string[],
  history: NavEntry[],
  index: number,
  isGone: (p: string) => boolean,
): {
  openTabs: string[];
  closedTabs: string[];
  navHistory: NavEntry[];
  navIndex: number;
} {
  const openTabs = tabs.filter((p) => !isGone(p));
  const closedTabs = closed.filter((p) => !isGone(p));
  const navHistory: NavEntry[] = [];
  let removedBeforeOrAt = 0;
  history.forEach((entry, i) => {
    if (isGone(entry.path)) {
      if (i <= index) removedBeforeOrAt++;
      return;
    }
    if (navHistory.length > 0 && navHistory[navHistory.length - 1].path === entry.path) {
      if (i <= index) removedBeforeOrAt++;
      return;
    }
    navHistory.push(entry);
  });
  const navIndex = navHistory.length === 0 ? -1 : Math.max(0, Math.min(navHistory.length - 1, index - removedBeforeOrAt));
  return { openTabs, closedTabs, navHistory, navIndex };
}
