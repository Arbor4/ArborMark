import { useState, useRef } from "react";
import {
  PenLine,
  TreePine,
  Download,
  Upload,
  Sparkles,
  Trash2,
  Compass,
  RotateCcw,
  RefreshCw,
  Plus,
  FolderOpen,
  ArrowUpCircle,
  Loader2,
  CheckCircle2,
} from "lucide-react";
import { useUi } from "@/stores/ui";
import { useUpdater } from "@/stores/updater";
import { exportSettings, pickAndImportSettings } from "@/bridge/settingsTransfer";
import { CURRENT_VERSION, formatBytes } from "@/bridge/updater";
import { readConfig, writeConfig, defaultConfig, type WebSearchConfig } from "@/bridge/webSearch";
import {
  SHORTCUT_DEFS,
  getShortcutCombo,
  setShortcutCombo,
  resetAllShortcuts,
  eventToCombo,
  formatCombo,
} from "@/bridge/shortcuts";
import { CelebrationLayer, type CelebrationHandle } from "./Celebration";
import { useLang } from "@/bridge/i18n";
import { invoke, isTauri } from "@/bridge/ipc";
import { Switch } from "../common";
import { Section, Row, PrefSwitch, Select } from "./SettingsPrimitives";

export function WebSearchSettings() {
  const { t } = useLang();
  const [cfg, setCfg] = useState<WebSearchConfig>(() => readConfig());
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const update = (fn: (c: WebSearchConfig) => WebSearchConfig) => {
    setCfg((prev) => {
      const next = fn(prev);
      writeConfig(next);
      return next;
    });
  };
  const addCustom = () => {
    const name = newName.trim();
    const url = newUrl.trim();
    if (!name || !url || !/%s|\{关键词\}|\{query\}|\{keyword\}/.test(url)) {
      useUi.getState().toast("自定义引擎需含名称与带 %s 或 {关键词} 的 URL", "warning");
      return;
    }
    update((c) => ({ ...c, engines: [...c.engines, { id: `custom-${Date.now()}`, name, url, enabled: true }] }));
    setNewName("");
    setNewUrl("");
  };
  return (
    <div>
      <Section title={t("选中文本搜索")}>
        <Row label={t("启用网络搜索")} hint={t("选中文本后可一键跳转到搜索引擎 / AI 问答")} control={<Switch checked={cfg.enabled} label={t("启用网络搜索")} onChange={(v) => update((c) => ({ ...c, enabled: v }))} />} />
        <Row label={t("选中气泡")} hint={t("选中文本后浮现搜索气泡")} control={<Switch checked={cfg.bubble} label={t("选中气泡")} onChange={(v) => update((c) => ({ ...c, bubble: v }))} />} />
        <Row label={t("右键菜单入口")} hint={t("在右键菜单显示「网络搜索」分组")} control={<Switch checked={cfg.contextMenu} label={t("右键菜单入口")} onChange={(v) => update((c) => ({ ...c, contextMenu: v }))} />} />
        <Row
          label={t("默认引擎")}
          hint={t("气泡主按钮与首选搜索目标")}
          control={
            <Select
              value={cfg.defaultId}
              onChange={(v) => update((c) => ({ ...c, defaultId: v }))}
              ariaLabel="默认搜索引擎"
              options={cfg.engines.filter((e) => e.enabled).map((e) => [e.id, e.name] as [string, string])}
            />
          }
        />
      </Section>
      <Section title={t("搜索引擎")}>
        {cfg.engines.map((e) => (
          <div key={e.id}>
            <Row
              label={e.name}
              hint={e.url}
              control={
                <span className="flex items-center gap-1.5">
                  <Switch checked={e.enabled} label={`启用 ${e.name}`} onChange={(v) => update((c) => ({ ...c, engines: c.engines.map((x) => (x.id === e.id ? { ...x, enabled: v } : x)) }))} />
                  <button
                    aria-label={`编辑 ${e.name}`}
                    onClick={() => { setEditId(editId === e.id ? null : e.id); setEditName(e.name); setEditUrl(e.url); }}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-hover hover:text-ink"
                  >
                    <PenLine size={12} />
                  </button>
                  <button aria-label={`删除 ${e.name}`} onClick={() => update((c) => ({ ...c, engines: c.engines.filter((x) => x.id !== e.id), defaultId: c.defaultId === e.id ? (c.engines.find((x) => x.id !== e.id && x.enabled)?.id ?? c.defaultId) : c.defaultId }))} className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-danger/10 hover:text-danger">
                    <Trash2 size={13} />
                  </button>
                </span>
              }
            />
            {editId === e.id && (
              <div className="mb-2 ml-4 flex items-center gap-2 rounded-md border border-line bg-hover p-2">
                <input value={editName} onChange={(ev) => setEditName(ev.target.value)} aria-label={t("引擎名称")} className="h-7 w-[90px] rounded-md border border-line bg-field px-2 text-[12px] text-ink outline-none focus:border-accent" />
                <input value={editUrl} onChange={(ev) => setEditUrl(ev.target.value)} aria-label={t("引擎 URL")} className="h-7 flex-1 rounded-md border border-line bg-field px-2 font-mono text-[11px] text-ink outline-none focus:border-accent" />
                <button
                  onClick={() => {
                    if (!editName.trim() || !/%s|\{关键词\}|\{query\}|\{keyword\}/.test(editUrl)) { useUi.getState().toast("URL 需含 %s 或 {关键词} 占位符", "warning"); return; }
                    update((c) => ({ ...c, engines: c.engines.map((x) => (x.id === e.id ? { ...x, name: editName.trim(), url: editUrl.trim() } : x)) }));
                    setEditId(null);
                  }}
                  className="h-7 rounded-md bg-accent px-2.5 text-[11.5px] text-on-accent hover:bg-accent-hover"
                >{t("保存")}</button>
              </div>
            )}
          </div>
        ))}
        <div className="mt-2 flex items-center gap-2">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t("名称")} aria-label={t("自定义引擎名称")} className="h-8 w-[100px] rounded-md border border-line bg-field px-2 text-[12px] text-ink outline-none focus:border-accent" />
          <input value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="https://…?q=%s 或 {关键词}" aria-label={t("自定义引擎 URL")} className="h-8 flex-1 rounded-md border border-line bg-field px-2 font-mono text-[12px] text-ink outline-none focus:border-accent" />
          <button onClick={addCustom} className="flex h-8 items-center gap-1 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary hover:bg-hover hover:text-ink"><Plus size={13} /> {t("添加")}</button>
          <button onClick={() => update((c) => ({ ...c, engines: defaultConfig().engines, defaultId: "baidu" }))} className="flex h-8 items-center gap-1 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary hover:bg-hover hover:text-ink">{t("恢复默认")}</button>
        </div>
        <p className="mt-2 text-[11px] text-ink-muted">{"%s 或 {关键词} 为选中文本占位符；DeepSeek 默认携带 autosend/search/thinking 参数。"}</p>
      </Section>
    </div>
  );
}

