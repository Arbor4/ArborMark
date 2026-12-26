/**
 * 可自定义快捷键定义、序列化、冲突检测与匹配工具。
 * 规范键名格式：Ctrl+Mod+Shift+Alt+Key
 * - Mod：macOS 为 ⌘ (metaKey)，Windows/Linux 为 Ctrl (ctrlKey)
 * - Ctrl：macOS 为 ⌃ (ctrlKey)，Windows/Linux 与 Mod 等价 (ctrlKey)
 */
import { useUi } from "@/stores/ui";

export const IS_MAC = typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent);

export const SHORTCUT_GROUPS = ["文件", "编辑", "段落与标题", "格式", "视图", "导航与文件树"] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

export interface ShortcutDef {
  id: string;
  group: ShortcutGroup;
  label: string;
  defaultCombo: string;
  /** 对应 menu-spec.json 中的菜单项 id，用于同步 Windows 菜单显示与快捷键分发。 */
  menuId?: string;
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  // 文件
  { id: "file.new", group: "文件", label: "新建文件", defaultCombo: "Mod+N", menuId: "File→New" },
  { id: "file.newWindow", group: "文件", label: "新建窗口", defaultCombo: "Mod+Shift+N", menuId: "File→New Window" },
  { id: "file.openFolder", group: "文件", label: "打开文件夹", defaultCombo: "Mod+O", menuId: "File→Open" },
  { id: "file.quickOpen", group: "文件", label: "快速打开", defaultCombo: IS_MAC ? "Mod+Shift+O" : "Mod+P", menuId: "File→Open Quickly" },
  { id: "file.globalSearch", group: "文件", label: "全局搜索", defaultCombo: "Mod+Shift+F", menuId: "File→Global Search" },
  { id: "file.save", group: "文件", label: "保存", defaultCombo: "Mod+S", menuId: "File→Save" },
  { id: "file.saveAs", group: "文件", label: "另存为", defaultCombo: "Mod+Shift+S", menuId: "File→Save As" },
  { id: "file.reopenClosedTab", group: "文件", label: "重新打开已关闭标签", defaultCombo: "Mod+Shift+T", menuId: "File→Reopen Closed File" },
  { id: "file.exportLast", group: "文件", label: "使用上次设置导出", defaultCombo: IS_MAC ? "" : "Mod+Shift+E", menuId: "File→Export→Export with Previous" },
  { id: "file.print", group: "文件", label: "打印", defaultCombo: IS_MAC ? "Mod+P" : "Shift+Alt+P", menuId: "File→Print" },

