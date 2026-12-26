import { useCallback, useEffect, useRef, useState } from "react";
import {
  Files,
  ListTree,
  Search,
  Settings,
  PanelLeftClose,
  PanelLeft,
  PenLine,
  Code2,
  ChevronUp,
  ChevronDown,
  Sun,
  Moon,
  Monitor,
  Focus,
  AlignVerticalSpaceAround,
  Check,
} from "lucide-react";
import { useUi, BASE_EDITOR_FONT_SIZE, editorZoomPercent, type PanelId } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { useLang } from "@/bridge/i18n";
import { Tooltip } from "./common";
import { getCurrentThemeId, getThemeMode, setThemeMode, isDarkActive, subscribeThemes } from "@/theme/registry";
import { getPreviewKind } from "./editor/codemirror/codeLanguage";
import { pathUtil } from "@/bridge/fs";
import { formatShortcutById } from "@/bridge/shortcuts";
import { useSyncExternalStore } from "react";
import { shouldSuppressClick } from "./files/dragSession";

/* ── 活动栏：左侧图标导航（文件 / 大纲 / 搜索 / 设置） ─────────────────────── */

const ACTIVITY_ITEMS: { id: PanelId; label: string; icon: typeof Files; shortcutId: string }[] = [
  { id: "files", label: "文件", icon: Files, shortcutId: "view.filesPanel" },
  { id: "outline", label: "大纲", icon: ListTree, shortcutId: "view.outlinePanel" },
];

function withShortcut(label: string, shortcutId: string, sep = "  "): string {
  const sc = formatShortcutById(shortcutId);
  return sc ? `${label}${sep}${sc}` : label;
}

export function ActivityBar() {
  const panel = useUi((s) => s.panel);
  const sidebarVisible = useUi((s) => s.sidebarVisible);
  const setPanel = useUi((s) => s.setPanel);
  const openSettings = useUi((s) => s.openSettings);
  const globalSearchOpen = useUi((s) => s.globalSearchOpen);
  const setGlobalSearch = useUi((s) => s.setGlobalSearch);
  useUi((s) => s.prefs.customShortcuts);
  const { t } = useLang();

  return (
    <nav
      aria-label="主导航"
      className="am-glass am-no-print flex h-full w-[48px] shrink-0 flex-col items-center border-r border-line bg-app py-2"
    >
      <div className="flex flex-col gap-1">
        {ACTIVITY_ITEMS.map((item) => {
          const active = panel === item.id && sidebarVisible;
          const Icon = item.icon;
          return (
            <Tooltip key={item.id} label={withShortcut(t(`nav.${item.id}`), item.shortcutId)} side="right">
              <button
                aria-label={t(`nav.${item.id}`)}
                aria-pressed={active}
                onClick={() => setPanel(item.id)}
                className={`relative flex h-9 w-9 items-center justify-center rounded-lg transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
                  active
                    ? "bg-active text-ink"
                    : "text-ink-muted hover:bg-hover hover:text-ink"
                }`}
              >
                {active && (
                  <span className="absolute -left-[6px] top-2 bottom-2 w-[2px] rounded-[1px] bg-accent" />
                )}
                <Icon size={16} strokeWidth={1.5} />
              </button>
            </Tooltip>
          );
        })}
        <Tooltip label={withShortcut(t("nav.search"), "file.globalSearch")} side="right">
          <button
            aria-label={t("nav.search")}
            aria-pressed={globalSearchOpen}
            onClick={() => setGlobalSearch(true)}
            className={`relative flex h-9 w-9 items-center justify-center rounded-lg transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
              globalSearchOpen
                ? "bg-active text-ink"
                : "text-ink-muted hover:bg-hover hover:text-ink"
            }`}
          >
            {globalSearchOpen && (
              <span className="absolute -left-[6px] top-2 bottom-2 w-[2px] rounded-[1px] bg-accent" />
            )}
            <Search size={16} strokeWidth={1.5} />
          </button>
        </Tooltip>
      </div>
      <div className="flex-1" />
      <div className="flex flex-col gap-1">
        <ThemeModeButton />
        <Tooltip label={withShortcut(t("nav.settings"), "view.preferences")} side="right">
          <button
            aria-label={t("nav.settings")}
            onClick={() => openSettings()}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted transition-[background-color,color,transform] duration-150 hover:bg-hover hover:text-ink active:scale-[0.97]"
          >
            <Settings size={16} strokeWidth={1.5} />
          </button>
        </Tooltip>
      </div>
    </nav>
  );
}

