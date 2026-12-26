/**
 * 编辑器顶部导航与多标签页栏：
 * - 左侧提供文档浏览历史「后退 / 前进」按钮（支持 ⌘[ / ⌘] 与鼠标侧键）；
 * - 中间支持多标签切换、未保存圆点指示、中键关闭、拖拽排序、同名文件父目录消歧及右键菜单。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LocateFixed, X, Copy, FolderSearch, XCircle } from "lucide-react";
import { useWorkspace } from "@/stores/workspace";
import { useUi } from "@/stores/ui";
import { pathUtil } from "@/bridge/fs";
import { writeClipboardText } from "@/bridge/clipboard";
import { ContextMenu, Tooltip, type MenuItem } from "../common";

const isMac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent);

function displayLabel(path: string): string {
  if (path.startsWith("help://")) return path.slice("help://".length);
  if (path.startsWith("untitled://")) return path.slice("untitled://".length) || "未命名.md";
  return pathUtil.name(path) || path;
}

export function EditorTabBar() {
  const openTabs = useWorkspace((s) => s.openTabs);
  const activePath = useWorkspace((s) => s.activePath);
  const dirty = useWorkspace((s) => s.dirty);
  const navHistory = useWorkspace((s) => s.navHistory);
  const navIndex = useWorkspace((s) => s.navIndex);
  const openTab = useWorkspace((s) => s.openTab);
  const goBack = useWorkspace((s) => s.goBack);
  const goForward = useWorkspace((s) => s.goForward);
  const closeTab = useWorkspace((s) => s.closeTab);
  const closeOtherTabs = useWorkspace((s) => s.closeOtherTabs);
  const closeAllTabs = useWorkspace((s) => s.closeAllTabs);
  const reorderTab = useWorkspace((s) => s.reorderTab);
  const expandTo = useWorkspace((s) => s.expandTo);
  const selectOnly = useWorkspace((s) => s.selectOnly);
  const showPanel = useUi((s) => s.showPanel);
  const toast = useUi((s) => s.toast);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; path: string } | null>(null);

  const scrollTabIntoView = useCallback(
    (path: string, behavior: ScrollBehavior = "smooth", center = false) => {
      const scroller = scrollerRef.current;
      const tab = tabRefs.current.get(path);
      if (!scroller || !tab) return;
      const scrollerWidth = scroller.clientWidth;
      const tabLeft = tab.offsetLeft;
      const tabWidth = tab.offsetWidth;
      const tabRight = tabLeft + tabWidth;
      const currentLeft = scroller.scrollLeft;

      let nextLeft: number | null = null;
      if (center) {
        nextLeft = tabLeft - (scrollerWidth - tabWidth) / 2;
      } else if (tabLeft < currentLeft + 8) {
        nextLeft = tabLeft - 12;
      } else if (tabRight > currentLeft + scrollerWidth - 8) {
        nextLeft = tabRight - scrollerWidth + 12;
      }
      if (nextLeft === null) return;
      const maxScroll = Math.max(0, scroller.scrollWidth - scrollerWidth);
      scroller.scrollTo({ left: Math.max(0, Math.min(maxScroll, nextLeft)), behavior });
    },
    [],
  );

  // 打开新文件或切换激活标签时，自动横向滚动标签栏确保对应标签完整可见
  useEffect(() => {
    if (!activePath) return;
    const raf = requestAnimationFrame(() => scrollTabIntoView(activePath, "smooth", false));
    return () => cancelAnimationFrame(raf);
  }, [activePath, openTabs.length, scrollTabIntoView]);

  const locateCurrentFile = () => {
    if (!activePath) return;
    scrollTabIntoView(activePath, "smooth", true);
  };

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of openTabs) {
      const name = displayLabel(p);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k));
  }, [openTabs]);

  if (openTabs.length === 0) return null;

  const canBack = navIndex > 0;
  const canForward = navIndex >= 0 && navIndex < navHistory.length - 1;
  const backHint = isMac ? "后退  ⌘[" : "后退  Alt+←";
  const fwdHint = isMac ? "前进  ⌘]" : "前进  Alt+→";

  const handleActivate = (path: string) => {
    if (path === activePath) return;
    void openTab(path);
  };

  const menuItems: MenuItem[] = ctx
    ? [
        { id: "close", label: "关闭标签", icon: <X size={13} />, run: () => void closeTab(ctx.path) },
        {
          id: "close-others",
          label: "关闭其他标签",
          disabled: openTabs.length <= 1,
          run: () => void closeOtherTabs(ctx.path),
        },
        { id: "close-all", label: "关闭全部标签", icon: <XCircle size={13} />, run: () => void closeAllTabs() },
        { id: "sep-1", label: "", separator: true },
        {
          id: "copy-path",
          label: "复制路径",
          icon: <Copy size={13} />,
          run: () => {
            void writeClipboardText(ctx.path).then((ok) => {
              toast(ok ? "已复制路径" : "复制失败", ok ? "success" : "danger");
            });
          },
        },
        {
          id: "reveal",
          label: "在侧边栏中定位",
          icon: <FolderSearch size={13} />,
          disabled: ctx.path.startsWith("help://") || ctx.path.startsWith("untitled://"),
          run: () => {
            showPanel("files");
            void expandTo(ctx.path);
            selectOnly(ctx.path);
          },
        },
      ]
    : [];

  return (
    <div
      data-testid="editor-tab-bar"
      className="am-no-print flex h-10 shrink-0 items-center border-b border-line bg-panel px-2 select-none"
    >
      <div className="flex shrink-0 items-center gap-0.5 pr-1">
        <Tooltip label={backHint} side="bottom">
          <button
            type="button"
            aria-label="后退"
            disabled={!canBack}
            onClick={() => void goBack()}
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronLeft size={16} strokeWidth={1.5} />
          </button>
        </Tooltip>
        <Tooltip label="定位当前文件" side="bottom">
          <button
            type="button"
            aria-label="定位当前文件"
            disabled={!activePath}
            onClick={() => locateCurrentFile()}
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <LocateFixed size={16} strokeWidth={1.5} />
          </button>
        </Tooltip>
        <Tooltip label={fwdHint} side="bottom">
          <button
            type="button"
            aria-label="前进"
            disabled={!canForward}
            onClick={() => void goForward()}
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronRight size={16} strokeWidth={1.5} />
          </button>
        </Tooltip>
      </div>
      <div className="mx-1 h-4 w-px shrink-0 bg-line" />
      <div
        ref={scrollerRef}
        role="tablist"
        aria-label="已打开文档标签页"
        onWheel={(e) => {
          const el = scrollerRef.current;
          if (!el || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
          el.scrollLeft += e.deltaY;
        }}
        className="am-tab-scroller flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1 py-1"
      >
        {openTabs.map((tabPath, idx) => {
          const active = tabPath === activePath;
          const label = displayLabel(tabPath);
          const showDir = duplicateNames.has(label) && !tabPath.startsWith("help://") && !tabPath.startsWith("untitled://");
          const parentName = showDir ? pathUtil.name(pathUtil.parent(tabPath)) : "";
          const showDirty = active && dirty;
          const isOver = overIdx === idx && dragIdx !== null && dragIdx !== idx;

          return (
            <div
              key={tabPath}
              ref={(el) => {
                if (el) tabRefs.current.set(tabPath, el);
                else tabRefs.current.delete(tabPath);
              }}
              role="tab"
              aria-selected={active}
              draggable
              title={tabPath}
              onClick={() => handleActivate(tabPath)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  void closeTab(tabPath);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCtx({ x: e.clientX, y: e.clientY, path: tabPath });
              }}
              onDragStart={(e) => {
                setDragIdx(idx);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", tabPath);
              }}
              onDragOver={(e) => {
                if (dragIdx === null) return;
                e.preventDefault();
                setOverIdx(idx);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIdx !== null && dragIdx !== idx) reorderTab(dragIdx, idx);
                setDragIdx(null);
                setOverIdx(null);
              }}
              onDragEnd={() => {
                setDragIdx(null);
                setOverIdx(null);
              }}
              className={`group relative flex h-7 max-w-[220px] min-w-[92px] shrink-0 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-[13px] transition-[background-color,color,border-color] duration-150 ${
                active
                  ? "border-line bg-editor font-medium text-ink"
                  : "border-transparent bg-transparent text-ink-secondary hover:bg-hover hover:text-ink"
              } ${isOver ? "ring-1 ring-accent" : ""}`}
            >
              {active && (
                <span className="pointer-events-none absolute inset-x-2.5 -bottom-[1px] h-[2px] rounded-[1px] bg-accent" />
              )}
              <span className="min-w-0 flex-1 truncate">
                {label}
                {parentName && <span className="ml-1.5 text-[11px] font-normal text-ink-muted">{parentName}</span>}
              </span>
              <button
                type="button"
                aria-label={`关闭 ${label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(tabPath);
                }}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-ink-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
              >
                {showDirty ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-accent group-hover:hidden" />
                ) : null}
                <X size={12} strokeWidth={1.5} className={showDirty ? "hidden group-hover:block" : "opacity-0 group-hover:opacity-100"} />
              </button>
            </div>
          );
        })}
      </div>
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={menuItems} onClose={() => setCtx(null)} />}
    </div>
  );
}
