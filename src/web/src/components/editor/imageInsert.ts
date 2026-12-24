/**
 * 图片插入：统一读取「插入与路径」偏好（相对路径基准 / 附件目录 / 复制行为 /
 * 文件名模板 / 默认 alt / URL 转义），桌面端复制真实文件，浏览器粘贴回退 data URI。
 */
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { t } from "@/bridge/i18n";
import { fs, pathUtil } from "@/bridge/fs";
import { invoke, isTauri } from "@/bridge/ipc";
import { getMilkdown, getCm6 } from "./activeEditor";
import { editorViewCtx, parserCtx } from "@milkdown/core";

export interface ImagePrefs {
  relative: boolean;
  base: "doc" | "workspace";
  folder: string;
  copy: boolean;
  pattern: "original" | "timestamp" | "docseq";
  escape: boolean;
  altFromName: boolean;
  action: "none" | "current" | "assets" | "filename.assets" | "upload" | "custom";
  applyLocal: boolean;
  applyNetwork: boolean;
  yamlUpload: boolean;
  addDotSlash: boolean;
  customPath: string;
}

const ACTIONS = ["none", "current", "assets", "filename.assets", "upload", "custom"] as const;

export function imagePrefs(): ImagePrefs {
  const p = useUi.getState().prefs;
  const action = (ACTIONS as readonly string[]).includes(String(p.imgInsertAction)) ? (p.imgInsertAction as ImagePrefs["action"]) : "assets";
  return {
    relative: p.useRelativePathForImg !== false,
    base: p.imgBase === "workspace" ? "workspace" : "doc",
    folder: typeof p.imgFolder === "string" ? p.imgFolder : "assets",
    copy: action !== "none" && action !== "upload",
    pattern: p.imgNamePattern === "timestamp" || p.imgNamePattern === "docseq" ? p.imgNamePattern : "original",
    escape: p.autoEscapeImageURL !== false,
    altFromName: p.imgAltFromName !== false,
    action,
    applyLocal: p.imgApplyLocal !== false,
    applyNetwork: p.imgApplyNetwork === true,
    yamlUpload: p.imgYamlUpload === true,
    addDotSlash: p.imgAddDotSlash === true,
    customPath: typeof p.imgCustomPath === "string" ? p.imgCustomPath : "",
  };
}

/** 动作 → 目标子目录（相对基准目录），custom 可为绝对路径。 */
function actionFolder(pref: ImagePrefs): string {
  const ws = useWorkspace.getState();
  const docStem = ws.activePath ? pathUtil.stem(pathUtil.name(ws.activePath)) : "img";
  switch (pref.action) {
    case "current": return "";
    case "assets": return "assets";
    case "filename.assets": return `${docStem}.assets`;
    case "custom": return pref.customPath.trim();
    default: return pref.folder.trim();
  }
}

export function imageTargetDir(): string {
  const ws = useWorkspace.getState();
  const pref = imagePrefs();
  if (pref.action === "custom" && pref.customPath.trim().startsWith("/")) return pref.customPath.trim();
  const hasRealActive = Boolean(
    ws.activePath && !ws.activePath.startsWith("untitled://") && !ws.activePath.startsWith("help://"),
  );
  const root =
    pref.base === "workspace"
      ? (ws.rootPath ?? "")
      : hasRealActive
        ? pathUtil.parent(ws.activePath!)
        : (ws.rootPath ?? "");
  if (!root) return "";
  const folder = actionFolder(pref).replace(/^\/+|\/+$/g, "");
  return folder ? pathUtil.join(root, folder) : root;
}

