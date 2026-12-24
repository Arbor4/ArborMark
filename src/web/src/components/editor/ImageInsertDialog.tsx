import { useEffect, useRef, useState } from "react";
import { ImagePlus, Link2, Upload, X } from "lucide-react";
import { Modal } from "../common";
import {
  insertImagePaths,
  insertImagePathsAsDataUri,
  insertImageFilesDataUri,
  insertAtCursor,
  imageMarkdown,
  altFor,
  pickLocalImagePaths,
  preferredImageInsertMode,
  type ImageInsertFormat,
} from "./imageInsert";
import { resolveImageSrc, resolveImageSrcAsync } from "./imageSrc";
import { isTauri } from "@/bridge/ipc";
import { pathUtil } from "@/bridge/fs";
import { useUi } from "@/stores/ui";
import { useLang } from "@/bridge/i18n";

type Mode = "file" | "path";

/** 插入图片对话框：选择本地文件 或 粘贴路径/URL，预览后按路径或 Base64 插入。 */
export function ImageInsertDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLang();
  const [mode, setMode] = useState<Mode>("file");
  const [insertFormat, setInsertFormat] = useState<ImageInsertFormat>(() => preferredImageInsertMode());
  const [files, setFiles] = useState<File[]>([]);
  const [pickedPaths, setPickedPaths] = useState<string[]>([]);
  const [pathText, setPathText] = useState("");
  const [alt, setAlt] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setFiles([]);
      setPickedPaths([]);
      setPathText("");
      setAlt("");
      setPreview(null);
      setMode("file");
      setInsertFormat(preferredImageInsertMode());
    }
  }, [open]);

  useEffect(() => {
    if (mode === "file") {
      if (pickedPaths.length) {
        let canceled = false;
        void resolveImageSrcAsync(pickedPaths[0]).then((u) => {
          if (!canceled) setPreview(u);
        });
        return () => {
          canceled = true;
        };
      }
      if (files.length) {
        const url = URL.createObjectURL(files[0]);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
      }
      setPreview(null);
      return;
    }
    const first = pathText.split("\n").map((s) => s.trim()).filter(Boolean)[0];
    setPreview(first ? (/^(https?:|data:)/i.test(first) ? first : resolveImageSrc(first)) : null);
  }, [mode, files, pickedPaths, pathText]);

  const pickFiles = (list: FileList | null) => {
    const imgs = [...(list ?? [])].filter((f) => f.type.startsWith("image/"));
    if (imgs.length) {
      setPickedPaths([]);
      setFiles(imgs);
    }
  };

  const handleChooseLocal = async () => {
    if (isTauri()) {
      const paths = await pickLocalImagePaths(true);
      if (paths.length) {
        setFiles([]);
        setPickedPaths(paths);
      }
      return;
    }
    inputRef.current?.click();
  };

  const changeFormat = (fmt: ImageInsertFormat) => {
    setInsertFormat(fmt);
    useUi.getState().setPref("imgInsertMode", fmt);
  };

  const doInsert = async () => {
    let md = "";
    if (mode === "file") {
      if (pickedPaths.length) {
        md =
          insertFormat === "base64"
            ? await insertImagePathsAsDataUri(pickedPaths)
            : await insertImagePaths(pickedPaths);
      } else {
        if (!files.length) return;
        const paths = files.map((f) => (f as File & { path?: string }).path).filter((p): p is string => Boolean(p));
        if (insertFormat === "base64") {
          md = await insertImageFilesDataUri(files);
        } else {
          md = paths.length === files.length ? await insertImagePaths(paths) : await insertImageFilesDataUri(files);
        }
      }
    } else {
      const lines = pathText.split("\n").map((s) => s.trim()).filter(Boolean);
      if (!lines.length) return;
      const parts: string[] = [];
      const locals: string[] = [];
      for (const l of lines) {
        if (/^(https?:|data:)/i.test(l)) parts.push(imageMarkdown(l, alt || ""));
        else locals.push(l);
      }
      if (locals.length) {
        parts.unshift(
          insertFormat === "base64" && isTauri()
            ? await insertImagePathsAsDataUri(locals)
            : await insertImagePaths(locals),
        );
      }
      md = parts.join("\n");
    }
    if (alt && mode === "file") {
      md = md
        .split("\n")
        .map((line) => line.replace(/^!\[[^\]]*\]/, `![${alt}]`))
        .join("\n");
    }
    insertAtCursor(md);
    useUi.getState().toast("已插入图片", "success");
    onClose();
  };

  const tab = (m: Mode, label: string, icon: React.ReactNode) => (
    <button
      onClick={() => setMode(m)}
      aria-pressed={mode === m}
      className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] transition-colors ${mode === m ? "bg-accent-soft font-medium text-accent" : "text-ink-secondary hover:bg-hover hover:text-ink"}`}
    >
      {icon} {label}
    </button>
  );

  const selectedCount = pickedPaths.length || files.length;
  const firstSelectedName = pickedPaths.length
    ? pathUtil.name(pickedPaths[0])
    : files.length
      ? files[0].name
      : "";

  return (
    <Modal open={open} onClose={onClose} width={520} labelledBy="img-insert-title">
      <div className="flex max-h-[86vh] flex-col">
        <div className="flex shrink-0 items-center justify-between px-5 pt-5 pb-3">
          <h2 id="img-insert-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            <ImagePlus size={16} className="text-accent" /> {t("插入图片")}
          </h2>
          <button aria-label={t("关闭")} onClick={onClose} className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-hover hover:text-ink"><X size={15} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        <div className="mb-4 flex gap-1 rounded-lg bg-hover p-1">
          {tab("file", t("本地文件"), <Upload size={13} />)}
          {tab("path", t("路径 / URL"), <Link2 size={13} />)}
        </div>

        {mode === "file" ? (
          <button
            type="button"
            onClick={handleChooseLocal}
            className="flex h-[120px] w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line bg-field px-3 text-ink-secondary transition-colors hover:border-accent hover:text-ink"
          >
            <Upload size={20} />
            <span className="text-[12.5px]">{t("点击选择图片（可多选）")}</span>
            <span className="max-w-full truncate text-[11px] text-ink-muted">
              {selectedCount
                ? `${t("img.selected", { n: selectedCount })}${pickedPaths.length === 1 ? ` · ${pickedPaths[0]}` : firstSelectedName ? ` · ${firstSelectedName}` : ""}`
                : t("img.pickHint")}
            </span>
          </button>
        ) : (
          <textarea
            value={pathText}
            onChange={(e) => setPathText(e.target.value)}
            rows={4}
            placeholder={"每行一个图片路径或 URL，例如：\nassets/photo.png\nhttps://example.com/a.png"}
            className="w-full rounded-lg border border-line bg-field px-3 py-2 font-mono text-[12px] text-ink outline-none placeholder:text-ink-muted focus:border-accent"
          />
        )}
        <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => pickFiles(e.target.files)} />

        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="text-[12px] text-ink-secondary">{t("插入格式")}</span>
          <div className="flex gap-1 rounded-md bg-hover p-0.5" role="radiogroup" aria-label={t("插入格式")}>
            <button
              type="button"
              role="radio"
              aria-checked={insertFormat === "path"}
              onClick={() => changeFormat("path")}
              className={`rounded px-2.5 py-1 text-[11.5px] transition-colors ${insertFormat === "path" ? "bg-accent-soft font-medium text-accent" : "text-ink-secondary hover:text-ink"}`}
            >
              {t("图片路径（默认）")}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={insertFormat === "base64"}
              onClick={() => changeFormat("base64")}
              className={`rounded px-2.5 py-1 text-[11.5px] transition-colors ${insertFormat === "base64" ? "bg-accent-soft font-medium text-accent" : "text-ink-secondary hover:text-ink"}`}
            >
              {t("Base64 内嵌")}
            </button>
          </div>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <label className="text-[12px] text-ink-secondary" htmlFor="img-alt">{t("替代文本")}</label>
          <input
            id="img-alt"
            value={alt}
            onChange={(e) => setAlt(e.target.value)}
            placeholder={mode === "file" && firstSelectedName ? altFor(firstSelectedName) : "图片描述（可选）"}
            className="h-8 flex-1 rounded-md border border-line bg-field px-2 text-[12px] text-ink outline-none focus:border-accent"
          />
        </div>

        {preview && (
          <div className="mt-3 flex h-[140px] items-center justify-center overflow-hidden rounded-lg border border-line bg-hover">
            <img src={preview} alt="预览" className="max-h-full max-w-full object-contain" onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = "0.25"; }} />
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={() => { insertAtCursor("![]()"); useUi.getState().toast(t("img.insertBlank"), "success"); onClose(); }}
            className="mr-auto flex h-8 items-center gap-1.5 rounded-md border border-dashed border-line px-3 text-[12.5px] text-ink-secondary hover:border-accent hover:text-ink"
          >
            <ImagePlus size={13} /> {t("img.insertBlank")}
          </button>
          <button onClick={onClose} className="h-8 rounded-md border border-line px-3 text-[12.5px] text-ink-secondary hover:bg-hover hover:text-ink">{t("取消")}</button>
          <button
            onClick={doInsert}
            disabled={mode === "file" ? !selectedCount : !pathText.trim()}
            className="h-8 rounded-md bg-accent px-4 text-[12.5px] font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-40"
          >
            {t("插入")}
          </button>
        </div>
        </div>
      </div>
    </Modal>
  );
}