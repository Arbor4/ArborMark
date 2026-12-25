import { create } from "zustand";
import { fs, pathUtil, type FsEntry } from "@/bridge/fs";
import { t } from "@/bridge/i18n";
import { invoke, isTauri } from "@/bridge/ipc";
import { diagLog } from "@/bridge/logger";
const MOCK_WORKSPACE_ROOT = "/Users/arbor/Notes";
import { flushActiveEditor, getActiveEditorScrollTop } from "@/components/editor/activeEditor";
import { getPreviewKind } from "@/components/editor/codemirror/codeLanguage";
import { useUi } from "./ui";
import {
  pushClosedTab,
  pushNavHistory,
  pushTab,
  pruneNavAndTabs,
  remapNavAndTabs,
  removeTab,
  reorderTabs,
  updateNavScrollTop,
  type NavEntry,
} from "./workspace/navigation";

const helpContentCache = new Map<string, string>();

export interface TreeNode {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  mtime: number;
  children: TreeNode[] | null; // null = 未加载
  loading?: boolean; // 占位行：冷目录枚举中
}

export interface MoveResult {
  moved: number;
  errors: string[];
  renamed: string[];
}

interface WorkspaceState {
  rootPath: string;
  rootName: string;
  tree: TreeNode[];
  expanded: Set<string>;
  selected: Set<string>;
  anchorPath: string | null;
  activePath: string | null;
  content: string;
  savedContent: string;
  /** 磁盘上的原始文件内容与元数据快照（独立于编辑器规范化基线 savedContent，避免 CRLF/格式化差异触发误重载） */
  diskContent: string;
  diskMtime: number;
  diskSize: number;
  dirty: boolean;
  reloadToken: number;
  loading: boolean;
  error: string | null;
  recentFolders: { path: string; name: string; pinned: boolean }[];
  openTabs: string[];
  closedTabs: string[];
  navHistory: NavEntry[];
  navIndex: number;
  pendingRestoreScrollTop: number | null;

  openFolder: (path: string, opts?: { skipDirtyCheck?: boolean }) => Promise<void>;
  openDefault: () => Promise<void>;
  refresh: (expandedOverride?: Set<string>, extraState?: Partial<WorkspaceState>) => Promise<void>;
  toggleExpand: (path: string) => Promise<void>;
  expandFolder: (path: string) => Promise<void>;
  expandTo: (path: string) => Promise<void>;
  select: (path: string, opts?: { shift?: boolean; toggle?: boolean }) => void;
  selectOnly: (path: string) => void;
  clearSelection: () => void;
  openFile: (path: string, opts?: { fromHistory?: boolean }) => Promise<void>;
  openPath: (path: string) => Promise<void>;
  openHelp: (name: string, content: string, opts?: { fromHistory?: boolean }) => Promise<void>;
  openTab: (path: string) => Promise<void>;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  consumePendingScrollTop: () => number | null;
  closeTab: (path: string) => Promise<void>;
  closeOtherTabs: (keepPath: string) => Promise<void>;
  closeAllTabs: () => Promise<void>;
  reorderTab: (fromIndex: number, toIndex: number) => void;
  reopenClosedTab: () => Promise<void>;
  setContent: (text: string) => void;
  markDirty: () => void;
  setBaseline: (text: string) => void;
  reloadDocument: (text?: string, stat?: { mtime?: number; size?: number }) => Promise<boolean>;
  reloadFromDisk: () => Promise<boolean>;
  save: (opts?: { force?: boolean }) => Promise<boolean>;
  saveAs: () => Promise<boolean>;
  ensureSavedBeforeExit: () => Promise<boolean>;
  createFile: (parentDir: string, name?: string) => Promise<string | null>;
  createFolder: (parentDir: string, name?: string) => Promise<string | null>;
  rename: (path: string, newName: string) => Promise<boolean>;
  trash: (paths: string[]) => Promise<void>;
  move: (paths: string[], targetDir: string) => Promise<MoveResult>;
  duplicate: (path: string) => Promise<void>;
  loadRecent: () => Promise<void>;
  clearRecent: () => Promise<void>;
  checkExternalChange: () => Promise<void>;
}

function toNode(entry: FsEntry): TreeNode {
  return {
    path: entry.path,
    name: entry.name,
    isDir: entry.isDir,
    size: entry.size,
    mtime: entry.mtime,
    children: entry.isDir ? null : [],
  };
}

function sortNodes(nodes: TreeNode[]): TreeNode[] {
  return [...nodes].sort((a, b) =>
    a.isDir === b.isDir ? a.name.localeCompare(b.name, "zh") : a.isDir ? -1 : 1,
  );
}

// 启动恢复与系统打开事件（访达双击）会并发触发「挂载+打开」；openFolder 完成时
// 会清空编辑器，不串行化就会互相覆盖（双击打开的文件被会话恢复抹掉）。
let openChain: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = openChain.then(fn, fn);
  openChain = run.catch(() => {});
  return run;
}

/** 不可变地更新树中某个节点。 */
function updateNode(
  nodes: TreeNode[],
  path: string,
  fn: (node: TreeNode) => TreeNode,
): TreeNode[] {
  return nodes.map((node) => {
    if (node.path === path) return fn(node);
    if (node.children && pathUtil.isUnder(path, node.path)) {
      return { ...node, children: updateNode(node.children, path, fn) };
    }
    return node;
  });
}

function removeNode(nodes: TreeNode[], path: string): TreeNode[] {
  return nodes
    .filter((node) => node.path !== path)
    .map((node) =>
      node.children && pathUtil.isUnder(path, node.path)
        ? { ...node, children: removeNode(node.children, path) }
        : node,
    );
}

/** 可见节点平铺序列（Shift 连选用）。 */
export function flattenVisible(tree: TreeNode[], expanded: Set<string>): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.loading) continue; // 占位行不参与扁平序列
      out.push(node);
      if (node.isDir && expanded.has(node.path) && node.children) walk(node.children);
    }
  };
  walk(tree);
  return out;
}

/** 全树查找节点（不受展开状态限制），供展开时按需加载子目录。 */
function findNode(nodes: TreeNode[], path: string): TreeNode | null {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.isDir && n.children && pathUtil.isUnder(path, n.path)) {
      const found = findNode(n.children, path);
      if (found) return found;
    }
  }
  return null;
}

