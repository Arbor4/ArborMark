import { create } from "zustand";
import { fs } from "@/bridge/fs";
import { t } from "@/bridge/i18n";
import { invoke, isTauri, listen } from "@/bridge/ipc";
import {
  checkUpdateFromGitHub,
  type DownloadProgressEvent,
  type InstallResult,
  type UpdateInfo,
} from "@/bridge/updater";
import { useUi } from "@/stores/ui";

export type UpdaterPhase =
  | "idle"
  | "checking"
  | "available"
  | "up_to_date"
  | "downloading"
  | "verifying"
  | "downloaded"
  | "installing"
  | "error";

const SKIP_KEY = "arbor.skippedUpdateVersion";

function loadSkippedVersion(): string | null {
  try {
    return localStorage.getItem(SKIP_KEY);
  } catch {
    return null;
  }
}

function saveSkippedVersion(ver: string | null) {
  try {
    if (ver) localStorage.setItem(SKIP_KEY, ver);
    else localStorage.removeItem(SKIP_KEY);
  } catch {
    /* ignore */
  }
}

interface UpdaterState {
  modalOpen: boolean;
  phase: UpdaterPhase;
  info: UpdateInfo | null;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speed: number;
  verified: boolean;
  downloadedFilePath: string | null;
  installMessage: string | null;
  error: string | null;
  skippedVersion: string | null;

  openModal: () => void;
  closeModal: () => void;
  skipVersion: (version: string) => void;
  checkForUpdates: (interactive?: boolean) => Promise<void>;
  startDownload: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  installUpdate: () => Promise<void>;
}

let activeUnlisten: (() => void) | null = null;

function clearProgressListener() {
  if (activeUnlisten) {
    activeUnlisten();
    activeUnlisten = null;
  }
}