  // 编辑
  { id: "edit.undo", group: "编辑", label: "撤销", defaultCombo: "Mod+Z", menuId: "Edit→Undo" },
  { id: "edit.redo", group: "编辑", label: "重做", defaultCombo: IS_MAC ? "Mod+Shift+Z" : "Mod+Y", menuId: "Edit→Redo" },
  { id: "edit.copyAsMarkdown", group: "编辑", label: "复制为 Markdown", defaultCombo: "Mod+Shift+C", menuId: "Edit→Copy as Markdown" },
  { id: "edit.pasteAsPlain", group: "编辑", label: "粘贴为纯文本", defaultCombo: "Mod+Shift+V", menuId: "Edit→Paste as Plain Text" },
  { id: "edit.find", group: "编辑", label: "查找（当前文件）", defaultCombo: "Mod+F", menuId: "Edit→Find" },
  { id: "edit.findNext", group: "编辑", label: "查找下一个", defaultCombo: IS_MAC ? "Mod+G" : "F3", menuId: "Edit→Find Next" },
  { id: "edit.findPrev", group: "编辑", label: "查找上一个", defaultCombo: IS_MAC ? "Mod+Shift+G" : "Shift+F3", menuId: "Edit→Find Previous" },
  { id: "edit.replace", group: "编辑", label: "替换（当前文件）", defaultCombo: "Mod+H", menuId: "Edit→Find and Replace" },
  { id: "edit.selectLine", group: "编辑", label: "选中当前行或句", defaultCombo: "Mod+L", menuId: "Edit→Select Line / Sentence" },
  { id: "edit.selectStyled", group: "编辑", label: "选中当前格式文本", defaultCombo: "Mod+E", menuId: "Edit→Select Styled Scope" },
  { id: "edit.selectWord", group: "编辑", label: "选中当前词", defaultCombo: "Mod+D", menuId: "Edit→Select Word" },
  { id: "edit.selectBlock", group: "编辑", label: "选中段落或块", defaultCombo: IS_MAC ? "" : "Mod+Alt+P", menuId: "Edit→Select Paragraph / Block" },
  { id: "edit.deleteWord", group: "编辑", label: "删除当前词", defaultCombo: "Mod+Shift+D", menuId: "Edit→Delete Word" },
  { id: "edit.deleteLine", group: "编辑", label: "删除当前行或句", defaultCombo: "Mod+Shift+Alt+L", menuId: "Edit→Delete Line / Sentence" },
  { id: "edit.deleteStyled", group: "编辑", label: "删除当前格式文本", defaultCombo: IS_MAC ? "" : "Mod+Shift+Alt+E", menuId: "Edit→Delete Styled Scope" },
  { id: "edit.deleteBlock", group: "编辑", label: "删除段落或块", defaultCombo: IS_MAC ? "" : "Mod+Shift+Alt+P", menuId: "Edit→Delete Paragraph / Block" },
  { id: "edit.jumpTop", group: "编辑", label: "跳转到文首", defaultCombo: IS_MAC ? "Mod+ArrowUp" : "Mod+Home", menuId: "Edit→Jump to Top" },
  { id: "edit.jumpSelection", group: "编辑", label: "跳转到所选内容", defaultCombo: "Mod+J", menuId: "Edit→Jump to Selection" },
  { id: "edit.jumpBottom", group: "编辑", label: "跳转到文末", defaultCombo: IS_MAC ? "Mod+ArrowDown" : "Mod+End", menuId: "Edit→Jump to Bottom" },

  // 段落与标题
  { id: "paragraph.h1", group: "段落与标题", label: "一级标题", defaultCombo: "Mod+1", menuId: "Paragraph→Heading 1" },
  { id: "paragraph.h2", group: "段落与标题", label: "二级标题", defaultCombo: "Mod+2", menuId: "Paragraph→Heading 2" },
  { id: "paragraph.h3", group: "段落与标题", label: "三级标题", defaultCombo: "Mod+3", menuId: "Paragraph→Heading 3" },
  { id: "paragraph.h4", group: "段落与标题", label: "四级标题", defaultCombo: "Mod+4", menuId: "Paragraph→Heading 4" },
  { id: "paragraph.h5", group: "段落与标题", label: "五级标题", defaultCombo: "Mod+5", menuId: "Paragraph→Heading 5" },
  { id: "paragraph.h6", group: "段落与标题", label: "六级标题", defaultCombo: "Mod+6", menuId: "Paragraph→Heading 6" },
  { id: "paragraph.normal", group: "段落与标题", label: "普通段落", defaultCombo: "Mod+0", menuId: "Paragraph→Paragraph" },
  { id: "paragraph.incHeading", group: "段落与标题", label: "提升标题级别", defaultCombo: "Mod+=", menuId: "Paragraph→Increase Heading Level" },
  { id: "paragraph.decHeading", group: "段落与标题", label: "降低标题级别", defaultCombo: "Mod+-", menuId: "Paragraph→Decrease Heading Level" },
  { id: "paragraph.table", group: "段落与标题", label: "插入表格", defaultCombo: IS_MAC ? "Mod+Alt+T" : "Mod+T", menuId: "Paragraph→Table→Insert Table" },
  { id: "paragraph.codeBlock", group: "段落与标题", label: "代码块", defaultCombo: IS_MAC ? "Mod+Alt+C" : "Mod+Shift+K", menuId: "Paragraph→Code Fences" },
  { id: "paragraph.mathBlock", group: "段落与标题", label: "公式块", defaultCombo: IS_MAC ? "Mod+Alt+B" : "Mod+Shift+M", menuId: "Paragraph→Math Block" },
  { id: "paragraph.quote", group: "段落与标题", label: "引用", defaultCombo: IS_MAC ? "Mod+Alt+Q" : "Mod+Shift+Q", menuId: "Paragraph→Quote" },
  { id: "paragraph.orderedList", group: "段落与标题", label: "有序列表", defaultCombo: IS_MAC ? "Mod+Alt+O" : "Mod+Shift+[", menuId: "Paragraph→Ordered List" },
  { id: "paragraph.unorderedList", group: "段落与标题", label: "无序列表", defaultCombo: IS_MAC ? "Mod+Alt+U" : "Mod+Shift+]", menuId: "Paragraph→Unordered List" },
  { id: "paragraph.taskList", group: "段落与标题", label: "任务列表", defaultCombo: IS_MAC ? "Mod+Alt+X" : "Mod+Shift+X", menuId: "Paragraph→Task List" },
  { id: "paragraph.indent", group: "段落与标题", label: "增加缩进", defaultCombo: "Mod+]", menuId: "Paragraph→List Indentation→Indent" },
  { id: "paragraph.outdent", group: "段落与标题", label: "减少缩进", defaultCombo: "Mod+[", menuId: "Paragraph→List Indentation→Outdent" },

