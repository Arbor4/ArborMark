import { create } from "zustand";

export const BASE_EDITOR_FONT_SIZE = 16;
export const MIN_EDITOR_FONT_SIZE = 12;
export const MAX_EDITOR_FONT_SIZE = 24;

export function editorZoomPercent(fontSize: number): number {
  return Math.round((fontSize / BASE_EDITOR_FONT_SIZE) * 100);
}

export type PanelId = "files" | "outline" | "search";
export type EditorMode = "edit" | "source";
export type ToastKind = "info" | "success" | "warning" | "danger";

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  action?: { label: string; run: () => void };
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export interface ConfirmDialogState extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

interface UiState {
  panel: PanelId;
  sidebarVisible: boolean;
  railVisible: boolean;
  sidebarWidth: number;
  editorMode: EditorMode;
  focusMode: boolean;
  typewriterMode: boolean;
  lineNumbers: boolean;
  settingsOpen: boolean;
  settingsTab: string;
  quickOpenOpen: boolean;
  globalSearchOpen: boolean;
  imageInsertOpen: boolean;
  tablePickerPos: { x: number; y: number } | null;
  toasts: Toast[];
  confirmDialog: ConfirmDialogState | null;
  autoSave: boolean;
  fontSize: number;
  editorZoomHudSeq: number;
  editorWidth: "auto" | "standard" | "wide" | "wider" | "full";
  toolbarVisible: boolean;
  statusBarVisible: boolean;
  wordCountVisible: boolean;
  readonlyMode: boolean;
  prefs: Record<string, boolean | string | number>;
  outlineActive: string | null;

  setPanel: (panel: PanelId) => void;
  showPanel: (panel: PanelId) => void;
  toggleSidebar: () => void;
  toggleChrome: () => void;
  setSidebarWidth: (width: number) => void;
  setEditorMode: (mode: EditorMode) => void;
  toggleFocusMode: () => void;
  toggleTypewriterMode: () => void;
  toggleLineNumbers: () => void;
  openSettings: (tab?: string) => void;
  closeSettings: () => void;
  setQuickOpen: (open: boolean) => void;
  setGlobalSearch: (open: boolean) => void;
  setImageInsertOpen: (open: boolean) => void;
  setTablePickerPos: (pos: { x: number; y: number } | null) => void;
  toast: (message: string, kind?: ToastKind, action?: Toast["action"]) => void;
  dismissToast: (id: number) => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
  setAutoSave: (enabled: boolean) => void;
  setFontSize: (size: number) => void;
  bumpEditorZoomHud: () => void;
  setEditorWidth: (width: UiState["editorWidth"]) => void;
  toggleToolbar: () => void;
  toggleStatusBar: () => void;
  toggleWordCount: () => void;
  toggleReadonly: () => void;
  setPref: (key: string, value: boolean | string | number) => void;
  resetPrefs: () => void;
  setOutlineActive: (key: string | null) => void;
}

let toastId = 0;
let lastToastMsg = "";
let lastToastTime = 0;
const LS_KEY = "arbor.ui";

export const DEFAULT_PREFS: Record<string, boolean | string | number> = {
  // 文件与启动
  startupAction: "restore",
  startupFolder: "",
  defaultFileExt: "md",
  defaultEol: "lf",
  autoSaveOnSwitch: true,
  outlineCollapsible: true,
  showHiddenFiles: false,
  recordRecentHistory: true,
  largeFileWarnEnabled: true,
  largeFileWarnSize: 5,
  largeFileWarnUnit: "MB",
  dragDropFolderAction: "open",
  dragDropImportAction: "import",
  // 语法与标点
  smartQuotes: true,
  smartDashes: true,
  smartyPantsTiming: "input",
  finalNewline: true,
  preserveLineBreak: false,
  indentFirstLine: false,
  remapPunctuation: false,
  autoCheckUpdate: true,
  updateChannel: "stable",
  restoreSession: true,
  language: "zh-Hans",
  // Markdown 语法扩展（变更触发编辑器重挂载）
  enableLinkify: true,
  enableInlineMath: true,
  enableCodeBlockMath: true,
  enableHighlight: true,
  enableSuperscript: true,
  enableSubscript: true,
  enableDiagram: true,
  enableAlert: true,
  enableEmoji: true,
  blockHTML: true,
  autoNumberingForMath: false,
  autoNumberingMode: "none",
  enablePhysicsPackage: false,
  exportHtmlMathFormat: "html",
  unorderedListMarker: "-",
  defaultCodeLang: "",
  // 编辑器行为
  indentSize: 2,
  codeIndentSize: 4,
  codeBlockWrap: false,
  codeBlockShiftTab: true,
  autoPair: true,
  autoPairMarkdown: true,
  spellcheck: false,
  lineWrapping: true,
  sourceLineWrapping: false,
  copyCutWholeLine: true,
  copyMarkdownByDefault: false,
  zoomOnScroll: true,
  showLineNumbersForFence: false,
  outlineHeadingHighlight: true,
  // 图片
  useRelativePathForImg: true,
  autoEscapeImageURL: true,
  imgInsertMode: "path",
  imgInsertAction: "assets",
  imgApplyLocal: true,
  imgApplyNetwork: false,
  imgYamlUpload: false,
  imgAddDotSlash: false,
  imgCustomPath: "",
  imgBase: "doc",
  imgNamePattern: "original",
  imgAltFromName: true,
  imgUploader: "none",
  imgUploadCommand: "",
  // 导出与状态
  exportOpenFolder: true,
  defaultExportDir: "",
  pandocPath: "",
  uiZoom: 100,
  customShortcuts: "{}",
  statusMetric: "words",
  wordsPerMinute: 300,
};

