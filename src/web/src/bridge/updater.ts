import { invoke, isTauri } from "@/bridge/ipc";
import { useUi } from "@/stores/ui";

export const CURRENT_VERSION = "4.0.6";
export const GITHUB_REPO = "Arbor4/ArborMark";

export interface UpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt?: string;
  downloadUrl?: string;
  assetName?: string;
  assetSize?: number;
  sha256Url?: string;
  platform?: string;
  arch?: string;
}

export interface DownloadProgressEvent {
  status: "downloading" | "verifying" | "downloaded" | "cancelled" | "error";
  downloaded?: number;
  total?: number;
  percent?: number;
  speed?: number;
  filePath?: string;
  assetName?: string;
  verified?: boolean;
  error?: string;
}

export interface InstallResult {
  mode: "restarting" | "launched_installer" | "opened_installer";
  shouldExit: boolean;
  message?: string;
}

export function compareVersions(v1: string, v2: string): number {
  const parse = (v: string) => v.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const p1 = parse(v1);
  const p2 = parse(v2);
  const len = Math.max(p1.length, p2.length);
  for (let i = 0; i < len; i++) {
    const n1 = p1[i] ?? 0;
    const n2 = p2[i] ?? 0;
    if (n1 > n2) return 1;
    if (n1 < n2) return -1;
  }
  return 0;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const fixed = idx >= 2 ? val.toFixed(1) : idx === 1 ? val.toFixed(0) : Math.round(val).toString();
  return `${fixed} ${units[idx]}`;
}

export function formatEta(remainingBytes: number, speedBytesPerSec: number): string {
  if (remainingBytes <= 0 || speedBytesPerSec <= 0) return "";
  const secs = Math.max(1, Math.ceil(remainingBytes / speedBytesPerSec));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

function detectBrowserAsset(assets: Array<{ name?: string; browser_download_url?: string; size?: number }>) {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent.toLowerCase() : "";
  const sha = assets.find((a) => a.name === "SHA256SUMS.txt")?.browser_download_url;
  let picked: { name?: string; browser_download_url?: string; size?: number } | undefined;
  if (ua.includes("mac")) {
    picked = assets.find((a) => a.name?.endsWith(".dmg"));
  } else if (ua.includes("win")) {
    picked = assets.find((a) => a.name?.endsWith("x64-setup.exe")) ?? assets.find((a) => a.name?.endsWith(".exe"));
  } else if (ua.includes("linux")) {
    picked = assets.find((a) => a.name?.endsWith(".AppImage")) ?? assets.find((a) => a.name?.endsWith(".deb"));
  }
  return {
    downloadUrl: picked?.browser_download_url,
    assetName: picked?.name,
    assetSize: picked?.size ?? 0,
    sha256Url: sha,
  };
}

async function fetchFromBrowserApi(includeBeta: boolean): Promise<UpdateInfo> {
  const url = includeBeta
    ? `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=10`
    : `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/vnd.github.v3+json",
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}`);
  }
  const raw = await res.json();
  const data = Array.isArray(raw) ? raw[0] ?? {} : raw;
  const latestTag = String(data.tag_name || "").replace(/^v/i, "");
  const hasUpdate = compareVersions(latestTag, CURRENT_VERSION) > 0;
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const asset = detectBrowserAsset(assets);
  return {
    hasUpdate,
    currentVersion: CURRENT_VERSION,
    latestVersion: latestTag,
    releaseUrl: data.html_url || `https://github.com/${GITHUB_REPO}/releases`,
    releaseNotes: data.body || "",
    publishedAt: data.published_at,
    ...asset,
  };
}

export async function checkUpdateFromGitHub(): Promise<UpdateInfo> {
  const channel = String(useUi.getState().prefs.updateChannel ?? "stable");
  const includeBeta = channel === "beta";
  if (isTauri()) {
    try {
      const res = await invoke<{
        currentVersion?: string;
        latestVersion?: string;
        releaseUrl?: string;
        releaseNotes?: string;
        publishedAt?: string;
        downloadUrl?: string | null;
        assetName?: string | null;
        assetSize?: number;
        sha256Url?: string | null;
        platform?: string;
        arch?: string;
      }>("updater.checkForUpdates", { channel });
      const current = res?.currentVersion || CURRENT_VERSION;
      const latest = String(res?.latestVersion || "").replace(/^v/i, "");
      if (latest) {
        return {
          hasUpdate: compareVersions(latest, current) > 0,
          currentVersion: current,
          latestVersion: latest,
          releaseUrl: res.releaseUrl || `https://github.com/${GITHUB_REPO}/releases`,
          releaseNotes: res.releaseNotes || "",
          publishedAt: res.publishedAt || undefined,
          downloadUrl: res.downloadUrl || undefined,
          assetName: res.assetName || undefined,
          assetSize: res.assetSize ?? 0,
          sha256Url: res.sha256Url || undefined,
          platform: res.platform,
          arch: res.arch,
        };
      }
    } catch {
      /* 桌面端原生 curl 失败（例如系统 PAC 代理仅浏览器可见）时，回退到浏览器 fetch */
    }
  }
  return fetchFromBrowserApi(includeBeta);
}

export async function runCheckForUpdates(interactive = true) {
  const { useUpdater } = await import("@/stores/updater");
  return useUpdater.getState().checkForUpdates(interactive);
}