  // 格式
  { id: "format.strong", group: "格式", label: "加粗", defaultCombo: "Mod+B", menuId: "Format→Strong" },
  { id: "format.emphasis", group: "格式", label: "斜体", defaultCombo: "Mod+I", menuId: "Format→Emphasis" },
  { id: "format.underline", group: "格式", label: "下划线", defaultCombo: "Mod+U", menuId: "Format→Underline" },
  { id: "format.code", group: "格式", label: "行内代码", defaultCombo: "Mod+Shift+`", menuId: "Format→Code" },
  { id: "format.strike", group: "格式", label: "删除线", defaultCombo: IS_MAC ? "Ctrl+Shift+`" : "Alt+Shift+5", menuId: "Format→Strike" },
  { id: "format.link", group: "格式", label: "超链接", defaultCombo: "Mod+K", menuId: "Format→Hyperlink" },
  { id: "format.image", group: "格式", label: "插入图片", defaultCombo: IS_MAC ? "Ctrl+Mod+I" : "Mod+Shift+I", menuId: "Format→Image→Insert Image" },
  { id: "format.clear", group: "格式", label: "清除样式", defaultCombo: "Mod+\\", menuId: "Format→Clear Format" },

  // 视图
  { id: "view.toggleSource", group: "视图", label: "编辑 / 源码", defaultCombo: "Mod+/", menuId: "View→Source Code Mode" },
  { id: "view.focusMode", group: "视图", label: "专注模式", defaultCombo: "F8", menuId: "View→Focus Mode" },
  { id: "view.typewriterMode", group: "视图", label: "打字机模式", defaultCombo: "F9", menuId: "View→Typewriter Mode" },
  { id: "view.outlinePanel", group: "视图", label: "大纲面板", defaultCombo: IS_MAC ? "Ctrl+Mod+1" : "Mod+Shift+1", menuId: "View→Outline" },
  { id: "view.filesPanel", group: "视图", label: "文档列表 / 文件面板", defaultCombo: IS_MAC ? "Ctrl+Mod+2" : "Mod+Shift+2", menuId: "View→Articles" },
  { id: "view.fileTreePanel", group: "视图", label: "文件树", defaultCombo: IS_MAC ? "Ctrl+Mod+3" : "Mod+Shift+3", menuId: "View→File Tree" },
  { id: "view.toggleSidebar", group: "视图", label: "收起 / 展开侧边栏", defaultCombo: "Mod+Shift+L", menuId: "View→Toggle Sidebar" },
  { id: "view.toggleChrome", group: "视图", label: "收起 / 展开侧边栏与活动栏", defaultCombo: "Mod+Alt+\\" },
  { id: "view.actualSize", group: "视图", label: "实际大小", defaultCombo: "Mod+Shift+0", menuId: "View→Actual Size" },
  { id: "view.zoomIn", group: "视图", label: "放大", defaultCombo: "Mod+Shift+=", menuId: "View→Zoom In" },
  { id: "view.zoomOut", group: "视图", label: "缩小", defaultCombo: "Mod+Shift+-", menuId: "View→Zoom Out" },
  { id: "view.fullscreen", group: "视图", label: "切换全屏", defaultCombo: IS_MAC ? "Ctrl+Mod+F" : "F11", menuId: "View→Toggle Fullscreen" },
  { id: "view.preferences", group: "视图", label: "偏好设置", defaultCombo: "Mod+,", menuId: "File→Preferences" },

