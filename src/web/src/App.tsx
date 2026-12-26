import { lazy, Suspense, useEffect, useState } from "react";
import { useUi, MIN_EDITOR_FONT_SIZE, MAX_EDITOR_FONT_SIZE } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { useSearch } from "@/stores/search";
import { useLightbox } from "@/stores/lightbox";
import { useUpdater } from "@/stores/updater";
import { initThemes } from "@/theme/registry";
import { ActivityBar, Sidebar, StatusBar, useFocusRefresh } from "@/components/layout";
import { installOutlineSync } from "@/components/editor/outlineSync";
import { TitleBar } from "@/chrome/TitleBar";
import { installFindSync } from "@/components/editor/findSync";
import { useFind } from "@/stores/find";
import { FilePanel } from "@/components/files/FilePanel";
import { OutlinePanel } from "@/components/outline/OutlinePanel";
import { EditorArea } from "@/components/editor/EditorArea";
import { selection, stylize, tableEdit, UserOp } from "@/components/editor/editorCommands";
import { ConfirmDialog, Toasts } from "@/components/common";
import { isTauri, invoke, listen } from "@/bridge/ipc";
import { installGlobalErrorLogging } from "@/bridge/logger";
import { fs, pathUtil } from "@/bridge/fs";
import { toClientPoint, sidebarElementAt, dragSession } from "@/components/files/dragSession";
import { IS_MAC, getShortcutCombo, isShortcutCustomized, matchesCombo, resolveEventKey } from "@/bridge/shortcuts";

const SettingsPanel = lazy(() => import("@/components/settings/SettingsPanel").then((m) => ({ default: m.SettingsPanel })));
const QuickOpen = lazy(() => import("@/components/QuickOpen").then((m) => ({ default: m.QuickOpen })));
const GlobalSearchModal = lazy(() => import("@/components/GlobalSearchModal").then((m) => ({ default: m.GlobalSearchModal })));
const ImageLightbox = lazy(() => import("@/components/ImageLightbox").then((m) => ({ default: m.ImageLightbox })));
const Onboarding = lazy(() => import("@/components/Onboarding").then((m) => ({ default: m.Onboarding })));
const UpdateModal = lazy(() => import("@/components/UpdateModal").then((m) => ({ default: m.UpdateModal })));