export function GeneralSettings() {
  const { t } = useLang();
  const prefs = useUi((s) => s.prefs);
  const setPref = useUi((s) => s.setPref);
  const resetPrefs = useUi((s) => s.resetPrefs);
  const bool = (k: string) => prefs[k] !== false;
  return (
    <div>
      <Section title={t("语言与更新")}>
        <Row
          label={t("界面语言")}
          control={
            <Select
              value={String(prefs.language ?? "zh-Hans")}
              onChange={(v) => {
                setPref("language", v);
                invoke("setting.set", { userLanguage: v === "system" ? "" : v }).catch(() => {});
              }}
              ariaLabel={t("界面语言")}
              options={[
                ["system", t("跟随系统")],
                ["zh-Hans", "简体中文"],
                ["zh-Hant", "繁體中文"],
                ["en", "English"],
                ["ja-JP", "日本語"],
                ["ko-KR", "한국어"],
                ["de-DE", "Deutsch"],
                ["fr-FR", "Français"],
                ["es-ES", "Español"],
                ["ru-RU", "Русский"],
                ["it-IT", "Italiano"],
                ["pt-BR", "Português (Brasil)"],
                ["nl-NL", "Nederlands"],
                ["pl-PL", "Polski"],
                ["tr-TR", "Türkçe"],
                ["ar-SA", "العربية"],
              ]}
            />
          }
        />
        <Row label={t("自动检查更新")} control={<Switch checked={bool("autoCheckUpdate")} label={t("自动检查更新")} onChange={(v) => setPref("autoCheckUpdate", v)} />} />
        <Row
          label={t("接收开发版 / 预览版更新")}
          hint={t("包含 GitHub Pre-release 测试版本")}
          control={
            <Switch
              checked={prefs.updateChannel === "beta"}
              label={t("接收开发版更新")}
              onChange={(v) => setPref("updateChannel", v ? "beta" : "stable")}
            />
          }
        />
        <UpdateSettingsRow />
      </Section>
      <Section title={t("设置备份与迁移")}>
        <Row
          label={t("导出设置")}
          hint={t("将当前偏好保存为 JSON 文件，便于备份或迁移")}
          control={
            <button
              onClick={async () => {
                const r = await exportSettings();
                const ui = useUi.getState();
                if (r.status === "saved") ui.toast(t("设置已导出"), "success");
                else if (r.status === "error") ui.toast(`${t("导出失败")}：${r.error ?? "未知错误"}`, "danger");
              }}
              className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
            >
              <Download size={13} /> {t("导出…")}
            </button>
          }
        />
        <Row
          label={t("导入设置")}
          hint={t("从 JSON 文件恢复偏好（覆盖当前设置）")}
          control={
            <button
              onClick={async () => {
                const r = await pickAndImportSettings();
                const ui = useUi.getState();
                if (r.status === "imported") ui.toast(t("设置已导入并应用"), "success");
                else if (r.status === "error") ui.toast(`${t("导入失败")}：${r.error ?? "文件格式无效"}`, "danger");
              }}
              className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
            >
              <Upload size={13} /> {t("导入…")}
            </button>
          }
        />
        {isTauri() && (
          <Row
            label={t("打开用户配置目录")}
            hint={t("查看底层的设置文件、草稿备份与自定义主题文件夹")}
            control={
              <button
                onClick={() => {
                  invoke("setting.openConfigFolder", {}).catch(() => {});
                }}
                className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
              >
                <FolderOpen size={13} /> {t("打开目录")}
              </button>
            }
          />
        )}
      </Section>
      <Section title={t("重置选项")}>
        <Row
          label={t("恢复默认偏好设置")}
          hint={t("将所有偏好设置重置为初始默认值")}
          control={
            <button
              onClick={async () => {
                const ui = useUi.getState();
                const ok = await ui.confirm({
                  title: t("恢复默认偏好设置"),
                  message: t("确定要恢复默认偏好设置吗？"),
                  confirmText: t("恢复默认"),
                  danger: true,
                });
                if (ok) {
                  resetPrefs();
                  ui.toast(t("已恢复默认偏好设置"), "success");
                }
              }}
              className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
            >
              <RotateCcw size={13} /> {t("恢复默认")}
            </button>
          }
        />
        <Row
          label={t("重置全部警告提示对话框")}
          hint={t("恢复所有被勾选「不再提示」的确认弹窗")}
          control={
            <button
              onClick={() => {
                try {
                  localStorage.removeItem("arbor.dismissed_dialogs");
                } catch {
                  /* ignore */
                }
                if (isTauri()) {
                  invoke("setting.resetAllDialogWarnings", {}).catch(() => {});
                }
                useUi.getState().toast(t("已重置所有警告提示"), "success");
              }}
              className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
            >
              <RotateCcw size={13} /> {t("重置对话框")}
            </button>
          }
        />
      </Section>
    </div>
  );
}

