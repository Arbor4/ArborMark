/**
 * 渲染层诊断日志桥接：通过 Rust `logger.*` 通道把未捕获异常与关键状态流转同步写入
 * `startup.log`，便于在脱离 DevTools 的打包环境中排查卡死或白屏问题。
 */
import { invoke, isTauri } from "./ipc";

export type LogLevel = "debug" | "info" | "warn" | "error";

let installed = false;

export function diagLog(level: LogLevel, tag: string, detail?: string): void {
  if (!isTauri()) return;
  const line = detail ? `[${tag}] ${detail}` : `[${tag}]`;
  void invoke(`logger.${level}`, { message: line }).catch(() => {});
}

export function installGlobalErrorLogging(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (ev) => {
    const msg = ev.error?.stack || ev.message || "unknown window error";
    diagLog("error", "window.error", String(msg));
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev.reason as { stack?: string; message?: string } | undefined;
    const msg = r?.stack || r?.message || String(ev.reason);
    diagLog("error", "unhandledrejection", msg);
  });
}