export const useUpdater = create<UpdaterState>((set, get) => ({
  modalOpen: false,
  phase: "idle",
  info: null,
  downloadedBytes: 0,
  totalBytes: 0,
  percent: 0,
  speed: 0,
  verified: false,
  downloadedFilePath: null,
  installMessage: null,
  error: null,
  skippedVersion: loadSkippedVersion(),

  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),

  skipVersion: (version) => {
    saveSkippedVersion(version);
    set({ skippedVersion: version, modalOpen: false });
  },

  checkForUpdates: async (interactive = true) => {
    const state = get();
    const ui = useUi.getState();

    // 正在下载、校验或已就绪安装时，直接唤起进度/安装弹窗，避免打断当前下载
    if (
      state.phase === "downloading" ||
      state.phase === "verifying" ||
      state.phase === "downloaded" ||
      state.phase === "installing"
    ) {
      if (interactive) {
        set({ modalOpen: true });
      }
      return;
    }

    if (state.phase === "checking") {
      if (interactive) set({ modalOpen: true });
      return;
    }

    set({
      phase: "checking",
      error: null,
      installMessage: null,
      ...(interactive ? { modalOpen: true } : {}),
    });

    try {
      const info = await checkUpdateFromGitHub();
      if (info.hasUpdate) {
        set({
          info,
          phase: "available",
          totalBytes: info.assetSize ?? 0,
          downloadedBytes: 0,
          percent: 0,
          speed: 0,
          verified: false,
          downloadedFilePath: null,
          error: null,
        });

        if (interactive) {
          set({ modalOpen: true });
        } else if (info.latestVersion !== get().skippedVersion) {
          ui.toast(
            t("发现新版本 ArborMark v{latest}（当前版本 v{current}）！", {
              latest: info.latestVersion,
              current: info.currentVersion,
            }),
            "info",
            {
              label: t("立即更新"),
              run: () => {
                void useUpdater.getState().startDownload();
              },
            },
          );
        }
      } else {
        set({ info, phase: "up_to_date", error: null });
        if (interactive) {
          set({ modalOpen: false });
          ui.toast(t("已是最新版本 (v{v})", { v: info.currentVersion }), "success");
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("检查更新失败，请检查网络连接");
      set({
        phase: "error",
        error: msg || t("检查更新失败，请检查网络连接"),
      });
      if (interactive) {
        ui.toast(t("检查更新失败，请检查网络连接"), "danger");
      }
    }
  },

  startDownload: async () => {
    const state = get();
    const ui = useUi.getState();

    // 若尚未检查或当前无更新信息，先执行检查后再按需下载
    let info = state.info;
    if (!info) {
      await get().checkForUpdates(true);
      info = get().info;
      if (!info?.hasUpdate) return;
    }

    if (state.phase === "downloading" || state.phase === "verifying") {
      set({ modalOpen: true });
      return;
    }

    if (state.phase === "downloaded" && state.downloadedFilePath) {
      set({ modalOpen: true });
      return;
    }

    if (!isTauri() || !info.downloadUrl) {
      await fs.openExternal(info.downloadUrl || info.releaseUrl);
      return;
    }

    clearProgressListener();
    set({
      modalOpen: true,
      phase: "downloading",
      downloadedBytes: 0,
      totalBytes: info.assetSize ?? 0,
      percent: 0,
      speed: 0,
      verified: false,
      downloadedFilePath: null,
      installMessage: null,
      error: null,
    });

    try {
      activeUnlisten = await listen<DownloadProgressEvent>("updater:progress", (ev) => {
        if (!ev) return;
        if (ev.status === "downloading") {
          set((s) => ({
            phase: "downloading",
            downloadedBytes: ev.downloaded ?? s.downloadedBytes,
            totalBytes: ev.total && ev.total > 0 ? ev.total : s.totalBytes,
            percent: typeof ev.percent === "number" ? ev.percent : s.percent,
            speed: ev.speed ?? s.speed,
          }));
        } else if (ev.status === "verifying") {
          set((s) => ({
            phase: "verifying",
            downloadedBytes: ev.downloaded ?? s.totalBytes,
            totalBytes: ev.total ?? s.totalBytes,
            percent: 100,
            speed: 0,
          }));
        } else if (ev.status === "downloaded") {
          set((s) => ({
            phase: "downloaded",
            downloadedBytes: ev.downloaded ?? s.totalBytes,
            totalBytes: ev.total ?? s.totalBytes,
            percent: 100,
            speed: 0,
            verified: Boolean(ev.verified),
            downloadedFilePath: ev.filePath ?? s.downloadedFilePath,
          }));
        }
      });

      const res = await invoke<{
        filePath?: string;
        assetName?: string;
        size?: number;
        verified?: boolean;
      }>("updater.downloadUpdate", {
        url: info.downloadUrl,
        assetName: info.assetName,
        assetSize: info.assetSize ?? 0,
        sha256Url: info.sha256Url ?? "",
      });

      clearProgressListener();
      const wasBackground = !get().modalOpen;
      set((s) => ({
        phase: "downloaded",
        downloadedBytes: res.size ?? s.totalBytes,
        totalBytes: res.size ?? s.totalBytes,
        percent: 100,
        speed: 0,
        verified: Boolean(res.verified),
        downloadedFilePath: res.filePath ?? s.downloadedFilePath,
        modalOpen: true,
      }));

      if (wasBackground) {
        ui.toast(
          t("更新包下载完成，点击立即安装 (v{v})", { v: info.latestVersion }),
          "success",
          {
            label: t("立即安装"),
            run: () => {
              useUpdater.getState().openModal();
            },
          },
        );
      }
    } catch (err) {
      clearProgressListener();
      if (get().phase !== "downloading" && get().phase !== "verifying") {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("已取消")) {
        set({
          phase: "available",
          downloadedBytes: 0,
          percent: 0,
          speed: 0,
          error: null,
        });
        return;
      }
      set({
        phase: "error",
        speed: 0,
        error: msg || t("下载更新失败"),
      });
    }
  },

  cancelDownload: async () => {
    clearProgressListener();
    set({
      phase: "available",
      downloadedBytes: 0,
      percent: 0,
      speed: 0,
      error: null,
    });
    if (isTauri()) {
      await invoke("updater.cancelDownload").catch(() => {});
    }
  },

  installUpdate: async () => {
    const state = get();
    const ui = useUi.getState();
    const filePath = state.downloadedFilePath;
    if (!filePath) return;

    set({ phase: "installing", error: null, installMessage: null });
    try {
      const res = await invoke<InstallResult>("updater.installUpdate", { filePath });
      if (res?.shouldExit) {
        set({
          phase: "installing",
          installMessage: res.message || t("正在启动安装程序并重启…"),
        });
      } else {
        set({
          phase: "downloaded",
          installMessage: res?.message || t("已打开安装程序，请按提示完成更新"),
        });
        ui.toast(res?.message || t("已打开安装程序，请按提示完成更新"), "success");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({
        phase: "downloaded",
        error: msg || t("启动安装程序失败"),
      });
      ui.toast(msg || t("启动安装程序失败"), "danger");
    }
  },
}));