function ThemeModeButton() {
  const mode = useSyncExternalStore(subscribeThemes, getThemeMode);
  const dark = useSyncExternalStore(subscribeThemes, isDarkActive);
  const { t } = useLang();
  const next = mode === "system" ? "light" : mode === "light" ? "dark" : "system";
  const label = mode === "system" ? t("theme.system") : mode === "light" ? t("theme.light") : t("theme.dark");
  const Icon = mode === "system" ? Monitor : dark ? Moon : Sun;
  return (
    <Tooltip label={`${label} · ${t("theme.switch")}`} side="right">
      <button
        aria-label={`${t("nav.appearance")}: ${label}`}
        onClick={() => setThemeMode(next)}
        className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted transition-[background-color,color,transform] duration-150 hover:bg-hover hover:text-ink active:scale-[0.97]"
      >
        <Icon size={16} strokeWidth={1.5} />
      </button>
    </Tooltip>
  );
}

/* ── 侧边栏容器 + 宽度拖拽 ────────────────────────────────────────────────── */

export function Sidebar({ children }: { children: React.ReactNode }) {
  const visible = useUi((s) => s.sidebarVisible);
  const width = useUi((s) => s.sidebarWidth);
  const setWidth = useUi((s) => s.setSidebarWidth);
  const dragging = useRef(false);
  const asideRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(width);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      dragging.current = true;
      pendingRef.current = useUi.getState().sidebarWidth;
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      // 拖拽期关闭宽度过渡，直接写 DOM，保证跟手
      if (asideRef.current) asideRef.current.style.transition = "none";
    },
    [],
  );
  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return;
    // 活动栏宽 48px；拖拽期只写 DOM，不触发 React 渲染/持久化
    const w = Math.min(480, Math.max(200, e.clientX - 48));
    pendingRef.current = w;
    if (asideRef.current) asideRef.current.style.width = `${w}px`;
    if (innerRef.current) {
      innerRef.current.style.width = `${w}px`;
      innerRef.current.style.minWidth = `${w}px`;
    }
  }, []);
  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging.current) return;
      dragging.current = false;
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (asideRef.current) asideRef.current.style.transition = "";
      setWidth(pendingRef.current); // 释放时一次性提交 + 持久化
    },
    [setWidth],
  );

  return (
    <aside
      ref={asideRef}
      data-sidebar="1"
      aria-label="侧边栏"
      inert={!visible}
      className="am-glass am-no-print relative flex shrink-0 flex-col overflow-hidden border-r border-line bg-panel transition-[width] duration-200 ease-out select-none"
      style={{ width: visible ? width : 0, borderRightWidth: visible ? 1 : 0 }}
    >
      <div ref={innerRef} className="flex h-full flex-col" style={{ width, minWidth: width }}>
        {children}
      </div>
      {visible && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧边栏宽度"
          className="absolute -right-[3px] top-0 z-20 h-full w-[6px] cursor-col-resize hover:bg-accent/30 active:bg-accent/50"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={() => setWidth(256)}
        />
      )}
    </aside>
  );
}

/* ── 面板头部 ─────────────────────────────────────────────────────────────── */