function escapeUrl(u: string): string {
  return u.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

function patternName(original: string, index: number): string {
  const pref = imagePrefs();
  const ext = pathUtil.ext(original) || "png";
  const stem = pathUtil.stem(original);
  if (pref.pattern === "timestamp") return `${Date.now()}-${index}.${ext}`;
  if (pref.pattern === "docseq") {
    const doc = useWorkspace.getState().activePath ? pathUtil.stem(pathUtil.name(useWorkspace.getState().activePath!)) : "img";
    return `${doc}-${index + 1}.${ext}`;
  }
  return `${stem}.${ext}`;
}

/** 由目标绝对路径生成插入用 dest（相对当前文档或绝对），并按偏好转义/加 ./。 */
export function destFor(absPath: string): string {
  const pref = imagePrefs();
  const ws = useWorkspace.getState();
  let dest = absPath;
  let isRelative = false;
  if (
    pref.relative &&
    ws.activePath &&
    !ws.activePath.startsWith("untitled://") &&
    !ws.activePath.startsWith("help://")
  ) {
    const docDir = pathUtil.parent(ws.activePath);
    if (docDir && pathUtil.isUnder(absPath, docDir)) {
      dest = absPath.slice(docDir.length + 1);
      isRelative = true;
    }
  }
  if (pref.addDotSlash && isRelative && !dest.startsWith("./") && !dest.startsWith("../")) dest = `./${dest}`;
  return pref.escape ? escapeUrl(dest) : dest;
}

export function altFor(name: string): string {
  return imagePrefs().altFromName ? pathUtil.stem(name) : "";
}

export function imageMarkdown(dest: string, alt: string): string {
  return `![${alt}](${dest})`;
}

/** 网络图片按「对网络位置应用规则」尝试下载落盘；失败回退原 URL。 */
async function localizeNetwork(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
    if (!isTauri()) return data;
    // savePNG 的 payload 为裸 data URI 字符串（后端 payload.as_str()）
    const temp = await invoke<string>("images.savePNG", data as unknown as Record<string, unknown>);
    if (!temp) return null;
    const target = imageTargetDir();
    await fs.createDir(target).catch(() => false);
    await invoke("fs.importFiles", { paths: [temp], targetDir: target }).catch(() => null);
    return pathUtil.join(target, pathUtil.name(temp));
  } catch {
    return null;
  }
}

/** 读取文档开头 YAML Front Matter 中的图床上传提示（typora-copy-images-to: upload / upload-images: true）。 */
function yamlRequestsUpload(): boolean {
  const content = useWorkspace.getState().content ?? "";
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!m) return false;
  const yaml = m[1];
  return /^\s*typora-copy-images-to\s*:\s*upload\b/im.test(yaml) || /^\s*upload-images\s*:\s*true\b/im.test(yaml);
}

/** 调用配置的图床 CLI（PicGo / 自定义命令）上传本地图片，返回成功 URL 映射。 */
async function uploadLocalImages(paths: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!isTauri() || paths.length === 0) return result;
  const prefs = useUi.getState().prefs;
  const uploader = String(prefs.imgUploader ?? "none");
  const command = String(prefs.imgUploadCommand ?? "");
  if (uploader === "none") {
    useUi.getState().toast(t("img.uploadUnavailable"), "info");
    return result;
  }
  try {
    const resp = await invoke<{ ok: boolean; urls?: string[]; error?: string }>("images.uploadCustom", {
      paths,
      uploader,
      command,
    });
    if (resp?.ok && Array.isArray(resp.urls) && resp.urls.length > 0) {
      paths.forEach((p, idx) => {
        const url = resp.urls![idx] ?? resp.urls![0];
        if (url) result.set(p, url);
      });
    } else if (resp?.error) {
      useUi.getState().toast(`图床上传失败：${resp.error}`, "warning");
    }
  } catch (err) {
    useUi.getState().toast(`图床上传异常：${String(err)}`, "warning");
  }
  return result;
}

export type ImageInsertFormat = "path" | "base64";

/** 本地图片插入格式偏好：默认插入图片路径（"path"），也可设为 Base64 内嵌（"base64"）。 */
export function preferredImageInsertMode(): ImageInsertFormat {
  return useUi.getState().prefs.imgInsertMode === "base64" ? "base64" : "path";
}