function loadPersisted(): Partial<UiState> {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const persisted: Partial<UiState> = {
      sidebarWidth: parsed.sidebarWidth ?? 264,
      sidebarVisible: parsed.sidebarVisible ?? true,
      railVisible: parsed.railVisible ?? true,
      editorMode: parsed.editorMode === "source" ? "source" : "edit",
      lineNumbers: parsed.lineNumbers ?? false,
      autoSave: parsed.autoSave ?? true,
      fontSize: parsed.fontSize ?? 16,
      editorWidth: parsed.editorWidth && parsed.editorWidth in EDITOR_WIDTHS ? parsed.editorWidth : "auto",
      typewriterMode: parsed.typewriterMode ?? false,
    };
    // 旧版本持久化可能缺 prefs：与 DEFAULT_PREFS 合并；并兼容 restoreSession → startupAction
    const mergedPrefs: Record<string, boolean | string | number> = {
      ...DEFAULT_PREFS,
      ...(parsed.prefs ?? {}),
    };
    if (parsed.prefs?.startupAction === undefined && parsed.prefs?.restoreSession !== undefined) {
      mergedPrefs.startupAction = parsed.prefs.restoreSession === false ? "blank" : "restore";
    }
    persisted.prefs = mergedPrefs;
    return persisted;
  } catch {
    return {};
  }
}

function persist(state: UiState) {
  try {
    localStorage.setItem(
      LS_KEY,
      JSON.stringify({
        sidebarWidth: state.sidebarWidth,
        sidebarVisible: state.sidebarVisible,
        railVisible: state.railVisible,
        editorMode: state.editorMode,
        lineNumbers: state.lineNumbers,
        autoSave: state.autoSave,
        fontSize: state.fontSize,
        editorWidth: state.editorWidth,
        typewriterMode: state.typewriterMode,
        prefs: state.prefs,
      }),
    );
  } catch {
    /* ignore */
  }
}

export const EDITOR_WIDTHS: Record<UiState["editorWidth"], string> = {
  auto: "clamp(760px, 72%, 1160px)",
  standard: "860px",
  wide: "1040px",
  wider: "1240px",
  full: "none",
};