export function PanelHeader({
  title,
  actions,
}: {
  title: string;
  actions?: React.ReactNode;
}) {
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  useUi((s) => s.prefs.customShortcuts);
  const { t } = useLang();
  return (
    <header className="flex h-10 shrink-0 items-center gap-1 border-b border-line pl-3 pr-2">
      <h2 className="flex-1 truncate text-[13px] font-medium text-ink">
        {title}
      </h2>
      {actions}
      <Tooltip label={withShortcut(t("收起侧边栏"), "view.toggleSidebar")}>
        <button
          aria-label={t("收起侧边栏")}
          onClick={toggleSidebar}
          className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
        >
          <PanelLeftClose size={16} strokeWidth={1.5} />
        </button>
      </Tooltip>
    </header>
  );
}

/* ── 状态栏 ───────────────────────────────────────────────────────────────── */

export function StatusBar() {
  const activePath = useWorkspace((s) => s.activePath);
  const content = useWorkspace((s) => s.content);
  const dirty = useWorkspace((s) => s.dirty);
  const [savedFlash, setSavedFlash] = useState(false);
  const prevDirty = useRef(dirty);
  useEffect(() => {
    if (prevDirty.current && !dirty) {
      setSavedFlash(true);
      const timer = setTimeout(() => setSavedFlash(false), 1600);
      prevDirty.current = dirty;
      return () => clearTimeout(timer);
    }
    prevDirty.current = dirty;
  }, [dirty]);
  const editorMode = useUi((s) => s.editorMode);
  const setEditorMode = useUi((s) => s.setEditorMode);
  const statusBarVisible = useUi((s) => s.statusBarVisible);
  const wordCountVisible = useUi((s) => s.wordCountVisible);
  const sidebarVisible = useUi((s) => s.sidebarVisible);
  const railVisible = useUi((s) => s.railVisible);
  const toggleChrome = useUi((s) => s.toggleChrome);
  const toolbarVisible = useUi((s) => s.toolbarVisible);
  const toggleToolbar = useUi((s) => s.toggleToolbar);
  const focusMode = useUi((s) => s.focusMode);
  const toggleFocus = useUi((s) => s.toggleFocusMode);
  const typewriter = useUi((s) => s.typewriterMode);
  const toggleTypewriter = useUi((s) => s.toggleTypewriterMode);
  const fontSize = useUi((s) => s.fontSize);
  const setFontSize = useUi((s) => s.setFontSize);
  const bumpEditorZoomHud = useUi((s) => s.bumpEditorZoomHud);
  const metric = useUi((s) => s.prefs.statusMetric ?? "words");
  const wordsPerMinute = Math.max(50, Number(useUi((s) => s.prefs.wordsPerMinute ?? 300)) || 300);
  const setPref = useUi((s) => s.setPref);
  useUi((s) => s.prefs.customShortcuts);
  const { t } = useLang();
  const chromeVisible = sidebarVisible || railVisible;

  const [metricOpen, setMetricOpen] = useState(false);
  const metricRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!metricOpen) return;
    const onDown = (e: MouseEvent) => { if (metricRef.current && !metricRef.current.contains(e.target as Node)) setMetricOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMetricOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [metricOpen]);

  // 性能优化：字数分词与行数统计在浏览器空闲调度（requestIdleCallback）或微防抖计算，杜绝打字主线程卡顿
  const [metrics, setMetrics] = useState(() => ({
    words: countWords(content),
    chars: content.length,
    lines: content ? content.split("\n").length : 0,
  }));

  useEffect(() => {
    let cancelled = false;
    let handle: ReturnType<typeof setTimeout> | number | null = null;

    const compute = () => {
      if (cancelled) return;
      const w = countWords(content);
      const c = content.length;
      const l = content ? content.split("\n").length : 0;
      setMetrics({ words: w, chars: c, lines: l });
    };

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      handle = (window as Window & { requestIdleCallback: (cb: () => void, opts: { timeout: number }) => number }).requestIdleCallback(compute, { timeout: 350 });
    } else {
      handle = setTimeout(compute, 200);
    }

    return () => {
      cancelled = true;
      if (typeof window !== "undefined" && "cancelIdleCallback" in window && typeof handle === "number") {
        (window as Window & { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(handle);
      } else if (handle) {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      }
    };
  }, [content]);

  const { words, chars, lines } = metrics;
  const readMinutes = Math.max(1, Math.round(words / wordsPerMinute));
  const metricLabel = metric === "chars" ? `${chars} ${t("status.chars")}` : metric === "lines" ? `${lines} ${t("status.lines")}` : `${words} ${t("status.words")}`;
  const previewName = activePath ? pathUtil.name(activePath) : "";
  const previewKind = getPreviewKind(previewName);
  const isPreview = previewKind !== null;

  if (!statusBarVisible) return null;

  const quickBtn = (active: boolean) =>
    `flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-[background-color,color] duration-150 hover:bg-hover ${active ? "bg-accent-soft text-accent" : "text-ink-muted hover:text-ink"}`;

  return (
    <footer className="am-no-print pointer-events-none absolute inset-x-0 bottom-0 z-30 flex h-8 items-center justify-between border-t border-line bg-editor/95 px-3 text-[12px] text-ink-muted">
      {/* 左下角：默认隐藏，悬停该区域显现 */}
      <div className="group pointer-events-auto flex items-center gap-1 rounded-md py-0.5">
        <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
          <Tooltip label={withShortcut(chromeVisible ? t("status.collapseSidebar") : t("status.expandSidebar"), "view.toggleChrome")} side="top">
            <button
              aria-label={chromeVisible ? t("status.collapseSidebar") : t("status.expandSidebar")}
              aria-pressed={chromeVisible}
              onClick={toggleChrome}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
            >
              {chromeVisible ? <PanelLeftClose size={14} strokeWidth={1.5} /> : <PanelLeft size={14} strokeWidth={1.5} />}
            </button>
          </Tooltip>
          <Tooltip label={withShortcut(editorMode === "edit" ? t("status.toggleSource") : t("status.toggleEdit"), "view.toggleSource")} side="top">
            <button
              aria-label={editorMode === "edit" ? t("status.toggleSource") : t("status.toggleEdit")}
              onClick={() => setEditorMode(editorMode === "edit" ? "source" : "edit")}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-accent transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
            >
              {editorMode === "edit" ? <PenLine size={14} strokeWidth={1.5} /> : <Code2 size={14} strokeWidth={1.5} />}
            </button>
          </Tooltip>
          <Tooltip label={toolbarVisible ? t("status.collapseToolbar") : t("status.expandToolbar")} side="top">
            <button
              aria-label={toolbarVisible ? t("status.collapseToolbar") : t("status.expandToolbar")}
              aria-pressed={toolbarVisible}
              onClick={toggleToolbar}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
            >
              {toolbarVisible ? <ChevronUp size={14} strokeWidth={1.5} /> : <ChevronDown size={14} strokeWidth={1.5} />}
            </button>
          </Tooltip>
        </div>
      </div>
      {/* 右下角：快捷开关 + 单指标字数（点击展开详情） */}
      <div className="group pointer-events-auto flex items-center gap-1">
        {activePath && (
          <span className="hidden max-w-[180px] truncate px-1.5 text-ink-muted xl:inline" title={activePath}>
            {activePath.split("/").pop()}
          </span>
        )}
        <div
          className={`flex items-center gap-1 overflow-hidden transition-opacity duration-150 ${
            focusMode || typewriter
              ? "visible max-w-[76px] opacity-100"
              : "invisible max-w-0 opacity-0 group-hover:visible group-hover:max-w-[76px] group-hover:opacity-100"
          }`}
        >
          <Tooltip label={withShortcut(t("status.focus"), "view.focusMode", " ")} side="top">
            <button aria-label={t("status.focus")} aria-pressed={focusMode} onClick={toggleFocus} className={quickBtn(focusMode)}>
              <Focus size={14} strokeWidth={1.5} />
            </button>
          </Tooltip>
          <Tooltip label={withShortcut(t("status.typewriter"), "view.typewriterMode", " ")} side="top">
            <button aria-label={t("status.typewriter")} aria-pressed={typewriter} onClick={toggleTypewriter} className={quickBtn(typewriter)}>
              <AlignVerticalSpaceAround size={14} strokeWidth={1.5} />
            </button>
          </Tooltip>
        </div>
        {savedFlash && !isPreview && (
          <span className="am-pop-in flex items-center gap-1 px-1.5 text-[12px] text-ok" aria-live="polite">
            <Check size={12} strokeWidth={1.5} /> {t("已保存")}
          </span>
        )}
        {!isPreview && fontSize !== BASE_EDITOR_FONT_SIZE && (
          <Tooltip label={`${editorZoomPercent(fontSize)}% (${fontSize}px) · 点击重置为 100%`} side="top">
            <button
              type="button"
              data-testid="statusbar-zoom-pill"
              onClick={() => {
                setFontSize(BASE_EDITOR_FONT_SIZE);
                bumpEditorZoomHud();
              }}
              className="flex h-6 shrink-0 items-center rounded-md px-2 font-mono text-[12px] tabular-nums text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
            >
              {editorZoomPercent(fontSize)}%
            </button>
          </Tooltip>
        )}
        {isPreview && (
          <span className="px-2 text-[12px] text-ink-muted">
            {previewKind === "image" ? t("图片预览")
              : previewKind === "pdf" ? "PDF"
              : previewKind === "video" ? t("视频预览")
              : previewKind === "audio" ? t("音频预览")
              : t("不支持的文件类型")}
          </span>
        )}
        {wordCountVisible && !isPreview && (
          <div ref={metricRef} className="relative">
            <button
              aria-label={t("status.metric")}
              aria-expanded={metricOpen}
              onClick={() => setMetricOpen((v) => !v)}
              className="flex h-6 shrink-0 items-center gap-1 rounded-md px-2 font-mono text-[12px] tabular-nums text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
            >
              {metricLabel}
              <ChevronUp size={12} strokeWidth={1.5} className={`opacity-60 transition-transform duration-150 ${metricOpen ? "" : "rotate-180"}`} />
            </button>
            {metricOpen && (
              <div className="am-pop-in absolute bottom-8 right-0 z-40 w-[176px] rounded-xl border border-line bg-elevated p-1 shadow-menu">
                {([["words", `${words} ${t("status.words")}`], ["chars", `${chars} ${t("status.chars")}`], ["lines", `${lines} ${t("status.lines")}`]] as const).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => { setPref("statusMetric", key); setMetricOpen(false); }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left font-mono text-[12px] tabular-nums transition-[background-color,color] duration-150 hover:bg-hover ${metric === key ? "text-accent" : "text-ink"}`}
                  >
                    {label}
                    {metric === key && <Check size={14} strokeWidth={1.5} />}
                  </button>
                ))}
                <div className="mx-2 my-1 h-px bg-line" />
                <p className="px-2.5 py-1 text-[12px] tabular-nums text-ink-muted">{t("status.readMin", { n: readMinutes })}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </footer>
  );
}

function countWords(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const latin = (text.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ").match(/[A-Za-z0-9_'-]+/g) || []).length;
  return cjk + latin;
}

/* 窗口焦点时刷新文件树（外部改动兜底） */
export function useFocusRefresh() {
  const refresh = useWorkspace((s) => s.refresh);
  useEffect(() => {
    const onFocus = () => {
      // 拖拽移动或工作区加载/切换期间严禁并发刷新，避免旧目录结果覆盖新工作区树
      if (shouldSuppressClick() || useWorkspace.getState().loading) return;
      void refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
}