  // 导航与文件树
  { id: "nav.back", group: "导航与文件树", label: "后退（上一文档）", defaultCombo: "Alt+ArrowLeft" },
  { id: "nav.forward", group: "导航与文件树", label: "前进（下一文档）", defaultCombo: "Alt+ArrowRight" },
  { id: "files.rename", group: "导航与文件树", label: "文件树重命名", defaultCombo: "F2" },
  { id: "files.delete", group: "导航与文件树", label: "文件树删除所选", defaultCombo: IS_MAC ? "Backspace" : "Delete" },
];

const SHORTCUT_BY_ID = new Map(SHORTCUT_DEFS.map((d) => [d.id, d]));
const SHORTCUT_BY_MENU_ID = new Map(
  SHORTCUT_DEFS.filter((d): d is ShortcutDef & { menuId: string } => Boolean(d.menuId)).map((d) => [d.menuId, d]),
);

export function getShortcutByMenuId(menuId: string): ShortcutDef | undefined {
  return SHORTCUT_BY_MENU_ID.get(menuId);
}

export function readCustomShortcuts(): Record<string, string> {
  const raw = useUi.getState().prefs.customShortcuts;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function getShortcutCombo(id: string): string {
  const custom = readCustomShortcuts();
  if (Object.prototype.hasOwnProperty.call(custom, id)) {
    return String(custom[id] ?? "").trim();
  }
  return SHORTCUT_BY_ID.get(id)?.defaultCombo ?? "";
}

export function isShortcutCustomized(id: string): boolean {
  const def = SHORTCUT_BY_ID.get(id);
  if (!def) return false;
  return getShortcutCombo(id) !== def.defaultCombo;
}

export function countCustomizedShortcuts(): number {
  let count = 0;
  for (const def of SHORTCUT_DEFS) {
    if (getShortcutCombo(def.id) !== def.defaultCombo) count++;
  }
  return count;
}

export function setShortcutCombo(id: string, combo: string | null) {
  const cur = readCustomShortcuts();
  const def = SHORTCUT_BY_ID.get(id);
  if (combo === null || (def && combo.trim() === def.defaultCombo)) {
    delete cur[id];
  } else {
    cur[id] = combo.trim();
  }
  useUi.getState().setPref("customShortcuts", JSON.stringify(cur));
}

export function resetAllShortcuts() {
  useUi.getState().setPref("customShortcuts", "{}");
}

function normalizeComboKey(combo: string): string {
  if (!combo.trim()) return "";
  const parts = combo.split("+").filter(Boolean);
  const key = (parts[parts.length - 1] ?? "").toUpperCase();
  const mods = parts.slice(0, -1);
  const normMods: string[] = [];
  if (IS_MAC) {
    if (mods.includes("Ctrl")) normMods.push("Ctrl");
    if (mods.includes("Mod")) normMods.push("Mod");
  } else {
    if (mods.includes("Mod") || mods.includes("Ctrl")) normMods.push("Mod");
  }
  if (mods.includes("Shift")) normMods.push("Shift");
  if (mods.includes("Alt")) normMods.push("Alt");
  return [...normMods, key].join("+");
}

/** 查找与指定组合键冲突的其他快捷键定义。 */
export function findShortcutConflicts(combo: string, excludeId?: string): ShortcutDef[] {
  const target = normalizeComboKey(combo);
  if (!target) return [];
  const out: ShortcutDef[] = [];
  for (const def of SHORTCUT_DEFS) {
    if (def.id === excludeId) continue;
    const cur = normalizeComboKey(getShortcutCombo(def.id));
    if (cur && cur === target) out.push(def);
  }
  return out;
}

function normalizeKeyName(key: string): string {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  return key;
}

const CODE_TO_KEY: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  Backslash: "\\",
  Slash: "/",
  Comma: ",",
  Period: ".",
  Semicolon: ";",
  Quote: "'",
};