/**
 * 目录清单缓存：hover 预取与展开点击共用，冷目录只枚举一次。
 * 全量失效点在 refresh/openFolder（所有变更操作最终都走 refresh）。
 */
const dirCache = new Map<string, TreeNode[]>();
const dirInflight = new Map<string, Promise<TreeNode[]>>();
let dirCacheVersion = 0;
let workspaceGeneration = 0;
let refreshGeneration = 0;

function invalidateDirCache() {
  dirCacheVersion++;
  dirCache.clear();
  dirInflight.clear();
}

async function loadDir(path: string): Promise<TreeNode[]> {
  const hit = dirCache.get(path);
  if (hit) return hit;
  const cacheVer = dirCacheVersion;
  let p = dirInflight.get(path);
  if (!p) {
    const showHidden = useUi.getState().prefs.showHiddenFiles === true;
    p = fs
      .readDir(path)
      .then((entries) => {
        const visible = showHidden ? entries : entries.filter((e) => !e.name.startsWith("."));
        const nodes = sortNodes(visible.map(toNode));
        if (cacheVer === dirCacheVersion) {
          dirCache.set(path, nodes);
        }
        return nodes;
      })
      .finally(() => {
        dirInflight.delete(path);
      });
    dirInflight.set(path, p);
  }
  return p;
}

/** 悬停预取目录内容：点击展开时数据已就绪，消除冷目录的"点了没反应"。 */
export function prefetchDir(path: string): void {
  void loadDir(path).catch(() => {});
}

/// 首层不自动展开的重目录（展开时再按需加载，避免首屏/刷新卡顿）。
const HEAVY_DIRS = new Set(["node_modules", "dist", "target", "build", "out", "release", ".git", ".toolchain", ".next"]);