export function ShortcutSettings() {
  const { t } = useLang();
  const isMac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent);
  useUi((s) => s.prefs.customShortcuts);
  const [recordingId, setRecordingId] = useState<string | null>(null);

  const customGroups = ["文件", "视图", "编辑", "导航"].map((group) => ({
    title: t(group),
    items: SHORTCUT_DEFS.filter((d) => d.group === group),
  }));

  const staticGroups: { title: string; items: [string, string][] }[] = [
    {
      title: t("段落与标题"),
      items: [
        ["一阶 ~ 六阶标题", isMac ? "⌘1 ~ ⌘6" : "Ctrl+1 ~ 6"],
        ["普通段落", isMac ? "⌘0" : "Ctrl+0"],
        ["提升 / 降低标题级别", isMac ? "⌘= / ⌘-" : "Ctrl+= / Ctrl+-"],
        ["代码块 / 公式块", isMac ? "⌥⌘C / ⌥⌘B" : "Ctrl+Shift+K / Ctrl+Shift+M"],
        ["引用 / 表格", isMac ? "⌥⌘Q / ⌥⌘T" : "Ctrl+Shift+Q / Ctrl+T"],
        ["有序 / 无序 / 任务列表", isMac ? "⌥⌘O / ⌥⌘U / ⌥⌘X" : "Ctrl+Shift+[ / ] / X"],
      ],
    },
    {
      title: t("编辑（编辑器内置）"),
      items: [
        ["加粗 / 斜体 / 下划线", isMac ? "⌘B / ⌘I / ⌘U" : "Ctrl+B / I / U"],
        ["行内代码 / 删除线", isMac ? "⇧⌘` / ⌃⇧`" : "Ctrl+Shift+` / Alt+Shift+5"],
        ["超链接 / 插入图片 / 清除样式", isMac ? "⌘K / ⌃⌘I / ⌘\\" : "Ctrl+K / Ctrl+Shift+I / Ctrl+\\"],
        ["撤销 / 重做", isMac ? "⌘Z / ⇧⌘Z" : "Ctrl+Z / Ctrl+Y"],
      ],
    },
    {
      title: t("文件树"),
      items: [
        ["重命名", "F2"],
        ["删除所选", isMac ? "⌫" : "Delete"],
        ["连选 / 多选", isMac ? "Shift 点击 / ⌘点击" : "Shift 点击 / Ctrl 点击"],
        ["移动文件", "拖拽到目标文件夹"],
      ],
    },
  ];

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-2 rounded-md bg-hover px-3 py-2">
        <p className="text-[11.5px] text-ink-secondary">{t("点击任意全局快捷键按钮即可重新录制组合键（Esc 取消）")}</p>
        <button
          type="button"
          onClick={() => {
            resetAllShortcuts();
            setRecordingId(null);
            useUi.getState().toast(t("已恢复默认快捷键"), "success");
          }}
          className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-line bg-elevated px-2.5 text-[11.5px] text-ink-secondary hover:bg-hover hover:text-ink"
        >
          <RotateCcw size={12} /> {t("恢复默认")}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-x-6">
        {customGroups.map((g) => (
          <Section key={g.title} title={g.title}>
            {g.items.map((def) => {
              const isRecording = recordingId === def.id;
              const combo = getShortcutCombo(def.id);
              const isEdited = combo !== def.defaultCombo;
              return (
                <div key={def.id} className="flex items-center justify-between gap-2 border-b border-line py-2 last:border-0">
                  <span className="truncate text-[12px] text-ink-secondary">{t(def.label)}</span>
                  <div className="flex shrink-0 items-center gap-1">
                    {isEdited && (
                      <button
                        type="button"
                        title={t("恢复默认")}
                        aria-label={`${t("恢复默认")} ${t(def.label)}`}
                        onClick={() => setShortcutCombo(def.id, null)}
                        className="text-ink-muted hover:text-ink"
                      >
                        <RotateCcw size={11} />
                      </button>
                    )}
                    <button
                      type="button"
                      data-shortcut-recorder="true"
                      onClick={() => setRecordingId(isRecording ? null : def.id)}
                      onBlur={() => setRecordingId(null)}
                      onKeyDown={(e) => {
                        if (!isRecording) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.key === "Escape") {
                          setRecordingId(null);
                          return;
                        }
                        const next = eventToCombo(e.nativeEvent);
                        if (next) {
                          setShortcutCombo(def.id, next);
                          setRecordingId(null);
                        }
                      }}
                      className={`rounded border px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                        isRecording
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-line bg-field text-ink hover:border-accent"
                      }`}
                    >
                      {isRecording ? t("按下快捷键…") : formatCombo(combo, isMac)}
                    </button>
                  </div>
                </div>
              );
            })}
          </Section>
        ))}
        {staticGroups.map((g) => (
          <Section key={g.title} title={g.title}>
            {g.items.map(([label, keys]) => (
              <div key={label} className="flex items-center justify-between border-b border-line py-2 last:border-0">
                <span className="text-[12px] text-ink-secondary">{t(label)}</span>
                <kbd className="rounded border border-line bg-field px-1.5 py-0.5 font-mono text-[10.5px] text-ink">
                  {t(keys)}
                </kbd>
              </div>
            ))}
          </Section>
        ))}
      </div>
    </div>
  );
}

