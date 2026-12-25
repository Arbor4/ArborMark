/**
 * 图片资产管理工具：
 * - 本地/网络图片路径 ↔ Base64 data URI 互转；
 * - 扫描工作区 `assets` / `*.assets` 目录中的未引用本地图片以便安全移入废纸篓。
 */
import { fs, pathUtil } from "@/bridge/fs";
import { invoke, isTauri } from "@/bridge/ipc";
import { useWorkspace } from "@/stores/workspace";
import { resolveImageSrcAsync } from "./imageSrc";
import { destFor, imageTargetDir } from "./imageInsert";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"]);
const MD_EXTS = new Set(["md", "markdown", "mdx"]);
const SKIP_DIRS = new Set(["node_modules", "dist", "target", "build", "out", "release", ".git", ".toolchain", ".next"]);

function normPath(p: string): string {
  const win = /^[A-Za-z]:[\\/]/.test(p);
  const head = win ? p.slice(0, 2) : "";
  const out: string[] = [];
  for (const seg of (win ? p.slice(2) : p).split(/[\\/]/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return win ? `${head}/${out.join("/")}` : "/" + out.join("/");
}

function isAssetsDirName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "assets" || lower.endsWith(".assets");
}

function isImageFile(name: string): boolean {
  const ext = pathUtil.ext(name).replace(/^\./, "").toLowerCase();
  return IMAGE_EXTS.has(ext);
}

/** 将本地或网络图片地址转换为 Base64 data URI。 */
export async function convertImageSrcToBase64(src: string): Promise<string | null> {
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^data:image\//i.test(trimmed)) return trimmed;

  const resolved = await resolveImageSrcAsync(trimmed);
  if (resolved && /^data:image\//i.test(resolved)) return resolved;

  try {
    const resp = await fetch(resolved || trimmed);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** 将 Base64 data URI 落盘到本地图片目录并返回 Markdown 引用路径（桌面端）。 */
export async function convertDataUrlToLocalPath(
  dataUrl: string,
  suggestedName = "image",
): Promise<string | null> {
  const trimmed = dataUrl.trim();
  if (!/^data:image\//i.test(trimmed) || !isTauri()) return null;

  const ws = useWorkspace.getState();
  const activeDir =
    ws.activePath && !ws.activePath.startsWith("help://") && !ws.activePath.startsWith("untitled://")
      ? pathUtil.parent(ws.activePath)
      : "";
  const targetDir = imageTargetDir() || (activeDir ? pathUtil.join(activeDir, "assets") : "");
  if (!targetDir) return null;

  const safeStem = suggestedName.replace(/\.[^.]+$/, "").trim() || "image";
  const tempPath = await invoke<string>("images.savePNG", { data: trimmed, name: safeStem }).catch(() => null);
  if (!tempPath) return null;

  await fs.createDir(targetDir).catch(() => false);
  await invoke("fs.importFiles", { paths: [tempPath], targetDir }).catch(() => null);
  const destAbs = pathUtil.join(targetDir, pathUtil.name(tempPath));
  const st = await fs.stat(destAbs).catch(() => null);
  if (!st?.exists) return null;
  return destFor(destAbs);
}

/** 提取 Markdown 正文中引用的所有本地图片路径（兼容 `![]()` 与 `<img src="">`）。 */
function extractImageRefs(markdown: string): string[] {
  const refs: string[] = [];
  const mdRe = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdRe.exec(markdown))) {
    const raw = (m[1] ?? m[2] ?? "").trim();
    if (raw) refs.push(raw);
  }
  const htmlRe = /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  while ((m = htmlRe.exec(markdown))) {
    const raw = (m[1] ?? "").trim();
    if (raw) refs.push(raw);
  }
  return refs;
}

/** 扫描工作区内 assets / *.assets 目录，找出未被任何 Markdown 文件引用的图片。 */
export async function findUnusedWorkspaceImages(
  rootPath: string,
): Promise<{ unused: { path: string; size: number }[]; totalBytes: number }> {
  if (!rootPath) return { unused: [], totalBytes: 0 };

  const mdFiles: string[] = [];
  const assetImages: { path: string; size: number }[] = [];

  const walk = async (dir: string, inAssets: boolean) => {
    const entries = await fs.readDir(dir).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDir) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(entry.path, inAssets || isAssetsDirName(entry.name));
      } else {
        const ext = pathUtil.ext(entry.name).replace(/^\./, "").toLowerCase();
        if (MD_EXTS.has(ext)) {
          mdFiles.push(entry.path);
        } else if (inAssets && isImageFile(entry.name)) {
          assetImages.push({ path: entry.path, size: entry.size ?? 0 });
        }
      }
    }
  };

  await walk(rootPath, false);
  if (assetImages.length === 0) return { unused: [], totalBytes: 0 };

  const referenced = new Set<string>();
  const referencedNames = new Set<string>();

  for (const mdPath of mdFiles) {
    const text = await fs.readFile(mdPath).catch(() => "");
    if (!text) continue;
    const docDir = pathUtil.parent(mdPath);
    for (const rawRef of extractImageRefs(text)) {
      if (/^(https?:|data:|blob:)/i.test(rawRef)) continue;
      let decoded = rawRef;
      try {
        decoded = decodeURIComponent(rawRef);
      } catch {
        /* 保留原样 */
      }
      const clean = decoded.split(/[?#]/)[0];
      if (!clean) continue;
      const isAbs = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(clean);
      const absDoc = normPath(isAbs ? clean : pathUtil.join(docDir, clean));
      const absRoot = normPath(isAbs ? clean : pathUtil.join(rootPath, clean));
      referenced.add(absDoc);
      referenced.add(absRoot);
      referencedNames.add(pathUtil.name(clean));
    }
  }

  const unused = assetImages.filter((img) => {
    const normalized = normPath(img.path);
    return !referenced.has(normalized) && !referencedNames.has(pathUtil.name(img.path));
  });
  const totalBytes = unused.reduce((sum, item) => sum + item.size, 0);
  return { unused, totalBytes };
}
