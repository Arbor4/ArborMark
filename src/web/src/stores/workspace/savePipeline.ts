/**
 * 工作区保存队列、自动保存偏好与大文件确认管线（零循环依赖设计）。
 */
import { fs, pathUtil } from "@/bridge/fs";
import { t } from "@/bridge/i18n";
import { diagLog } from "@/bridge/logger";
import { flushActiveEditor } from "@/components/editor/activeEditor";
import { useUi } from "@/stores/ui";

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
export function isRestoreSessionEnabled(): boolean {
  return restoreSessionEnabled;
}
export function useUiAutoSave(): boolean {
  return autoSaveEnabled && useUi.getState().autoSave !== false;
}

/** 格式化字节数为可读体积文本 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Number((bytes / 1024).toFixed(1))} KB`;
  return `${Number((bytes / (1024 * 1024)).toFixed(2))} MB`;
}

let bypassedLargePath: string | null = null;
export function setBypassedLargePath(path: string | null) {
  bypassedLargePath = path;
}
export function getBypassedLargePath(): string | null {
  return bypassedLargePath;
}

/** 根据偏好设置校验大文件并弹窗确认是否打开；返回 true 表示允许继续打开。 */
export async function confirmLargeFileIfNeeded(path: string, byteSize?: number): Promise<boolean> {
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

let saveChain: Promise<unknown> = Promise.resolve();

export function withSaveLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = saveChain.then(fn, fn);
  saveChain = run.catch(() => {});
  return run;
}

export interface SaveSwitchContext {
  clearAutoSaveTimer: () => void;
  getState: () => {
    dirty: boolean;
    activePath: string | null;
    save: (opts?: { force?: boolean }) => Promise<boolean>;
  };
}

/**
 * 切换文件、目录或帮助文档前，同步冲刷活动编辑器的未防抖修改并处理未保存状态。
 * 返回 true 表示可继续切换；返回 false 表示保存失败或用户取消。
 */
export async function ensureSavedBeforeSwitch(ctx: SaveSwitchContext): Promise<boolean> {
  flushActiveEditor();
  ctx.clearAutoSaveTimer();
  const { dirty, activePath, save } = ctx.getState();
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

export interface CommitSaveContext {
  getState: () => {
    content: string;
    diskMtime: number;
    rootPath: string;
    refresh: () => Promise<void>;
    selectOnly: (path: string) => void;
  };
  applySaved: (patch: {
    activePath: string;
    content: string;
    savedContent: string;
    diskContent: string;
    diskMtime: number;
    diskSize: number;
    dirty: boolean;
    error: null;
  }) => void;
}

export async function commitSaveToPath(
  targetPath: string,
  capturedContent: string,
  ctx: CommitSaveContext,
): Promise<boolean> {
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
  const diskMtime = st?.mtime ?? ctx.getState().diskMtime;
  const diskSize = st?.size ?? out.length;
  // 内存编辑态统一以 LF 为基线（避免 CodeMirror / Milkdown 的 \n 序列化与 CRLF 落盘串产生假差异）；
  // 仅磁盘快照 diskContent 保留真实落盘文本（含 \r\n）。
  const editorBaseline = eol === "crlf" ? out.replace(/\r\n/g, "\n") : out;
  const currentContent = ctx.getState().content;
  const unchanged = currentContent === capturedContent || currentContent === editorBaseline;
  ctx.applySaved({
    activePath: targetPath,
    content: unchanged ? editorBaseline : currentContent,
    savedContent: editorBaseline,
    diskContent: out,
    diskMtime,
    diskSize,
    dirty: !unchanged,
    error: null,
  });
  const root = ctx.getState().rootPath;
  if (root && pathUtil.isUnder(targetPath, root)) {
    void ctx.getState().refresh().then(() => ctx.getState().selectOnly(targetPath)).catch(() => {});
  }
  return true;
}