function UpdateSettingsRow() {
  const { t } = useLang();
  const phase = useUpdater((s) => s.phase);
  const info = useUpdater((s) => s.info);
  const downloadedBytes = useUpdater((s) => s.downloadedBytes);
  const totalBytes = useUpdater((s) => s.totalBytes);
  const percent = useUpdater((s) => s.percent);
  const checkForUpdates = useUpdater((s) => s.checkForUpdates);
  const startDownload = useUpdater((s) => s.startDownload);
  const installUpdate = useUpdater((s) => s.installUpdate);
  const openModal = useUpdater((s) => s.openModal);

  const isChecking = phase === "checking";
  const isDownloading = phase === "downloading" || phase === "verifying";
  const isDownloaded = phase === "downloaded";
  const isInstalling = phase === "installing";
  const hasUpdate = Boolean(info?.hasUpdate);

  const hintText = isDownloading
    ? totalBytes > 0
      ? `${t("正在下载更新")} · ${Math.round(percent)}% (${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)})`
      : `${t("正在下载更新")} · ${formatBytes(downloadedBytes)}`
    : isDownloaded && info
      ? t("v{v} 下载完成，点击立即安装", { v: info.latestVersion })
      : hasUpdate && info
        ? t("发现新版本 v{latest}（当前 v{current}）", {
            latest: info.latestVersion,
            current: CURRENT_VERSION,
          })
        : phase === "up_to_date"
          ? `${t("当前版本")} v${CURRENT_VERSION} · ${t("已是最新")}`
          : `${t("当前版本")} v${CURRENT_VERSION}`;

  return (
    <div className="border-b border-line py-3 last:border-0">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
            <span>{t("检查更新")}</span>
            {hasUpdate && info && !isDownloaded && (
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-medium text-accent">
                v{info.latestVersion}
              </span>
            )}
            {isDownloaded && (
              <span className="inline-flex items-center gap-1 rounded-full bg-ok/15 px-2 py-0.5 text-[10.5px] font-medium text-ok">
                <CheckCircle2 size={11} />
                {t("已就绪")}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11.5px] leading-snug text-ink-muted">{hintText}</p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={isChecking || isInstalling}
            onClick={() => checkForUpdates(true)}
            className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink disabled:opacity-60"
          >
            <RefreshCw size={12} className={isChecking ? "animate-spin" : ""} />
            {isChecking ? t("检查中…") : t("立即检查")}
          </button>

          {isDownloading ? (
            <button
              type="button"
              onClick={openModal}
              className="flex h-7 items-center gap-1.5 rounded-md bg-accent-soft px-2.5 text-[12px] font-medium text-accent transition-colors hover:opacity-90"
            >
              <Loader2 size={12} className="animate-spin" />
              {totalBytes > 0 ? `${Math.round(percent)}%` : t("查看进度")}
            </button>
          ) : isDownloaded ? (
            <button
              type="button"
              disabled={isInstalling}
              onClick={() => installUpdate()}
              className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-60"
            >
              <ArrowUpCircle size={12} />
              {isInstalling ? t("安装中…") : t("立即安装")}
            </button>
          ) : phase !== "up_to_date" ? (
            <button
              type="button"
              disabled={isChecking || isInstalling}
              onClick={() => startDownload()}
              className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-60"
            >
              <Download size={12} />
              {t("立即更新")}
            </button>
          ) : null}
        </div>
      </div>

      {isDownloading && (
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-line">
          <div
            className={`h-full rounded-full bg-accent transition-[width] duration-150 ease-out ${
              totalBytes === 0 ? "animate-pulse" : ""
            }`}
            style={{
              width: totalBytes > 0 ? `${Math.min(100, Math.max(3, percent))}%` : "40%",
            }}
          />
        </div>
      )}
    </div>
  );
}

export function AboutSettings() {
  const celeb = useRef<CelebrationHandle>(null);
  const { t } = useLang();
  const phase = useUpdater((s) => s.phase);
  const info = useUpdater((s) => s.info);
  const checkForUpdates = useUpdater((s) => s.checkForUpdates);
  const startDownload = useUpdater((s) => s.startDownload);
  const installUpdate = useUpdater((s) => s.installUpdate);
  const openModal = useUpdater((s) => s.openModal);

  return (
    <div className="relative flex h-full flex-col items-center justify-center text-center">
      <CelebrationLayer ref={celeb} />
      <button
        aria-label={t("about.celebrate")}
        title={t("about.celebrate")}
        onClick={(e) => celeb.current?.fire(e.clientX, e.clientY)}
        className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-accent-soft text-accent transition-transform hover:scale-105 active:scale-95"
      >
        <TreePine size={30} strokeWidth={1.6} />
      </button>
      <h2 className="text-[18px] font-semibold text-ink">ArborMark</h2>
      <p className="mt-1 text-[12px] text-ink-muted">{t("about.version")}</p>
      <p className="mt-4 max-w-[360px] text-[12.5px] leading-relaxed text-ink-secondary">
        {t("about.body")}
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <button
          onClick={() => window.dispatchEvent(new CustomEvent("am:onboarding"))}
          className="flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
        >
          <Compass size={13} /> {t("about.reopen")}
        </button>
        <button
          onClick={() => celeb.current?.fire()}
          className="flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
        >
          <Sparkles size={13} /> {t("about.celebrate")}
        </button>
        {phase === "downloaded" ? (
          <button
            onClick={() => installUpdate()}
            className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-on-accent transition-colors hover:bg-accent-hover"
          >
            <ArrowUpCircle size={13} /> {t("立即安装")}
          </button>
        ) : phase === "downloading" || phase === "verifying" ? (
          <button
            onClick={openModal}
            className="flex items-center gap-1.5 rounded-md bg-accent-soft px-3 py-1.5 text-[12px] font-medium text-accent transition-colors hover:opacity-90"
          >
            <Loader2 size={13} className="animate-spin" /> {t("查看下载进度")}
          </button>
        ) : info?.hasUpdate ? (
          <button
            onClick={() => startDownload()}
            className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-on-accent transition-colors hover:bg-accent-hover"
          >
            <Download size={13} /> {t("立即更新")} v{info.latestVersion}
          </button>
        ) : (
          <button
            onClick={() => checkForUpdates(true)}
            className="flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
          >
            <RefreshCw size={13} className={phase === "checking" ? "animate-spin" : ""} /> {t("检查更新")}
          </button>
        )}
      </div>
      <p className="mt-6 text-[11px] text-ink-muted">GPL-3.0-or-later · ArborMark Team</p>
    </div>
  );
}