export function resolveEventKey(e: KeyboardEvent): string {
  if (e.key === "Process" || e.key === "Unidentified") {
    const digit = /^Digit([0-9])$/.exec(e.code)?.[1];
    if (digit) return digit;
    const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
    if (letter) return letter;
    if (CODE_TO_KEY[e.code]) return CODE_TO_KEY[e.code];
  }
  return SHIFTED_SYMBOL_TO_KEY[e.key] ?? e.key;
}

const STANDALONE_KEYS = new Set([
  "Delete",
  "Backspace",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Insert",
]);

export function eventToCombo(e: KeyboardEvent): string | null {
  if (["Control", "Meta", "Shift", "Alt"].includes(e.key)) return null;
  const hasMod = IS_MAC ? e.metaKey : e.ctrlKey;
  const hasExplicitCtrl = IS_MAC ? e.ctrlKey : false;
  const isStandalone = /^F\d{1,2}$/.test(e.key) || STANDALONE_KEYS.has(e.key);
  if (!hasMod && !hasExplicitCtrl && !e.altKey && !isStandalone) return null;
  const parts: string[] = [];
  if (hasExplicitCtrl) parts.push("Ctrl");
  if (hasMod) parts.push("Mod");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");
  parts.push(normalizeKeyName(resolveEventKey(e)));
  return parts.join("+");
}

export const SHIFTED_SYMBOL_TO_KEY: Record<string, string> = {
  "!": "1",
  "@": "2",
  "#": "3",
  "$": "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  "_": "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "~": "`",
  "|": "\\",
  ":": ";",
  "\"": "'",
  "<": ",",
  ">": ".",
  "?": "/",
};

export function matchesCombo(e: KeyboardEvent, combo: string): boolean {
  if (!combo) return false;
  const parts = combo.split("+").filter(Boolean);
  const keyPart = parts[parts.length - 1] ?? "";
  const mods = parts.slice(0, -1);
  const needMod = mods.includes("Mod");
  const needCtrl = mods.includes("Ctrl");
  const needShift = mods.includes("Shift");
  const needAlt = mods.includes("Alt");
  if (IS_MAC) {
    if (e.metaKey !== needMod || e.ctrlKey !== needCtrl || e.shiftKey !== needShift || e.altKey !== needAlt) {
      return false;
    }
  } else {
    const needWinCtrl = needMod || needCtrl;
    if (e.ctrlKey !== needWinCtrl || e.metaKey || e.shiftKey !== needShift || e.altKey !== needAlt) {
      return false;
    }
  }
  const pressed = normalizeKeyName(resolveEventKey(e));
  return pressed.toUpperCase() === keyPart.toUpperCase();
}

const KEY_DISPLAY_MAC: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Backspace: "⌫",
  Delete: "⌦",
};

const KEY_DISPLAY_WIN: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
};

export function formatCombo(combo: string, isMac: boolean): string {
  if (!combo) return "";
  const parts = combo.split("+").filter(Boolean);
  if (isMac) {
    return parts
      .map((p) =>
        p === "Ctrl" ? "⌃" : p === "Mod" ? "⌘" : p === "Shift" ? "⇧" : p === "Alt" ? "⌥" : (KEY_DISPLAY_MAC[p] ?? p),
      )
      .join("");
  }
  return parts.map((p) => (p === "Mod" ? "Ctrl" : (KEY_DISPLAY_WIN[p] ?? p))).join("+");
}

/** 转为 Windows/Electron 菜单加速键格式（如 Ctrl+Shift+K、Alt+ArrowLeft）。 */
export function comboToWinAccel(combo: string): string {
  if (!combo) return "";
  const parts = combo.split("+").filter(Boolean);
  return parts.map((p) => (p === "Mod" ? "Ctrl" : p)).join("+");
}

/** 直接按快捷键 id 格式化当前生效的组合键文本。 */
export function formatShortcutById(id: string, isMac = IS_MAC): string {
  return formatCombo(getShortcutCombo(id), isMac);
}
