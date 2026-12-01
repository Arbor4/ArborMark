import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Modal } from "@/components/common";
import { fs } from "@/bridge/fs";
import { useLang } from "@/bridge/i18n";
import { formatBytes, formatEta } from "@/bridge/updater";
import { useUpdater } from "@/stores/updater";
import { useWorkspace } from "@/stores/workspace";

export function UpdateModal() {
  const { t } = useLang();
  const modalOpen = useUpdater((s) => s.modalOpen);
  const phase = useUpdater((s) => s.phase);
  const info = useUpdater((s) => s.info);
  const downloadedBytes = useUpdater((s) => s.downloadedBytes);
  const totalBytes = useUpdater((s) => s.totalBytes);
  const percent = useUpdater((s) => s.percent);
  const speed = useUpdater((s) => s.speed);
  const verified = useUpdater((s) => s.verified);
  const downloadedFilePath = useUpdater((s) => s.downloadedFilePath);
  const installMessage = useUpdater((s) => s.installMessage);
  const error = useUpdater((s) => s.error);

  const closeModal = useUpdater((s) => s.closeModal);
  const skipVersion = useUpdater((s) => s.skipVersion);
  const checkForUpdates = useUpdater((s) => s.checkForUpdates);
  const startDownload = useUpdater((s) => s.startDownload);
  const cancelDownload = useUpdater((s) => s.cancelDownload);
  const installUpdate = useUpdater((s) => s.installUpdate);

  const dirty = useWorkspace((s) => s.dirty);

  const isBusyDownloading = phase === "downloading" || phase === "verifying";
  const remainingBytes = totalBytes > downloadedBytes ? totalBytes - downloadedBytes : 0;
  const etaText = phase === "downloading" ? formatEta(remainingBytes, speed) : "";

  const headerTitle =
    phase === "checking"
      ? t("正在检查更新…")
      : phase === "downloading" || phase === "verifying"
        ? t("正在下载更新")
        : phase === "downloaded"
          ? t("更新已准备就绪")
          : phase === "installing"
            ? t("正在准备安装…")
            : phase === "error"
              ? t("更新遇到问题")
              : t("发现新版本");

  return (
    <Modal open={modalOpen} onClose={closeModal} width={480} labelledBy="am-update-title">
      <div className="flex flex-col">
        {/* 头部 */}
        <div className="flex items-start justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              {phase === "checking" || phase === "installing" || isBusyDownloading ? (
                <Loader2 size={20} className="animate-spin" />
              ) : phase === "downloaded" ? (
                <CheckCircle2 size={20} className="text-ok" />
              ) : phase === "error" ? (
                <AlertTriangle size={20} className="text-danger" />
              ) : (
                <Sparkles size={20} />
              )}
            </div>
            <div>
              <h3 id="am-update-title" className="text-[14.5px] font-semibold text-ink">
                {headerTitle}
              </h3>
              {info && (
                <p className="mt-0.5 text-[12px] text-ink-muted">
                  ArborMark v{info.currentVersion} →{" "}
                  <span className="font-medium text-accent">v{info.latestVersion}</span>
                  {info.assetSize ? ` · ${formatBytes(info.assetSize)}` : ""}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            aria-label={t("关闭")}
            onClick={closeModal}
            className="rounded-md p-1 text-ink-muted transition-colors hover:bg-hover hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        {/* 主体 */}
        <div className="space-y-4 px-5 py-4">
          {phase === "checking" && (
            <div className="flex items-center gap-2.5 rounded-lg border border-line bg-field px-3.5 py-3 text-[12.5px] text-ink-secondary">
              <Loader2 size={15} className="shrink-0 animate-spin text-accent" />
              <span>{t("正在连接 GitHub Releases 获取最新版本信息…")}</span>
            </div>
          )}

          {info?.releaseNotes && phase !== "checking" && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-medium text-ink-muted">
                <span>{t("更新说明：")}</span>
                {info.publishedAt && (
                  <span>{info.publishedAt.slice(0, 10)}</span>
                )}
              </div>
              <div className="max-h-[180px] overflow-y-auto rounded-lg border border-line bg-field px-3.5 py-2.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink-secondary">
                {info.releaseNotes.trim()}
              </div>
            </div>
          )}

          {/* 下载进度区 */}
          {(phase === "downloading" || phase === "verifying") && (
            <div className="space-y-2 rounded-lg border border-line bg-field p-3.5">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="truncate font-medium text-ink">
                  {phase === "verifying"
                    ? t("正在校验安装包完整性…")
                    : info?.assetName || t("正在下载安装包…")}
                </span>
                <span className="shrink-0 font-mono text-[11.5px] font-medium text-accent">
                  {totalBytes > 0 ? `${Math.round(percent)}%` : formatBytes(downloadedBytes)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-line">
                <div
                  className={`h-full rounded-full bg-accent transition-[width] duration-150 ease-out ${
                    totalBytes === 0 ? "animate-pulse" : ""
                  }`}
                  style={{
                    width: totalBytes > 0 ? `${Math.min(100, Math.max(2, percent))}%` : "45%",
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-ink-muted">
                <span>
                  {totalBytes > 0
                    ? `${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)}`
                    : formatBytes(downloadedBytes)}
                </span>
                <span>
                  {speed > 0 ? `${formatBytes(speed)}/s` : ""}
                  {etaText ? ` · ${t("剩余约 {eta}", { eta: etaText })}` : ""}
                </span>
              </div>
            </div>
          )}

          {/* 下载完成：提示安装 */}
          {phase === "downloaded" && (
            <div className="space-y-2.5 rounded-lg border border-ok/30 bg-ok/5 p-3.5">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-ok" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-ink">
                      {t("新版本下载完成，是否立即安装？")}
                    </span>
                    {verified && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-ok/15 px-2 py-0.5 text-[10.5px] font-medium text-ok">
                        <ShieldCheck size={11} />
                        {t("SHA-256 校验通过")}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate text-[11.5px] text-ink-muted">
                    {info?.assetName || downloadedFilePath}
                    {totalBytes > 0 ? ` (${formatBytes(totalBytes)})` : ""}
                  </p>
                  {installMessage && (
                    <p className="mt-1.5 text-[11.5px] text-accent">{installMessage}</p>
                  )}
                </div>
              </div>
              {dirty && (
                <div className="flex items-start gap-2 rounded-md border border-warn/30 bg-warn/10 px-2.5 py-2 text-[11.5px] text-ink-secondary">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
                  <span>{t("当前有未保存的文档修改，建议先保存文件后再立即安装更新。")}</span>
                </div>
              )}
            </div>
          )}

          {/* 安装启动中 */}
          {phase === "installing" && (
            <div className="flex items-center gap-2.5 rounded-lg border border-accent/30 bg-accent-soft px-3.5 py-3 text-[12.5px] text-ink">
              <Loader2 size={15} className="shrink-0 animate-spin text-accent" />
              <span>{installMessage || t("正在应用更新并准备重启，请稍候…")}</span>
            </div>
          )}

          {/* 错误提示 */}
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[12px] text-danger">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-field/60 px-5 py-3">
          <div className="flex items-center gap-1.5">
            {info?.releaseUrl && (
              <button
                type="button"
                onClick={() => fs.openExternal(info.releaseUrl)}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] text-ink-muted transition-colors hover:bg-hover hover:text-ink"
              >
                <ExternalLink size={12} />
                {t("查看发布页")}
              </button>
            )}
            {phase === "available" && info?.latestVersion && (
              <button
                type="button"
                onClick={() => skipVersion(info.latestVersion)}
                className="flex h-7 items-center rounded-md px-2 text-[11.5px] text-ink-muted transition-colors hover:bg-hover hover:text-ink"
              >
                {t("跳过此版本")}
              </button>
            )}
            {phase === "downloaded" && downloadedFilePath && (
              <button
                type="button"
                onClick={() => fs.showInFolder(downloadedFilePath)}
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] text-ink-muted transition-colors hover:bg-hover hover:text-ink"
              >
                <FolderOpen size={12} />
                {t("在文件夹中显示")}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {phase === "checking" && (
              <button
                type="button"
                onClick={closeModal}
                className="h-7 rounded-md border border-line px-3 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
              >
                {t("后台检查")}
              </button>
            )}

            {phase === "available" && (
              <>
                <button
                  type="button"
                  onClick={closeModal}
                  className="h-7 rounded-md border border-line px-3 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
                >
                  {t("稍后再说")}
                </button>
                <button
                  type="button"
                  onClick={() => startDownload()}
                  className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-medium text-on-accent transition-colors hover:bg-accent-hover"
                >
                  <Download size={13} />
                  {t("立即更新")}
                </button>
              </>
            )}

            {isBusyDownloading && (
              <>
                <button
                  type="button"
                  onClick={() => cancelDownload()}
                  className="h-7 rounded-md border border-line px-3 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-danger"
                >
                  {t("取消下载")}
                </button>
                <button
                  type="button"
                  onClick={closeModal}
                  className="h-7 rounded-md bg-accent-soft px-3 text-[12px] font-medium text-accent transition-colors hover:opacity-90"
                >
                  {t("后台下载")}
                </button>
              </>
            )}

            {phase === "downloaded" && (
              <>
                <button
                  type="button"
                  onClick={closeModal}
                  className="h-7 rounded-md border border-line px-3 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
                >
                  {t("稍后安装")}
                </button>
                <button
                  type="button"
                  onClick={() => installUpdate()}
                  className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-medium text-on-accent transition-colors hover:bg-accent-hover"
                >
                  <ArrowUpCircle size={13} />
                  {t("立即安装")}
                </button>
              </>
            )}

            {phase === "error" && (
              <>
                <button
                  type="button"
                  onClick={closeModal}
                  className="h-7 rounded-md border border-line px-3 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
                >
                  {t("关闭")}
                </button>
                <button
                  type="button"
                  onClick={() => (info?.hasUpdate && info?.downloadUrl ? startDownload() : checkForUpdates(true))}
                  className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-3.5 text-[12px] font-medium text-on-accent transition-colors hover:bg-accent-hover"
                >
                  <RefreshCw size={12} />
                  {t("重试")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