/** 格式化字节数为可读体积文本 */
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Number((bytes / 1024).toFixed(1))} KB`;
  return `${Number((bytes / (1024 * 1024)).toFixed(2))} MB`;
}

let bypassedLargePath: string | null = null;

/** 根据偏好设置校验大文件并弹窗确认是否打开；返回 true 表示允许继续打开。 */
async function confirmLargeFileIfNeeded(path: string, byteSize?: number): Promise<boolean> {
  if (bypassedLargePath === path) return true;
  if (!byteSize || byteSize <= 0) return true;
  const prefs = useUi.getState().prefs;
  if (prefs.largeFileWarnEnabled === false) return true;
  const limitNum = Number(prefs.largeFileWarnSize ?? 5);
  if (!Number.isFinite(limitNum) || limitNum <= 0) return true;
  const unit = prefs.largeFileWarnUnit === "KB" ? "KB" : "MB";
  const thresholdBytes = limitNum * (unit === "KB" ? 1024 : 1024 * 1024);
  if (byteSize < thresholdBytes) return true;

  return useUi.getState().confirm({
    title: t("文件过大提示"),
    message: t("文件「{name}」大小为 {size}，已达到或超过提示阈值（{limit}）。直接打开可能导致程序卡顿或崩溃，是否仍要打开？", {
      name: pathUtil.name(path),
      size: formatFileSize(byteSize),
      limit: `${limitNum} ${unit}`,
    }),
    confirmText: t("仍要打开"),
    cancelText: t("取消"),
    danger: true,
  });
}

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let saveChain: Promise<unknown> = Promise.resolve();
let saveInFlightCount = 0;
let externalCheckPromise: Promise<void> | null = null;
let lastExternalCheckAt = 0;

function withSaveLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = saveChain.then(fn, fn);
  saveChain = run.catch(() => {});
  return run;
}

/**
 * 切换文件、目录或帮助文档前，同步冲刷活动编辑器的未防抖修改并处理未保存状态。
 * 返回 true 表示可继续切换；返回 false 表示保存失败或用户取消。
 */
async function ensureSavedBeforeSwitch(): Promise<boolean> {
  flushActiveEditor();
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  const { dirty, activePath, save } = useWorkspace.getState();
  if (!dirty || activePath?.startsWith("help://")) return true;
  const hasSavedTarget = Boolean(activePath && !activePath.startsWith("untitled://"));
  const autoSaveOnSwitch = hasSavedTarget && useUiAutoSave() && useUi.getState().prefs.autoSaveOnSwitch !== false;
  if (autoSaveOnSwitch) {
    return await save({ force: true });
  }
  const shouldSave = await useUi.getState().confirm({
    title: t("未保存的更改"),
    message: t("当前文档有未保存的更改，切换前是否保存？"),
    confirmText: t("保存并切换"),
    cancelText: t("放弃更改"),
  });
  if (!shouldSave) return true;
  return await save({ force: true });
}

async function commitSaveToPath(targetPath: string, capturedContent: string): Promise<boolean> {
  diagLog("info", "workspace.commitSave", `write target=${pathUtil.name(targetPath)} len=${capturedContent.length}`);
  // 保存时插入末尾换行符（偏好设置）
  let out = finalNewlineEnabled && capturedContent.length > 0 && !capturedContent.endsWith("\n")
    ? capturedContent + "\n"
    : capturedContent;
  const eol = useUi.getState().prefs.defaultEol;
  if (eol === "crlf") {
    out = out.replace(/\r?\n/g, "\r\n");
  }
  const wrote: unknown = await fs.writeFile(targetPath, out);
  if (wrote === false) {
    throw new Error("writeFile returned false");
  }
  diagLog("info", "workspace.commitSave", `wrote ok target=${pathUtil.name(targetPath)}`);
  const st = await fs.stat(targetPath).catch(() => null);
  const diskMtime = st?.mtime ?? useWorkspace.getState().diskMtime;
  const diskSize = st?.size ?? out.length;
  // 内存编辑态统一以 LF 为基线（避免 CodeMirror / Milkdown 的 \n 序列化与 CRLF 落盘串产生假差异）；
  // 仅磁盘快照 diskContent 保留真实落盘文本（含 \r\n）。
  const editorBaseline = eol === "crlf" ? out.replace(/\r\n/g, "\n") : out;
  const currentContent = useWorkspace.getState().content;
  const unchanged = currentContent === capturedContent || currentContent === editorBaseline;
  useWorkspace.setState({
    activePath: targetPath,
    content: unchanged ? editorBaseline : currentContent,
    savedContent: editorBaseline,
    diskContent: out,
    diskMtime,
    diskSize,
    dirty: !unchanged,
    error: null,
  });
  const root = useWorkspace.getState().rootPath;
  if (root && pathUtil.isUnder(targetPath, root)) {
    void useWorkspace.getState().refresh().then(() => useWorkspace.getState().selectOnly(targetPath)).catch(() => {});
  }
  return true;
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  rootPath: "",
  rootName: "",
  tree: [],
  expanded: new Set<string>(),
  selected: new Set<string>(),
  anchorPath: null,
  activePath: null,
  content: "",
  savedContent: "",
  diskContent: "",
  diskMtime: 0,
  diskSize: 0,
  dirty: false,
  reloadToken: 0,
  loading: false,
  error: null,
  recentFolders: [],
  openTabs: [],
  closedTabs: [],
  navHistory: [],
  navIndex: -1,
  pendingRestoreScrollTop: null,

  openFolder: async (path, opts) => {
    if (!opts?.skipDirtyCheck && !(await ensureSavedBeforeSwitch())) return;
    invalidateDirCache();
    const gen = ++workspaceGeneration;
    ++refreshGeneration;
    set((s) => ({
      rootPath: path,
      rootName: pathUtil.name(path),
      tree: [],
      expanded: new Set(),
      selected: new Set(),
      anchorPath: null,
      activePath: null,
      content: "",
      savedContent: "",
      diskContent: "",
      diskMtime: 0,
      diskSize: 0,
      dirty: false,
      reloadToken: s.reloadToken + 1,
      loading: true,
      error: null,
      openTabs: [],
      closedTabs: [],
      navHistory: [],
      navIndex: -1,
      pendingRestoreScrollTop: null,
    }));
    try {
      const tree = await loadDir(path);
      if (gen !== workspaceGeneration) return;
      const expanded = new Set<string>();
      // 默认展开第一层轻量目录（并行加载）；重目录保持折叠、按需展开
      await Promise.all(
        tree
          .filter((n) => n.isDir && !HEAVY_DIRS.has(n.name))
          .map(async (node) => {
            expanded.add(node.path);
            node.children = await loadDir(node.path);
          }),
      );
      if (gen !== workspaceGeneration) return;
      set({
        rootPath: path,
        rootName: pathUtil.name(path),
        tree,
        expanded,
        selected: new Set(),
        anchorPath: null,
        activePath: null,
        content: "",
        savedContent: "",
        diskContent: "",
        diskMtime: 0,
        diskSize: 0,
        dirty: false,
        loading: false,
      });
      if (useUi.getState().prefs.recordRecentHistory !== false) {
        fs.addRecentFolder(path).catch(() => {});
      }
      get().loadRecent();
    } catch (err) {
      if (gen === workspaceGeneration) {
        set({ loading: false, error: String(err) });
      }
    }
  },

  openDefault: () => serialized(async () => {
    if (isTauri()) {
      // 「在新窗口打开」等派生窗口：flush_pending_switch 可能已先切到目标文档
      // （openPath 与本方法共用序列化队列）。此时不能再挂载最近目录，
      // 否则 openFolder 会清空刚打开的文档，表现为"文件闪一下变空白"。
      if (get().activePath) return;
      const prefs = useUi.getState().prefs;
      const startupAction = String(prefs.startupAction ?? (restoreSessionEnabled ? "restore" : "blank"));
      if (startupAction === "blank" || !restoreSessionEnabled) return;
      if (startupAction === "new") {
        const ext = String(prefs.defaultFileExt ?? "md").replace(/^\./, "") || "md";
        set({
          activePath: `untitled://未命名.${ext}`,
          content: "",
          savedContent: "",
          diskContent: "",
          diskMtime: 0,
          diskSize: 0,
          dirty: false,
          error: null,
        });
        return;
      }
      if (startupAction === "folder" && typeof prefs.startupFolder === "string" && prefs.startupFolder.trim()) {
        const targetDir = prefs.startupFolder.trim();
        const st = await fs.stat(targetDir).catch(() => null);
        if (st?.exists && st.isDir) {
          await get().openFolder(targetDir);
          return;
        }
      }
      try {
        const recent = await fs.recentFolders();
        const first = recent.folders?.[0];
        if (first) {
          await get().openFolder(first.path);
        }
      } catch {
        /* 首次安装无最近目录：保持空工作区，由引导界面接管，不弹系统选择框 */
      }
      return;
    }
    await get().openFolder(MOCK_WORKSPACE_ROOT);
    // 浏览器演示：直接打开欢迎文档
    const welcome = pathUtil.join(MOCK_WORKSPACE_ROOT, "欢迎.md");
    await get().openFile(welcome);
    get().selectOnly(welcome);
  }),

  refresh: async (expandedOverride, extraState) => {
    invalidateDirCache();
    const { rootPath, expanded, activePath } = get();
    if (!rootPath) return;
    const gen = workspaceGeneration;
    const rGen = ++refreshGeneration;
    const targetExpanded = expandedOverride ?? expanded;
    try {
      const tree = await loadDir(rootPath);
      if (gen !== workspaceGeneration || rGen !== refreshGeneration || get().rootPath !== rootPath) return;
      // 保留展开状态，并行重新加载已展开目录（含本次新展开的目录）
      const reload = async (nodes: TreeNode[]): Promise<TreeNode[]> => {
        await Promise.all(
          nodes.map(async (node) => {
            if (node.isDir && targetExpanded.has(node.path)) {
              node.children = await loadDir(node.path);
              await reload(node.children);
            }
          }),
        );
        return nodes;
      };
      await reload(tree);
      if (gen !== workspaceGeneration || rGen !== refreshGeneration || get().rootPath !== rootPath) return;
      // 单步原子更新所有状态，绝不呈现未加载 children 的半成品中间帧
      set({
        tree,
        ...(expandedOverride ? { expanded: expandedOverride } : {}),
        ...(extraState ?? {}),
      });
      // 活动文件被外部删除时提示
      if (activePath && get().activePath === activePath) {
        const stat = await fs.stat(activePath);
        if (gen !== workspaceGeneration || get().activePath !== activePath) return;
        if (!stat.exists) set({ error: "当前文件已在外部被删除或移动" });
      }
    } catch (err) {
      if (gen === workspaceGeneration && get().rootPath === rootPath) {
        set({ error: String(err) });
      }
    }
  },

  toggleExpand: async (path) => {
    const { expanded, tree, rootPath } = get();
    const gen = workspaceGeneration;
    const next = new Set(expanded);
    if (next.has(path)) {
      next.delete(path);
      set({ expanded: next });
      return;
    }
    next.add(path);
    const node = findNode(tree, path);
    if (node?.isDir && node.children === null) {
      const cached = dirCache.get(path);
      if (cached) {
        set({
          expanded: next,
          tree: updateNode(get().tree, path, (n) => ({ ...n, children: cached })),
        });
        return;
      }
      // 冷目录：先展开并显示"载入中"占位，数据到达后替换——点击必须有即时反馈
      set({
        expanded: next,
        tree: updateNode(get().tree, path, (n) => ({
          ...n,
          children: [{ path: `${path}/__loading__`, name: "", isDir: false, size: 0, mtime: 0, children: [], loading: true }],
        })),
      });
      try {
        const children = await loadDir(path);
        if (gen !== workspaceGeneration || get().rootPath !== rootPath) return;
        set({ tree: updateNode(get().tree, path, (n) => ({ ...n, children })) });
      } catch (err) {
        if (gen !== workspaceGeneration || get().rootPath !== rootPath) return;
        set({
          tree: updateNode(get().tree, path, (n) => ({ ...n, children: null })),
          error: String(err),
        });
      }
    } else {
      set({ expanded: next });
    }
  },

  expandFolder: async (path) => {
    const { expanded, tree, rootPath } = get();
    if (!path || path === rootPath || expanded.has(path)) return;
    const gen = workspaceGeneration;
    const next = new Set(expanded);
    next.add(path);
    const node = findNode(tree, path);
    if (node?.isDir && node.children === null) {
      try {
        const children = await loadDir(path);
        if (gen !== workspaceGeneration || get().rootPath !== rootPath) return;
        set({
          expanded: next,
          tree: updateNode(get().tree, path, (n) => ({ ...n, children })),
        });
      } catch (err) {
        if (gen === workspaceGeneration && get().rootPath === rootPath) {
          set({ expanded: next, error: String(err) });
        }
      }
    } else {
      set({ expanded: next });
    }
  },

  expandTo: async (path) => {
    const { rootPath, expanded } = get();
    if (!rootPath) return;
    const gen = workspaceGeneration;
    const next = new Set(expanded);
    let dir = pathUtil.parent(path);
    const toLoad: string[] = [];
    while (dir.startsWith(rootPath) && dir !== rootPath) {
      if (!next.has(dir)) toLoad.push(dir);
      next.add(dir);
      dir = pathUtil.parent(dir);
    }
    set({ expanded: next });
    for (const d of toLoad.reverse()) {
      try {
        const children = await loadDir(d);
        if (gen !== workspaceGeneration || get().rootPath !== rootPath) return;
        set({ tree: updateNode(get().tree, d, (n) => ({ ...n, children })) });
      } catch {
        /* 目录可能已不存在 */
      }
    }
  },

  select: (path, opts = {}) => {
    const { selected, anchorPath, tree, expanded } = get();
    if (opts.shift && anchorPath) {
      const visible = flattenVisible(tree, expanded);
      const a = visible.findIndex((n) => n.path === anchorPath);
      const b = visible.findIndex((n) => n.path === path);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const range = visible.slice(lo, hi + 1).map((n) => n.path);
        set({ selected: new Set(range) });
        return;
      }
    }
    if (opts.toggle) {
      const next = new Set(selected);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      set({ selected: next, anchorPath: path });
      return;
    }
    set({ selected: new Set([path]), anchorPath: path });
  },

  selectOnly: (path) => set({ selected: new Set([path]), anchorPath: path }),
  clearSelection: () => set({ selected: new Set(), anchorPath: null }),

  openFile: async (path, opts) => {
    diagLog("info", "workspace.openFile", `path=${pathUtil.name(path)}`);
    const { activePath } = get();
    if (path === activePath) {
      // 搜索/快速打开跳转到当前文件时，文件树选中项也要跟随
      get().selectOnly(path);
      return;
    }
    const isPreview = Boolean(getPreviewKind(pathUtil.name(path)));
    const preStat = isPreview ? null : await fs.stat(path).catch(() => null);
    if (!isPreview && !(await confirmLargeFileIfNeeded(path, preStat?.size))) return;
    if (!(await ensureSavedBeforeSwitch())) return;
    // 在切换前记录当前文档的滚动位置，供后退/前进恢复
    const leavingScrollTop = getActiveEditorScrollTop();
    // 启动恢复/菜单直开文件时可能还没有工作区：挂载父目录，文件树才有上下文。
    if (!get().rootPath) {
      const dir = pathUtil.parent(path);
      if (dir && dir !== path) await get().openFolder(dir, { skipDirtyCheck: true }).catch(() => {});
    }
    try {
      const buildNavUpdate = (s: WorkspaceState) => {
        const syncedHistory = updateNavScrollTop(s.navHistory, s.navIndex, leavingScrollTop);
        const nav = opts?.fromHistory
          ? { navHistory: syncedHistory, navIndex: s.navIndex }
          : pushNavHistory(syncedHistory, s.navIndex, path);
        return {
          openTabs: pushTab(s.openTabs, path),
          closedTabs: s.closedTabs.filter((p) => p !== path),
          navHistory: nav.navHistory,
          navIndex: nav.navIndex,
          ...(opts?.fromHistory ? {} : { pendingRestoreScrollTop: null }),
        };
      };
      // 图片/PDF/音视频/不支持的二进制：不读文本（避免乱码与大文件内存浪费），
      // 由 EditorArea 按扩展名路由到对应预览视图。
      if (isPreview) {
        set((s) => ({
          activePath: path,
          content: "",
          savedContent: "",
          diskContent: "",
          diskMtime: 0,
          diskSize: 0,
          dirty: false,
          error: null,
          ...buildNavUpdate(s),
        }));
      } else {
        const content = await fs.readFile(path);
        const st = preStat ?? (await fs.stat(path).catch(() => null));
        set((s) => ({
          activePath: path,
          content,
          savedContent: content,
          diskContent: content,
          diskMtime: st?.mtime ?? 0,
          diskSize: st?.size ?? content.length,
          dirty: false,
          error: null,
          ...buildNavUpdate(s),
        }));
      }
      get().expandTo(path);
      get().selectOnly(path);
    } catch (err) {
      set({ error: `无法打开文件：${err}` });
    }
  },

  // 系统级打开（启动参数 / 访达双击）：文件不在当前工作区时先挂载其父目录。
  openPath: (path) => serialized(async () => {
    const st = await fs.stat(path).catch(() => null);
    if (!st?.exists || st.isDir) return;
    const isPreview = Boolean(getPreviewKind(pathUtil.name(path)));
    if (!isPreview && !(await confirmLargeFileIfNeeded(path, st.size))) return;
    const { rootPath } = get();
    const inWorkspace = Boolean(
      rootPath && (path === rootPath || path.startsWith(rootPath.endsWith("/") ? rootPath : rootPath + "/"))
    );
    if (!inWorkspace) {
      const dir = pathUtil.parent(path);
      await get().openFolder(dir).catch(() => {});
    }
    // 跳过重复体积确认：暂将确认记录于 bypassedLargePath，由 openFile 读取后清除
    bypassedLargePath = path;
    try {
      await get().openFile(path);
    } finally {
      if (bypassedLargePath === path) bypassedLargePath = null;
    }
  }),

  // 内置帮助文档：只读虚拟文档（help:// 前缀），不落盘、不进入文件树。
  openHelp: async (name, content, opts) => {
    if (!(await ensureSavedBeforeSwitch())) return;
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    const helpPath = `help://${name}`;
    const leavingScrollTop = getActiveEditorScrollTop();
    helpContentCache.set(helpPath, content);
    set((s) => {
      const syncedHistory = updateNavScrollTop(s.navHistory, s.navIndex, leavingScrollTop);
      const nav = opts?.fromHistory
        ? { navHistory: syncedHistory, navIndex: s.navIndex }
        : pushNavHistory(syncedHistory, s.navIndex, helpPath);
      return {
        activePath: helpPath,
        content,
        savedContent: content,
        diskContent: "",
        diskMtime: 0,
        diskSize: 0,
        dirty: false,
        error: null,
        openTabs: pushTab(s.openTabs, helpPath),
        navHistory: nav.navHistory,
        navIndex: nav.navIndex,
        ...(opts?.fromHistory ? {} : { pendingRestoreScrollTop: null }),
      };
    });
  },

  openTab: async (path) => {
    if (path.startsWith("help://")) {
      const cached = helpContentCache.get(path);
      if (cached != null) await get().openHelp(path.slice("help://".length), cached);
      return;
    }
    await get().openFile(path);
  },

  goBack: async () => {
    const { navHistory, navIndex } = get();
    if (navIndex <= 0) return;
    const leavingScrollTop = getActiveEditorScrollTop();
    const nextIdx = navIndex - 1;
    const target = navHistory[nextIdx];
    if (!target) return;
    const syncedHistory = updateNavScrollTop(navHistory, navIndex, leavingScrollTop);
    if (target.path.startsWith("help://")) {
      const cached = helpContentCache.get(target.path);
      if (cached == null) return;
      set({ navHistory: syncedHistory, navIndex: nextIdx, pendingRestoreScrollTop: target.scrollTop });
      await get().openHelp(target.path.slice("help://".length), cached, { fromHistory: true });
      return;
    }
    const st = await fs.stat(target.path).catch(() => null);
    if (!st?.exists) {
      set((s) => pruneNavAndTabs(s.openTabs, s.closedTabs, syncedHistory, s.navIndex, (p) => p === target.path));
      useUi.getState().toast(`文件已不存在：${pathUtil.name(target.path)}`, "warning");
      return;
    }
    set({ navHistory: syncedHistory, navIndex: nextIdx, pendingRestoreScrollTop: target.scrollTop });
    await get().openFile(target.path, { fromHistory: true });
  },

  goForward: async () => {
    const { navHistory, navIndex } = get();
    if (navIndex < 0 || navIndex >= navHistory.length - 1) return;
    const leavingScrollTop = getActiveEditorScrollTop();
    const nextIdx = navIndex + 1;
    const target = navHistory[nextIdx];
    if (!target) return;
    const syncedHistory = updateNavScrollTop(navHistory, navIndex, leavingScrollTop);
    if (target.path.startsWith("help://")) {
      const cached = helpContentCache.get(target.path);
      if (cached == null) return;
      set({ navHistory: syncedHistory, navIndex: nextIdx, pendingRestoreScrollTop: target.scrollTop });
      await get().openHelp(target.path.slice("help://".length), cached, { fromHistory: true });
      return;
    }
    const st = await fs.stat(target.path).catch(() => null);
    if (!st?.exists) {
      set((s) => pruneNavAndTabs(s.openTabs, s.closedTabs, syncedHistory, s.navIndex, (p) => p === target.path));
      useUi.getState().toast(`文件已不存在：${pathUtil.name(target.path)}`, "warning");
      return;
    }
    set({ navHistory: syncedHistory, navIndex: nextIdx, pendingRestoreScrollTop: target.scrollTop });
    await get().openFile(target.path, { fromHistory: true });
  },

  consumePendingScrollTop: () => {
    const val = get().pendingRestoreScrollTop;
    if (val !== null) set({ pendingRestoreScrollTop: null });
    return val;
  },

  closeTab: async (path) => {
    const { activePath, openTabs, closedTabs } = get();
    if (!openTabs.includes(path)) return;
    if (path === activePath && !(await ensureSavedBeforeSwitch())) return;
    const { nextTabs, fallbackPath } = removeTab(openTabs, path);
    const nextClosed = pushClosedTab(closedTabs, path);
    set({ openTabs: nextTabs, closedTabs: nextClosed });
    if (path === activePath) {
      if (fallbackPath) {
        if (fallbackPath.startsWith("help://")) {
          const cached = helpContentCache.get(fallbackPath);
          if (cached != null) {
            await get().openHelp(fallbackPath.slice("help://".length), cached);
            return;
          }
        } else {
          await get().openFile(fallbackPath);
          return;
        }
      }
      set({
        activePath: null,
        content: "",
        savedContent: "",
        diskContent: "",
        diskMtime: 0,
        diskSize: 0,
        dirty: false,
        error: null,
        pendingRestoreScrollTop: null,
      });
    }
  },

  closeOtherTabs: async (keepPath) => {
    const { activePath, openTabs, closedTabs } = get();
    const toClose = openTabs.filter((p) => p !== keepPath);
    if (toClose.length === 0) return;
    if (activePath && activePath !== keepPath && !(await ensureSavedBeforeSwitch())) return;
    let nextClosed = closedTabs;
    for (const p of toClose) nextClosed = pushClosedTab(nextClosed, p);
    set({ openTabs: openTabs.includes(keepPath) ? [keepPath] : [], closedTabs: nextClosed });
    if (activePath !== keepPath && openTabs.includes(keepPath)) {
      if (keepPath.startsWith("help://")) {
        const cached = helpContentCache.get(keepPath);
        if (cached != null) await get().openHelp(keepPath.slice("help://".length), cached);
      } else {
        await get().openFile(keepPath);
      }
    }
  },

  closeAllTabs: async () => {
    const { openTabs, closedTabs } = get();
    if (openTabs.length === 0) return;
    if (!(await ensureSavedBeforeSwitch())) return;
    let nextClosed = closedTabs;
    for (const p of openTabs) nextClosed = pushClosedTab(nextClosed, p);
    set({
      openTabs: [],
      closedTabs: nextClosed,
      activePath: null,
      content: "",
      savedContent: "",
      diskContent: "",
      diskMtime: 0,
      diskSize: 0,
      dirty: false,
      error: null,
      pendingRestoreScrollTop: null,
    });
  },

  reorderTab: (fromIndex, toIndex) => {
    set((s) => ({ openTabs: reorderTabs(s.openTabs, fromIndex, toIndex) }));
  },

  reopenClosedTab: async () => {
    const closed = [...get().closedTabs];
    while (closed.length > 0) {
      const target = closed.pop()!;
      const st = await fs.stat(target).catch(() => null);
      if (st?.exists && !st.isDir) {
        set({ closedTabs: closed });
        await get().openFile(target);
        return;
      }
    }
    set({ closedTabs: [] });
    useUi.getState().toast("没有可恢复的已关闭文件", "info");
  },

  setContent: (text) => {
    const { savedContent, activePath } = get();
    const dirty = text !== savedContent;
    set({ content: text, dirty });
    if (dirty && !activePath?.startsWith("help://")) {
      const draftName = activePath ? (pathUtil.name(activePath) || "autosave-draft.md") : "未命名.md";
      if (isTauri()) {
        invoke("setting.saveUnsavedDraft", {
          name: draftName,
          content: text,
        }).catch(() => {});
      }
      try {
        localStorage.setItem("arbor.latest_draft", JSON.stringify({ name: draftName, content: text }));
      } catch { /* ignore */ }
    }
    // 自动保存（800ms 防抖；设置在 UI store 里控制开关，这里默认开启；未落盘的新文档不弹自动保存窗）
    if (dirty && activePath && !activePath.startsWith("untitled://") && useUiAutoSave()) {
      if (autoSaveTimer) clearTimeout(autoSaveTimer);
      autoSaveTimer = setTimeout(() => {
        diagLog("info", "workspace.autoSaveTimer", `path=${pathUtil.name(activePath)}`);
        get().save();
      }, 800);
    }
  },

  // 编辑器内部事务变更时立即标记未保存，避免防抖窗口期内切走或手动保存误判为未修改。
  markDirty: () => {
    const { activePath, dirty } = get();
    if (activePath?.startsWith("help://") || dirty) return;
    set({ dirty: true });
  },

  // 建立加载基线：编辑器规范化序列化后回写，不标记 dirty、不触发自动保存。
  setBaseline: (text) => {
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    set({ content: text, savedContent: text, dirty: false });
  },

  // 从外部或磁盘全量重载文档：递增 reloadToken 强行同步底层富文本/源码编辑器
  reloadDocument: async (text?: string, stat?: { mtime?: number; size?: number }) => {
    const { activePath } = get();
    if (!activePath || activePath.startsWith("help://")) return false;
    let nextContent = text;
    let nextMtime = stat?.mtime;
    let nextSize = stat?.size;
    if (nextContent === undefined) {
      try {
        const [diskText, st] = await Promise.all([
          fs.readFile(activePath),
          fs.stat(activePath).catch(() => null),
        ]);
        nextContent = diskText;
        nextMtime = st?.mtime ?? 0;
        nextSize = st?.size ?? diskText.length;
      } catch (err) {
        console.error("reloadDocument readFile error", err);
        return false;
      }
    } else if (nextMtime === undefined || nextSize === undefined) {
      const st = await fs.stat(activePath).catch(() => null);
      nextMtime = nextMtime ?? st?.mtime ?? 0;
      nextSize = nextSize ?? st?.size ?? nextContent.length;
    }
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    set((s) => ({
      content: nextContent,
      savedContent: nextContent,
      diskContent: nextContent,
      diskMtime: nextMtime ?? 0,
      diskSize: nextSize ?? nextContent.length,
      dirty: false,
      reloadToken: s.reloadToken + 1,
    }));
    return true;
  },

  // 重新从磁盘读取文档与刷新目录树
  reloadFromDisk: async () => {
    const reloadedDoc = await get().reloadDocument();
    if (get().rootPath) {
      await get().refresh().catch(() => {});
    }
    return reloadedDoc;
  },

  ensureSavedBeforeExit: () => ensureSavedBeforeSwitch(),

  save: (opts) => {
    diagLog("info", "workspace.save", `enter dirty=${get().dirty} inFlight=${saveInFlightCount}`);
    flushActiveEditor();
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    return withSaveLock(async () => {
      saveInFlightCount++;
      try {
        flushActiveEditor();
        const { activePath, content, dirty, rootPath } = get();
        if (activePath?.startsWith("help://")) return false;
        let targetPath = activePath;
        if (!targetPath || targetPath.startsWith("untitled://")) {
          if (!dirty && !content && !opts?.force) return true;
          const defaultExt = String(useUi.getState().prefs.defaultFileExt ?? "md").replace(/^\./, "") || "md";
          const defaultName = targetPath?.startsWith("untitled://")
            ? targetPath.replace(/^untitled:\/\//, "") || `未命名.${defaultExt}`
            : `未命名.${defaultExt}`;
          const defaultPath = rootPath ? pathUtil.join(rootPath, defaultName) : defaultName;
          const res = await invoke<{ canceled: boolean; filePath: string | null }>("dialog.showSaveDialog", {
            title: t("保存文档"),
            defaultPath,
            filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
          }).catch(() => null);
          if (!res || res.canceled || !res.filePath) return false;
          targetPath = res.filePath;
        } else if (!dirty && !opts?.force) {
          return true;
        }
        diagLog("info", "workspace.save", `commit target=${pathUtil.name(targetPath)} len=${content.length}`);
        return await commitSaveToPath(targetPath, content);
      } catch (err) {
        diagLog("error", "workspace.save", `error=${String(err)}`);
        set({ error: `保存失败：${err}` });
        return false;
      } finally {
        saveInFlightCount = Math.max(0, saveInFlightCount - 1);
      }
    });
  },

  saveAs: () => {
    diagLog("info", "workspace.saveAs", `enter inFlight=${saveInFlightCount}`);
    flushActiveEditor();
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    return withSaveLock(async () => {
      saveInFlightCount++;
      try {
        flushActiveEditor();
        const { activePath, content, rootPath } = get();
        const defaultExt = String(useUi.getState().prefs.defaultFileExt ?? "md").replace(/^\./, "") || "md";
        let defaultPath: string;
        if (activePath && !activePath.startsWith("help://") && !activePath.startsWith("untitled://")) {
          defaultPath = activePath;
        } else {
          const baseName = activePath?.startsWith("untitled://")
            ? activePath.replace(/^untitled:\/\//, "")
            : activePath?.startsWith("help://")
              ? `${activePath.replace(/^help:\/\//, "").replace(/\.md$/i, "")}.${defaultExt}`
              : `未命名.${defaultExt}`;
          const safeName = baseName || `未命名.${defaultExt}`;
          defaultPath = rootPath ? pathUtil.join(rootPath, safeName) : safeName;
        }
        const res = await invoke<{ canceled: boolean; filePath: string | null }>("dialog.showSaveDialog", {
          title: t("另存为"),
          defaultPath,
          filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
        }).catch(() => null);
        if (!res || res.canceled || !res.filePath) return false;
        return await commitSaveToPath(res.filePath, content);
      } catch (err) {
        diagLog("error", "workspace.saveAs", `error=${String(err)}`);
        set({ error: `保存失败：${err}` });
        return false;
      } finally {
        saveInFlightCount = Math.max(0, saveInFlightCount - 1);
      }
    });
  },

  createFile: async (parentDir, name) => {
    const defaultExt = String(useUi.getState().prefs.defaultFileExt ?? "md").replace(/^\./, "") || "md";
    const extWithDot = `.${defaultExt}`;
    const base = name ? (name.includes(".") ? name : `${name}${extWithDot}`) : `未命名${extWithDot}`;
    let candidate = pathUtil.join(parentDir, base);
    let i = 2;
    const stem = pathUtil.stem(base);
    const ext = base.includes(".") ? base.slice(base.lastIndexOf(".")) : extWithDot;
    while ((await fs.stat(candidate)).exists) {
      candidate = pathUtil.join(parentDir, `${stem} ${i++}${ext}`);
    }
    const ok = await fs.newFile(candidate);
    if (!ok) return null;
    await get().refresh();
    get().selectOnly(candidate);
    await get().openFile(candidate);
    return candidate;
  },

  createFolder: async (parentDir, name) => {
    const base = name ?? "新建文件夹";
    let candidate = pathUtil.join(parentDir, base);
    let i = 2;
    while ((await fs.stat(candidate)).exists) {
      candidate = pathUtil.join(parentDir, `${base} ${i++}`);
    }
    const ok = await fs.newFolder(candidate);
    if (!ok) return null;
    const { expanded } = get();
    const next = new Set(expanded);
    next.add(parentDir);
    next.add(candidate);
    set({ expanded: next });
    await get().refresh();
    get().selectOnly(candidate);
    return candidate;
  },

  rename: async (path, newName) => {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === pathUtil.name(path)) return false;
    const to = pathUtil.join(pathUtil.parent(path), trimmed);
    if ((await fs.stat(to)).exists) {
      set({ error: `已存在同名文件：${trimmed}` });
      return false;
    }
    const ok = await fs.rename(path, to);
    if (!ok) {
      set({ error: "重命名失败" });
      return false;
    }
    const { activePath, selected, expanded, openTabs, closedTabs, navHistory, navIndex } = get();
    const remap = (p: string) => (p === path || pathUtil.isUnder(p, path) ? to + p.slice(path.length) : p);
    set({
      activePath: activePath ? remap(activePath) : null,
      selected: new Set([...selected].map(remap)),
      expanded: new Set([...expanded].map(remap)),
      ...remapNavAndTabs(openTabs, closedTabs, navHistory, navIndex, remap),
    });
    await get().refresh();
    return true;
  },

  trash: async (paths) => {
    for (const path of paths) {
      await fs.trash(path);
    }
    const { activePath, selected, expanded, openTabs, closedTabs, navHistory, navIndex } = get();
    const gone = (p: string) => paths.some((t) => p === t || pathUtil.isUnder(p, t));
    set({
      selected: new Set([...selected].filter((p) => !gone(p))),
      expanded: new Set([...expanded].filter((p) => !gone(p))),
      ...pruneNavAndTabs(openTabs, closedTabs, navHistory, navIndex, gone),
      ...(activePath && gone(activePath)
        ? { activePath: null, content: "", savedContent: "", diskContent: "", diskMtime: 0, diskSize: 0, dirty: false }
        : {}),
    });
    await get().refresh();
  },

  move: async (paths, targetDir) => {
    const errors: string[] = [];
    const moved: { from: string; to: string }[] = [];
    const renamed: string[] = [];
    const norm = (p: string) => {
      let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
      if (/^[a-zA-Z]:\//.test(s)) s = s[0].toUpperCase() + s.slice(1);
      return s;
    };
    const normTargetDir = norm(targetDir);

    for (const path of paths) {
      const normP = norm(path);
      // 不能移入自身或移入自身的子孙目录
      if (normP === normTargetDir || normTargetDir.startsWith(normP + "/")) continue;

      const normParent = norm(pathUtil.parent(path));
      // 如果目标目录就是当前所在的父目录（原地操作），跳过
      if (normParent === normTargetDir) continue;

      const baseName = pathUtil.name(path);
      let targetName = baseName;
      let to = pathUtil.join(normTargetDir, targetName);
      let normTo = norm(to);

      // 目标路径与源路径相同，跳过
      if (normTo === normP) continue;

      // 如果目标位置已存在同名项目（如不同层级移入）：自动递增编号保存两者，避免阻断
      if ((await fs.stat(to)).exists) {
        const stem = pathUtil.stem(baseName);
        const ext = baseName.includes(".") ? baseName.slice(baseName.lastIndexOf(".")) : "";
        let counter = 2;
        while ((await fs.stat(to)).exists) {
          targetName = `${stem} ${counter++}${ext}`;
          to = pathUtil.join(normTargetDir, targetName);
        }
        renamed.push(`${baseName} → ${targetName}`);
      }

      if (await fs.move(path, to)) moved.push({ from: path, to });
      else errors.push(`移动失败：${baseName}`);
    }
    if (moved.length) {
      const { activePath, selected, expanded, rootPath } = get();
      const nextExpanded = new Set([...expanded]);
      const normRoot = norm(rootPath);
      if (normTargetDir && normTargetDir !== normRoot) {
        // 目标目录及其所有祖先目录都加入展开列表
        let cur: string | null = normTargetDir;
        while (cur && cur.startsWith(normRoot) && cur !== normRoot) {
          nextExpanded.add(cur);
          const parentDir: string = norm(pathUtil.parent(cur));
          cur = parentDir !== cur ? parentDir : null;
        }
      }
      // 只重映射真正成功的路径；失败项保持原位，避免选中态指向不存在的文件
      const remap = (p: string) => {
        const hit = moved
          .filter(({ from }) => p === from || pathUtil.isUnder(p, from))
          .sort((a, b) => b.from.length - a.from.length)[0];
        return hit ? hit.to + p.slice(hit.from.length) : p;
      };
      const nextSelected = new Set(moved.map((m) => m.to));
      const finalExpanded = new Set([...nextExpanded].map(remap));

      // 单步原子更新：直接在后台把已展开及新展开的子目录全部读取完毕后一次性呈现，绝无闪烁跳变！
      const { openTabs, closedTabs, navHistory, navIndex } = get();
      await get().refresh(finalExpanded, {
        activePath: activePath ? remap(activePath) : null,
        selected: nextSelected.size ? nextSelected : new Set([...selected].map(remap)),
        error: errors[0] ?? null,
        ...remapNavAndTabs(openTabs, closedTabs, navHistory, navIndex, remap),
      });
    } else if (errors.length) {
      set({ error: errors[0] });
    }
    return { moved: moved.length, errors, renamed };
  },

  duplicate: async (path) => {
    const result = await fs.duplicate(path);
    if (result) {
      await get().refresh();
      get().selectOnly(result);
    }
  },

  loadRecent: async () => {
    try {
      const { folders } = await fs.recentFolders();
      set({ recentFolders: folders ?? [] });
    } catch {
      /* ignore */
    }
  },

  clearRecent: async () => {
    try {
      await fs.clearRecentHistory();
      set({ recentFolders: [] });
    } catch {
      /* ignore */
    }
  },

  checkExternalChange: async () => {
    if (externalCheckPromise) return externalCheckPromise;
    const now = performance.now();
    if (now - lastExternalCheckAt < 300) return;
    lastExternalCheckAt = now;

    const run = async () => {
      const { activePath, diskContent, diskMtime, diskSize, dirty } = get();
      if (
        !activePath ||
        activePath.startsWith("help://") ||
        getPreviewKind(pathUtil.name(activePath)) ||
        saveInFlightCount > 0
      ) {
        return;
      }
      try {
        const st = await fs.stat(activePath);
        if (!st?.exists || st.isDir) return;
        if (get().activePath !== activePath || saveInFlightCount > 0) return;

        // 优先比对磁盘 mtime 与文件大小：Windows 拖动/聚焦窗口会高频触发 focus，元数据未变直接跳过
        if (diskMtime > 0 && st.mtime === diskMtime && st.size === diskSize) {
          return;
        }

        const diskText = await fs.readFile(activePath);
        if (get().activePath !== activePath || saveInFlightCount > 0) return;

        // 与磁盘原始文本（diskContent）比对，避免因 CRLF 换行或编辑器规范化序列化造成误判
        if (diskText === diskContent) {
          set({ diskMtime: st.mtime, diskSize: st.size });
          return;
        }

        if (!dirty) {
          await get().reloadDocument(diskText, { mtime: st.mtime, size: st.size });
          useUi.getState().toast(t("文件已被外部修改，已自动重新加载"), "info");
        } else {
          const ok = await useUi.getState().confirm({
            title: t("文件已被外部修改"),
            message: t(
              "文件「{name}」在磁盘上已被外部程序修改。\n\n是否从磁盘重新加载最新内容？\n（选择“确定”丢弃当前未保存内容并重载；选择“取消”保留当前编辑）",
              { name: pathUtil.name(activePath) },
            ),
            confirmText: t("从磁盘重载"),
            cancelText: t("保留当前编辑"),
            danger: true,
          });
          if (ok) {
            await get().reloadDocument(diskText, { mtime: st.mtime, size: st.size });
            useUi.getState().toast(t("已重新加载磁盘最新版本"), "success");
          } else {
            // 用户明确选择保留当前编辑，同步记录当前磁盘快照以免下次聚焦继续重复弹窗
            set({ diskContent: diskText, diskMtime: st.mtime, diskSize: st.size });
          }
        }
      } catch {
        /* 外部删除或无权限，静默跳过 */
      }
    };

    externalCheckPromise = run().finally(() => {
      externalCheckPromise = null;
    });
    return externalCheckPromise;
  },
}));

/* 自动保存开关由 UI store 提供；避免循环依赖用惰性读取。 */
let autoSaveEnabled = true;
export function setAutoSave(enabled: boolean) {
  autoSaveEnabled = enabled;
}
let finalNewlineEnabled = true;
export function setFinalNewline(enabled: boolean) {
  finalNewlineEnabled = enabled;
}
let restoreSessionEnabled = true;
export function setRestoreSession(enabled: boolean) {
  restoreSessionEnabled = enabled;
}
function useUiAutoSave(): boolean {
  return autoSaveEnabled && useUi.getState().autoSave !== false;
}