export default function App() {
  const panel = useUi((s) => s.panel);
  const railVisible = useUi((s) => s.railVisible);
  const settingsOpen = useUi((s) => s.settingsOpen);
  const quickOpenOpen = useUi((s) => s.quickOpenOpen);
  const globalSearchOpen = useUi((s) => s.globalSearchOpen);
  const lightboxOpen = useLightbox((s) => s.open);
  const updateModalOpen = useUpdater((s) => s.modalOpen);
  const [onboardingMode, setOnboardingMode] = useState<"closed" | "auto" | "manual">(() => {
    try {
      return localStorage.getItem("arbor.onboarded") !== "1" ? "auto" : "closed";
    } catch {
      return "closed";
    }
  });
  const activePath = useWorkspace((s) => s.activePath);
  const dirty = useWorkspace((s) => s.dirty);
  useFocusRefresh();

  useEffect(() => {
    const onShow = () => setOnboardingMode("manual");
    window.addEventListener("am:onboarding", onShow);
    return () => window.removeEventListener("am:onboarding", onShow);
  }, []);

  /* 文件状态只体现在窗口标题：未保存加 ● 前缀（状态栏不展示） */
  useEffect(() => {
    const name = activePath ? activePath.split("/").pop() : "";
    fs.setTitle(`${dirty ? "● " : ""}${name ? `${name} — ` : ""}ArborMark`);
  }, [activePath, dirty]);

  /* 启动：主题 → 界面缩放 → 工作区（Tauri 下回报渲染层就绪并消费启动参数 targetFile） */
  useEffect(() => {
    installGlobalErrorLogging();
    const z = Number(useUi.getState().prefs.uiZoom ?? 100);
    if (z !== 100) document.documentElement.style.zoom = `${z}%`;
    initThemes().then(async () => {
      const ws = useWorkspace.getState();
      if (isTauri()) {
        // 就绪回报：触发 Rust 侧 show() + flush_pending_switch（挂起的启动/恢复文档）。
        invoke("app.rendererReady", { hasFile: false, hasEditor: true, title: document.title }).catch(() => {});
        // 命令行/访达双击传入的文件：优先于会话恢复，直接打开（openPath 自带挂载父目录）。
        // （Rust setup 已把 launch_file 挂成 pending target；通道返回空串表示无。）
        let target = "";
        try {
          target = String(await invoke<string>("app.launchFile") ?? "");
        } catch {
          /* 通道缺失时静默回退到会话恢复 */
        }
        if (target) {
          await useWorkspace.getState().openPath(target).catch(() => {});
        } else {
          await ws.openDefault();
        }
        return;
      }
      ws.openDefault();
    });
  }, []);

  /* 启动后延迟静默检查更新（受通用设置「自动检查更新」控制） */
  useEffect(() => {
    const timer = setTimeout(() => {
      if (useUi.getState().prefs.autoCheckUpdate === false) return;
      useUpdater.getState().checkForUpdates(false).catch(() => {});
    }, 2500);
    return () => clearTimeout(timer);
  }, []);

  /* 编辑区 ↔ 大纲 滚动联动（全局捕获 scroll，模式切换无需重绑） */
  useEffect(() => installOutlineSync(), []);

  /* Tauri 窗口关闭握手：存在未保存改动时先提示保存，避免直接关闭丢稿 */
  useEffect(() => {
    if (!isTauri()) return;
    let closing = false;
    window.onbeforeunload = ((e?: BeforeUnloadEvent) => {
      if (e) return;
      if (closing) return;
      closing = true;
      void (async () => {
        const ok = await useWorkspace.getState().ensureSavedBeforeExit();
        if (ok) {
          const { activePath, rootPath } = useWorkspace.getState();
          await invoke("app.onCloseWin", {
            filePath: activePath && !activePath.startsWith("help://") && !activePath.startsWith("untitled://") ? activePath : null,
            mountFolder: rootPath || null,
          }).catch(() => {});
        } else {
          closing = false;
          await invoke("app.cancelQuit", {}).catch(() => {});
        }
      })();
    }) as typeof window.onbeforeunload;
    return () => {
      window.onbeforeunload = null;
    };
  }, []);

  /* 文件内搜索同步（⌘/Ctrl+F） */
  useEffect(() => installFindSync(), []);

  /* 全局快捷键（所有偏好设置快捷键均支持实时自定义） */
  useEffect(() => {
    const isPlainInput = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    };

    const toggleFullscreen = async () => {
      if (!isTauri()) return;
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const w = getCurrentWindow();
      const fsOn = await w.isFullscreen().catch(() => false);
      await w.setFullscreen(!fsOn).catch(() => {});
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // 正在录制快捷键时不触发全局热键
      if ((e.target as HTMLElement | null)?.dataset?.shortcutRecorder === "true") return;
      const mod = IS_MAC ? e.metaKey : e.ctrlKey;
      const onlyMod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      const ui = useUi.getState();
      const ws = useWorkspace.getState();
      const hit = (id: string) => matchesCombo(e, getShortcutCombo(id));
      const key = resolveEventKey(e);
      const inInput = isPlainInput(e.target);

      // 1. 应用与窗口级全局快捷键
      if (hit("file.quickOpen")) {
        e.preventDefault();
        ui.setQuickOpen(!ui.quickOpenOpen);
      } else if (hit("view.preferences")) {
        e.preventDefault();
        ui.openSettings();
      } else if (hit("file.globalSearch")) {
        e.preventDefault();
        ui.setGlobalSearch(true);
      } else if (hit("edit.find")) {
        e.preventDefault();
        useFind.getState().setOpen(true);
      } else if (hit("edit.replace")) {
        e.preventDefault();
        useFind.getState().openReplace();
      } else if (hit("edit.findPrev")) {
        e.preventDefault();
        const f = useFind.getState();
        if (f.open) f.prev();
        else f.setOpen(true);
      } else if (hit("edit.findNext")) {
        e.preventDefault();
        const f = useFind.getState();
        if (f.open) f.next();
        else f.setOpen(true);
      } else if (hit("view.toggleChrome")) {
        e.preventDefault();
        ui.toggleChrome();
      } else if (hit("view.outlinePanel")) {
        e.preventDefault();
        ui.setPanel("outline");
      } else if (hit("view.filesPanel") || hit("view.fileTreePanel")) {
        e.preventDefault();
        ui.setPanel("files");
      } else if (hit("view.toggleSidebar")) {
        e.preventDefault();
        ui.toggleSidebar();
      } else if (hit("view.toggleSource")) {
        e.preventDefault();
        ui.setEditorMode(ui.editorMode === "edit" ? "source" : "edit");
      } else if (hit("view.focusMode")) {
        e.preventDefault();
        ui.toggleFocusMode();
      } else if (hit("view.typewriterMode")) {
        e.preventDefault();
        ui.toggleTypewriterMode();
      } else if (
        hit("view.actualSize") ||
        (!IS_MAC && !isShortcutCustomized("view.actualSize") && onlyMod && e.shiftKey && !e.altKey && key === "9")
      ) {
        e.preventDefault();
        ui.setFontSize(16);
        ui.bumpEditorZoomHud();
      } else if (hit("view.zoomIn")) {
        e.preventDefault();
        ui.setFontSize(Math.min(MAX_EDITOR_FONT_SIZE, ui.fontSize + 1));
        ui.bumpEditorZoomHud();
      } else if (hit("view.zoomOut")) {
        e.preventDefault();
        ui.setFontSize(Math.max(MIN_EDITOR_FONT_SIZE, ui.fontSize - 1));
        ui.bumpEditorZoomHud();
      } else if (hit("view.fullscreen")) {
        e.preventDefault();
        void toggleFullscreen();
      } else if (hit("nav.back") && !(e.altKey && !mod && !e.shiftKey && tableEdit.isInTable())) {
        // 光标在表格内时让位给原版 Alt+← 左移列
        e.preventDefault();
        void ws.goBack();
      } else if (hit("nav.forward") && !(e.altKey && !mod && !e.shiftKey && tableEdit.isInTable())) {
        // 光标在表格内时让位给原版 Alt+→ 右移列
        e.preventDefault();
        void ws.goForward();
      } else if (hit("file.reopenClosedTab")) {
        e.preventDefault();
        void ws.reopenClosedTab();
      } else if (hit("file.newWindow")) {
        e.preventDefault();
        window.ClientCommand?.newWindow?.();
      } else if (hit("file.new")) {
        e.preventDefault();
        if (ws.rootPath) ws.createFile(ws.rootPath);
      } else if (hit("file.openFolder")) {
        e.preventDefault();
        fs.openFolderDialog().then((r) => {
          if (!r.canceled && r.filePaths[0]) ws.openFolder(r.filePaths[0]);
        });
      } else if (hit("file.saveAs")) {
        e.preventDefault();
        window.ClientCommand?.saveAs?.();
      } else if (hit("file.save")) {
        e.preventDefault();
        ws.save({ force: true }).then((ok) => ok && ui.toast("已保存", "success"));
      } else if (hit("file.exportLast")) {
        e.preventDefault();
        window.ClientCommand?.exportLast?.(false);
      } else if (hit("file.print")) {
        e.preventDefault();
        window.ClientCommand?.print?.();
      } else if (e.key === "Escape") {
        if (useFind.getState().open) useFind.getState().close();
        else if (ui.globalSearchOpen) ui.setGlobalSearch(false);
        else if (ui.quickOpenOpen) ui.setQuickOpen(false);
        else if (ui.settingsOpen) ui.closeSettings();
      } else if (!inInput) {
        // 2. 编辑器排版 / 格式 / 选区快捷键（普通输入框内不劫持）
        if (hit("paragraph.h1")) { e.preventDefault(); stylize.setHeading(1); }
        else if (hit("paragraph.h2")) { e.preventDefault(); stylize.setHeading(2); }
        else if (hit("paragraph.h3")) { e.preventDefault(); stylize.setHeading(3); }
        else if (hit("paragraph.h4")) { e.preventDefault(); stylize.setHeading(4); }
        else if (hit("paragraph.h5")) { e.preventDefault(); stylize.setHeading(5); }
        else if (hit("paragraph.h6")) { e.preventDefault(); stylize.setHeading(6); }
        else if (hit("paragraph.normal")) { e.preventDefault(); stylize.setParagraph(); }
        else if (hit("paragraph.incHeading")) { e.preventDefault(); stylize.increaseHeadingLevel(); }
        else if (hit("paragraph.decHeading")) { e.preventDefault(); stylize.decreaseHeadingLevel(); }
        else if (hit("paragraph.table")) { e.preventDefault(); tableEdit.insertTable(); }
        else if (hit("paragraph.codeBlock")) { e.preventDefault(); stylize.toggleFences(); }
        else if (hit("paragraph.mathBlock")) { e.preventDefault(); stylize.toggleMathBlock(); }
        else if (hit("paragraph.quote")) { e.preventDefault(); stylize.toggleIndent("blockquote"); }
        else if (hit("paragraph.orderedList")) { e.preventDefault(); stylize.toggleIndent("ol"); }
        else if (hit("paragraph.unorderedList")) { e.preventDefault(); stylize.toggleIndent("ul"); }
        else if (hit("paragraph.taskList")) { e.preventDefault(); stylize.toggleIndent("tasklist"); }
        else if (hit("paragraph.indent")) { e.preventDefault(); UserOp.moreIndent(); }
        else if (hit("paragraph.outdent")) { e.preventDefault(); UserOp.lessIndent(); }
        else if (hit("format.strong")) { e.preventDefault(); stylize.toggleStyle("strong"); }
        else if (hit("format.emphasis")) { e.preventDefault(); stylize.toggleStyle("em"); }
        else if (hit("format.underline")) { e.preventDefault(); stylize.toggleStyle("underline"); }
        else if (hit("format.code")) { e.preventDefault(); stylize.toggleStyle("code"); }
        else if (hit("format.strike")) { e.preventDefault(); stylize.toggleStyle("del"); }
        else if (hit("format.link")) { e.preventDefault(); stylize.toggleStyle("link"); }
        else if (hit("format.image")) { e.preventDefault(); stylize.toggleStyle("image"); }
        else if (hit("format.clear")) { e.preventDefault(); stylize.clearFormat(); }
        else if (hit("edit.copyAsMarkdown")) { e.preventDefault(); window.ClientCommand?.copyAsMarkdown?.(); }
        else if (hit("edit.pasteAsPlain")) { e.preventDefault(); window.ClientCommand?.pasteAsPlain?.(); }
        else if (hit("edit.selectLine")) { e.preventDefault(); selection.selectSentence(); }
        else if (hit("edit.selectStyled")) { e.preventDefault(); selection.selectStyledScope(); }
        else if (hit("edit.selectWord")) { e.preventDefault(); selection.selectWord(); }
        else if (hit("edit.selectBlock")) { e.preventDefault(); selection.selectParagraphOrBlock(); }
        else if (hit("edit.deleteWord")) { e.preventDefault(); window.ClientCommand?.deleteWord?.(); }
        else if (hit("edit.deleteLine")) { e.preventDefault(); window.ClientCommand?.deleteLine?.(); }
        else if (hit("edit.deleteStyled")) { e.preventDefault(); window.ClientCommand?.deleteScope?.(); }
        else if (hit("edit.deleteBlock")) { e.preventDefault(); window.ClientCommand?.deleteBlock?.(); }
        else if (hit("edit.jumpTop")) { e.preventDefault(); selection.jumpTop(); }
        else if (hit("edit.jumpSelection")) { e.preventDefault(); selection.jumpToSelection(); }
        else if (hit("edit.jumpBottom")) { e.preventDefault(); selection.jumpBottom(); }
        else if (hit("edit.undo")) { e.preventDefault(); window.ClientCommand?.undo?.(); }
        else if (hit("edit.redo")) { e.preventDefault(); window.ClientCommand?.redo?.(); }
      }
    };
    // 挂在 document 上（冒泡阶段早于 window 上的 menuModel 兜底分发），避免子组件菜单快捷键与 App 重复触发
    document.addEventListener("keydown", onKey);
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        void useWorkspace.getState().goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        void useWorkspace.getState().goForward();
      }
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  /* 支持触控板双指捏合 / Ctrl/Cmd + 鼠标滚轮缩放字号，并在主体编辑区实时显示当前缩放比例 */
  useEffect(() => {
    let pinchAccum = 0;
    let lastWheelTime = 0;
    let lastStepTime = 0;
    const STEP_DELTA = 18;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (useLightbox.getState().open) return;
      const ui = useUi.getState();
      if (ui.prefs.zoomOnScroll === false) return;

      e.preventDefault();
      const now = performance.now();
      if (now - lastWheelTime > 240) pinchAccum = 0;
      lastWheelTime = now;
      pinchAccum += e.deltaY;

      if (Math.abs(pinchAccum) >= STEP_DELTA) {
        const dir = pinchAccum < 0 ? 1 : -1;
        pinchAccum = 0;
        if (now - lastStepTime < 35) {
          ui.bumpEditorZoomHud();
          return;
        }
        lastStepTime = now;
        const next = Math.min(MAX_EDITOR_FONT_SIZE, Math.max(MIN_EDITOR_FONT_SIZE, ui.fontSize + dir));
        if (next !== ui.fontSize) ui.setFontSize(next);
        ui.bumpEditorZoomHud();
      } else if (Math.abs(e.deltaY) >= 2) {
        ui.bumpEditorZoomHud();
      }
    };

    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  /* 监听运行时文件打开（应用已在运行中从访达双击或 open -a 传入文件） */
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | null = null;
    listen<string>("open-file", (event) => {
      const filePath = typeof event === "string" ? event : (event as any).payload;
      if (filePath && typeof filePath === "string") {
        useWorkspace.getState().openPath(filePath).catch(() => {});
      }
    }).then((u) => (un = u));
    return () => un?.();
  }, []);

  /* Tauri 菜单事件桥接（原生菜单 → 前端动作） */
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | null = null;
    listen<{ action: string }>("arbor-menu-action", ({ action }) => {
      const ui = useUi.getState();
      const ws = useWorkspace.getState();
      switch (action) {
        case "newFile":
          if (ws.rootPath) ws.createFile(ws.rootPath);
          break;
        case "save":
          ws.save({ force: true }).then((ok) => ok && ui.toast("已保存", "success"));
          break;
        case "quickOpen":
          ui.setQuickOpen(true);
          break;
        case "globalSearch":
          ui.setGlobalSearch(true);
          break;
        case "preferences":
          ui.openSettings();
          break;
        case "toggleSidebar":
          ui.toggleChrome();
          break;
      }
    }).then((u) => (un = u));
    return () => un?.();
  }, []);

  /* 原生拖放：拖入文件夹直接切换工作区；拖入 Markdown 文件直接打开。 */
  useEffect(() => {
    if (!isTauri()) return;
    let un: (() => void) | null = null;
    import("@tauri-apps/api/webviewWindow").then(({ getCurrentWebviewWindow }) => {
      getCurrentWebviewWindow()
        .onDragDropEvent(async (event) => {
          if (event.payload.type !== "drop") return;
          const pt = toClientPoint(event.payload.position);
          // 若拖放到侧边栏，或属于侧边栏内部拖拽移动，由 FilePanel 统一处理，此处不接管全局切换工作区
          if (
            sidebarElementAt(pt.x, pt.y) ||
            dragSession.get() !== null ||
            dragSession.wasRecentlyInternal(event.payload.paths)
          ) {
            return;
          }

          const ws = useWorkspace.getState();
          const prefs = useUi.getState().prefs;
          const first = event.payload.paths[0];
          if (!first) return;
          const st = await fs.stat(first).catch(() => null);
          if (!st?.exists) return;
          const IMPORTABLE_RE = /\.(docx|tex|latex|ltx|rst|rest|org|opml|textile|wiki|dokuwiki)$/i;
          if (st.isDir) {
            if (prefs.dragDropFolderAction !== "ignore") {
              await ws.openFolder(first).catch(() => {});
            }
          } else if (pathUtil.isMarkdown(first) || first.endsWith(".txt")) {
            await ws.openPath(first).catch(() => {});
          } else if (IMPORTABLE_RE.test(first) && prefs.dragDropImportAction !== "ignore") {
            invoke("pandoc.import", {
              filePath: first,
              pandocPath: String(prefs.pandocPath ?? ""),
            }).catch((err) => {
              useUi.getState().toast(`Pandoc 导入失败：${String(err)}`, "warning");
            });
          } else if (!ws.rootPath) {
            const dir = pathUtil.parent(first);
            await ws.openFolder(dir).catch(() => {});
            await ws.openFile(first).catch(() => {});
          }
        })
        .then((u) => (un = u));
    });
    return () => un?.();
  }, []);

  /* 根治 WebKit 离开视口时的 I-beam 光标残留缺陷：
     鼠标靠近或穿出视口顶端原生标题栏时，强制恢复系统默认箭头指针 */
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      // 鼠标进入顶部 6px 缓冲带时，立即将 body 光标切回 default，促使 WebKit 重置系统光标
      if (e.clientY <= 6) {
        if (document.body.style.cursor !== "default") {
          document.body.style.cursor = "default";
        }
      } else if (document.body.style.cursor === "default") {
        document.body.style.cursor = "";
      }
    };
    const onMouseLeave = () => {
      document.body.style.cursor = "default";
    };
    const onMouseEnter = () => {
      document.body.style.cursor = "";
    };
    const onBlur = () => {
      document.body.style.cursor = "default";
      setTimeout(() => {
        document.body.style.cursor = "";
      }, 50);
    };

    window.addEventListener("mousemove", onMouseMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onMouseLeave);
    document.documentElement.addEventListener("mouseenter", onMouseEnter);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      document.documentElement.removeEventListener("mouseleave", onMouseLeave);
      document.documentElement.removeEventListener("mouseenter", onMouseEnter);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-app text-ink">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        {/* 折叠侧边栏时活动栏一并收起；宽度动画与侧边栏同步 */}
        <div
          className="am-no-print shrink-0 overflow-hidden transition-[width] duration-200 ease-out"
          style={{ width: railVisible ? 52 : 0 }}
          inert={!railVisible}
        >
          <ActivityBar />
        </div>
        <Sidebar>
          {panel === "files" && <FilePanel />}
          {panel === "outline" && <OutlinePanel />}
        </Sidebar>
        <div className="relative flex min-w-0 flex-1 flex-col">
          <EditorArea />
          <StatusBar />
        </div>
      </div>
      <Suspense fallback={null}>
        {settingsOpen && <SettingsPanel />}
        {quickOpenOpen && <QuickOpen />}
        {globalSearchOpen && <GlobalSearchModal />}
        {lightboxOpen && <ImageLightbox />}
        {onboardingMode !== "closed" && (
          <Onboarding
            forceOpen={onboardingMode === "manual"}
            onClose={() => setOnboardingMode("closed")}
          />
        )}
        {updateModalOpen && <UpdateModal />}
      </Suspense>
      <ConfirmDialog />
      <Toasts />
    </div>
  );
}