/** 桌面端唤起原生多/单图选择器，返回本机文件系统路径数组。 */
export async function pickLocalImagePaths(multiple = true): Promise<string[]> {
  if (!isTauri()) return [];
  const res = await invoke<unknown>("images.insertLocalImage", { multiple }).catch(() => []);
  return Array.isArray(res) ? res.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
}

/** 按路径解析图片插入目标（应用复制到附件目录/改名/上传/相对路径规则），返回逐项 { dest, alt }。 */
export async function resolveImagePathEntries(paths: string[]): Promise<{ dest: string; alt: string }[]> {
  const pref = imagePrefs();
  const target = imageTargetDir();
  const entries: { dest: string; alt: string }[] = [];
  const wantUpload = pref.action === "upload" || (pref.yamlUpload && yamlRequestsUpload());
  const localPaths = paths.filter((p) => !/^https?:/i.test(p));
  const uploadedMap = wantUpload && isTauri() ? await uploadLocalImages(localPaths) : new Map<string, string>();

  const shouldCopy = pref.copy && pref.applyLocal && isTauri() && !wantUpload && Boolean(target);
  if (shouldCopy) await fs.createDir(target).catch(() => false);
  for (let i = 0; i < paths.length; i++) {
    const src = paths[i];
    const isNet = /^https?:/i.test(src);
    if (isNet) {
      const local = pref.applyNetwork ? await localizeNetwork(src) : null;
      entries.push({ dest: local ? destFor(local) : src, alt: altFor(pathUtil.name(src)) });
      continue;
    }
    const remoteUrl = uploadedMap.get(src);
    if (remoteUrl) {
      entries.push({ dest: pref.escape ? escapeUrl(remoteUrl) : remoteUrl, alt: altFor(pathUtil.name(src)) });
      continue;
    }
    if (shouldCopy) {
      await invoke("fs.importFiles", { paths: [src], targetDir: target }).catch(() => null);
      const orig = pathUtil.name(src);
      const want = patternName(orig, i);
      let finalName = orig;
      if (want !== orig) {
        const ok = await fs.rename(pathUtil.join(target, orig), want).catch(() => false);
        if (ok) finalName = want;
      }
      entries.push({ dest: destFor(pathUtil.join(target, finalName)), alt: altFor(orig) });
    } else {
      entries.push({ dest: destFor(src), alt: altFor(pathUtil.name(src)) });
    }
  }
  return entries;
}

/** 桌面端：把真实图片路径复制进目标目录（含模板改名）或上传图床，返回插入 Markdown。 */
export async function insertImagePaths(paths: string[]): Promise<string> {
  const entries = await resolveImagePathEntries(paths);
  return entries.map((e) => imageMarkdown(e.dest, e.alt)).join("\n");
}

/** 桌面端：按本机路径读取图片并编码为 Base64 data URL，返回插入 Markdown。 */
export async function insertImagePathsAsDataUri(paths: string[]): Promise<string> {
  const lines: string[] = [];
  for (const src of paths) {
    const alt = altFor(pathUtil.name(src));
    if (/^(https?:|data:)/i.test(src)) {
      lines.push(imageMarkdown(src, alt));
      continue;
    }
    const dataUrl = await invoke<string | null>("images.readDataUrl", { path: src }).catch(() => null);
    lines.push(imageMarkdown(dataUrl || destFor(src), alt));
  }
  return lines.join("\n");
}

/** 浏览器粘贴/拖拽 File：读为 data URI 自包含插入。 */
export async function insertImageFilesDataUri(files: File[]): Promise<string> {
  const lines: string[] = [];
  for (const f of files) {
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(f);
    });
    lines.push(imageMarkdown(data, altFor(f.name)));
  }
  return lines.join("\n");
}