export const useUi = create<UiState>((set, get) => ({
  panel: "files",
  sidebarVisible: true,
  railVisible: true,
  sidebarWidth: 264,
  editorMode: "edit",
  focusMode: false,
  typewriterMode: false,
  lineNumbers: false,
  settingsOpen: false,
  settingsTab: "file",
  quickOpenOpen: false,
  globalSearchOpen: false,
  imageInsertOpen: false,
  tablePickerPos: null,
  toasts: [],
  confirmDialog: null,
  autoSave: true,
  fontSize: BASE_EDITOR_FONT_SIZE,
  editorZoomHudSeq: 0,
  editorWidth: "auto",
  toolbarVisible: false,
  statusBarVisible: true,
  wordCountVisible: true,
  readonlyMode: false,
  outlineActive: null,
  prefs: { ...DEFAULT_PREFS },
  ...loadPersisted(),

  setPanel: (panel) => {
    const { panel: current, sidebarVisible } = get();
    if (panel === current && sidebarVisible) {
      set({ sidebarVisible: false });
    } else {
      set({ panel, sidebarVisible: true });
    }
  },
  showPanel: (panel) => set({ panel, sidebarVisible: true }),
  toggleSidebar: () => set((s) => ({ sidebarVisible: !s.sidebarVisible })),
  // 整条 chrome（活动栏 + 面板侧边栏）一起折叠/展开
  toggleChrome: () =>
    set((s) => {
      const visible = s.sidebarVisible || s.railVisible;
      return { sidebarVisible: !visible, railVisible: !visible };
    }),
  setSidebarWidth: (width) => {
    const clamped = Math.min(480, Math.max(200, width));
    set({ sidebarWidth: clamped });
    persist(get());
  },
  setEditorMode: (mode) => {
    set({ editorMode: mode });
    persist(get());
  },
  toggleFocusMode: () => set((s) => ({ focusMode: !s.focusMode })),
  toggleTypewriterMode: () => {
    set((s) => ({ typewriterMode: !s.typewriterMode }));
    persist(get());
  },
  toggleLineNumbers: () => {
    set((s) => ({ lineNumbers: !s.lineNumbers }));
    persist(get());
  },
  openSettings: (tab) => set({ settingsOpen: true, settingsTab: tab ?? get().settingsTab }),
  closeSettings: () => set({ settingsOpen: false }),
  setQuickOpen: (open) => set({ quickOpenOpen: open }),
  setGlobalSearch: (open) => set({ globalSearchOpen: open }),
  setImageInsertOpen: (open) => set({ imageInsertOpen: open }),
  setTablePickerPos: (pos) => set({ tablePickerPos: pos }),

  toast: (message, kind = "info", action) => {
    const now = performance.now();
    if (message === lastToastMsg && now - lastToastTime < 800) {
      return;
    }
    lastToastMsg = message;
    lastToastTime = now;
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, message, action }] }));
    setTimeout(() => get().dismissToast(id), action ? 8000 : 3600);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  confirm: (opts) =>
    new Promise<boolean>((resolve) => {
      const prev = get().confirmDialog;
      if (prev) prev.resolve(false);
      set({ confirmDialog: { ...opts, resolve } });
    }),
  resolveConfirm: (ok) => {
    const dlg = get().confirmDialog;
    if (!dlg) return;
    set({ confirmDialog: null });
    dlg.resolve(ok);
  },

  setAutoSave: (enabled) => {
    set({ autoSave: enabled });
    persist(get());
  },
  setFontSize: (size) => {
    const clamped = Math.min(MAX_EDITOR_FONT_SIZE, Math.max(MIN_EDITOR_FONT_SIZE, size));
    set({ fontSize: clamped });
    document.documentElement.style.setProperty("--am-editor-size", `${clamped}px`);
    persist(get());
  },
  bumpEditorZoomHud: () => set((s) => ({ editorZoomHudSeq: s.editorZoomHudSeq + 1 })),
  setEditorWidth: (width) => {
    set({ editorWidth: width });
    document.documentElement.style.setProperty("--am-editor-width", EDITOR_WIDTHS[width]);
    persist(get());
  },
  toggleToolbar: () => set((s) => ({ toolbarVisible: !s.toolbarVisible })),
  toggleStatusBar: () => set((s) => ({ statusBarVisible: !s.statusBarVisible })),
  toggleWordCount: () => set((s) => ({ wordCountVisible: !s.wordCountVisible })),
  toggleReadonly: () => set((s) => ({ readonlyMode: !s.readonlyMode })),
  setPref: (key, value) => {
    set((s) => {
      const next = { ...s.prefs, [key]: value };
      if (key === "startupAction") {
        next.restoreSession = value !== "blank";
      } else if (key === "restoreSession") {
        next.startupAction = value === false ? "blank" : "restore";
      } else if (key === "defaultEol") {
        next.useCRLF = value === "crlf";
      } else if (key === "useCRLF") {
        next.defaultEol = value ? "crlf" : "lf";
      } else if (key === "autoNumberingMode") {
        next.autoNumberingForMath = value !== "none";
      } else if (key === "autoNumberingForMath") {
        next.autoNumberingMode = value ? (next.autoNumberingMode === "ams" ? "ams" : "all") : "none";
      } else if (key === "uiZoom") {
        const z = Math.min(200, Math.max(50, Number(value) || 100));
        next.uiZoom = z;
        if (typeof document !== "undefined") {
          document.documentElement.style.zoom = z === 100 ? "" : `${z}%`;
        }
      }
      return { prefs: next };
    });
    persist(get());
  },
  resetPrefs: () => {
    set({ prefs: { ...DEFAULT_PREFS } });
    persist(get());
  },
  setOutlineActive: (key) => set({ outlineActive: key }),
}));