/** 给编辑器宿主挂粘贴/拖拽图片处理（capture，优先于默认粘贴）。返回卸载函数。 */
export function attachImageHandlers(el: HTMLElement): () => void {
  const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i;
  const imageFiles = (list: FileList | null | undefined) => [...(list ?? [])].filter((f) => f.type.startsWith("image/"));

  const fileToDataUri = (f: File) =>
    new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(f);
    });

  /** 纯位图粘贴（截图 / 网页复制的图）：先写成临时 PNG，再走偏好规则（复制到附件目录 + 改名）。 */
  async function insertBitmapFiles(files: File[]): Promise<string> {
    const paths: string[] = [];
    for (const f of files) {
      try {
        const data = await fileToDataUri(f);
        const temp = await invoke<string>("images.savePNG", { data, name: f.name } as unknown as Record<string, unknown>);
        if (temp) paths.push(temp);
      } catch {
        /* 单项失败跳过 */
      }
    }
    if (!paths.length) return insertImageFilesDataUri(files);
    return insertImagePaths(paths);
  }

  const handle = (files: File[]) => {
    if (!files.length) return;
    const asBase64 = preferredImageInsertMode() === "base64";
    if (isTauri()) {
      // Tauri 的 File 没有 .path：先问剪贴板要真实路径（资源管理器「复制」的文件），
      // 路径模式下复制到 ./assets 或引用路径；Base64 模式下直接内嵌 data URI。
      invoke<string[]>("clipboard.readFilePaths", {})
        .then((paths) => {
          const imgs = (Array.isArray(paths) ? paths : []).filter((p) => IMAGE_EXT_RE.test(p));
          if (asBase64) {
            return imgs.length && imgs.length === files.length
              ? insertImagePathsAsDataUri(imgs)
              : insertImageFilesDataUri(files);
          }
          if (imgs.length && imgs.length === files.length) return insertImagePaths(imgs);
          return insertBitmapFiles(files);
        })
        .catch(() => (asBase64 ? insertImageFilesDataUri(files) : insertBitmapFiles(files)))
        .then((md) => md && insertAtCursor(md));
      return;
    }
    void insertImageFilesDataUri(files).then(insertAtCursor);
  };

  const onPaste = (e: ClipboardEvent) => {
    const imgs = imageFiles(e.clipboardData?.files);
    if (!imgs.length) return;
    e.preventDefault();
    e.stopPropagation();
    handle(imgs);
  };
  const onDrop = (e: DragEvent) => {
    const imgs = imageFiles(e.dataTransfer?.files);
    if (!imgs.length) return;
    e.preventDefault();
    e.stopPropagation();
    handle(imgs);
  };
  el.addEventListener("paste", onPaste, true);
  el.addEventListener("drop", onDrop, true);
  return () => {
    el.removeEventListener("paste", onPaste, true);
    el.removeEventListener("drop", onDrop, true);
  };
}

/** 把 Markdown 插入当前活跃编辑器光标处。 */
export function insertAtCursor(md: string) {
  const milkdown = getMilkdown();
  if (milkdown) {
    milkdown.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      // 解析为节点再插入：insertText 会把 ![]() 等转义成纯文本
      const parsed = ctx.get(parserCtx)(md);
      const { from, to } = view.state.selection;
      const $from = view.state.doc.resolve(from);
      const first = parsed.firstChild;
      const tr = view.state.tr;
      if (parsed.childCount === 1 && first?.type.name === "paragraph" && $from.parent.isTextblock) {
        tr.replaceWith(from, to, first.content);
      } else {
        tr.replaceWith(from, to, parsed.content);
      }
      view.dispatch(tr);
      view.focus();
    });
    return;
  }
  const cm = getCm6();
  if (cm) {
    const r = cm.state.selection.main;
    cm.dispatch({ changes: { from: r.from, to: r.to, insert: md }, selection: { anchor: r.from + md.length } });
    cm.focus();
  }
}