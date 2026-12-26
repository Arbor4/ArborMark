/**
 * 可自定义快捷键定义、序列化与匹配工具。
 * 规范键名格式：Ctrl+Mod+Shift+Alt+Key
 * - Mod：macOS 为 ⌘ (metaKey)，Windows/Linux 为 Ctrl (ctrlKey)
 * - Ctrl：macOS 为 ⌃ (ctrlKey)，Windows/Linux 与 Mod 等价 (ctrlKey)
 */
import { useUi } from "@/stores/ui";

export const IS_MAC = typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent);

export interface ShortcutDef {
  id: string;
  group: string;
  label: string;
  defaultCombo: string;
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: "file.new", group: "文件", label: "新建文件", defaultCombo: "Mod+N" },
  { id: "file.newWindow", group: "文件", label: "新建窗口", defaultCombo: "Mod+Shift+N" },
  { id: "file.openFolder", group: "文件", label: "打开文件夹", defaultCombo: "Mod+O" },
  { id: "file.save", group: "文件", label: "保存", defaultCombo: "Mod+S" },
  { id: "file.quickOpen", group: "文件", label: "快速打开", defaultCombo: IS_MAC ? "Mod+Shift+O" : "Mod+P" },
  { id: "file.globalSearch", group: "文件", label: "全局搜索", defaultCombo: "Mod+Shift+F" },
  { id: "file.reopenClosedTab", group: "文件", label: "重新打开已关闭标签", defaultCombo: "Mod+Shift+T" },
  { id: "edit.find", group: "编辑", label: "查找（当前文件）", defaultCombo: "Mod+F" },
  { id: "edit.replace", group: "编辑", label: "替换（当前文件）", defaultCombo: "Mod+H" },
  { id: "view.toggleChrome", group: "视图", label: "收起 / 展开侧边栏与活动栏", defaultCombo: "Mod+Alt+\\" },
  { id: "view.toggleSidebar", group: "视图", label: "收起 / 展开侧边栏", defaultCombo: "Mod+Shift+L" },
  { id: "view.outlinePanel", group: "视图", label: "大纲面板", defaultCombo: IS_MAC ? "Ctrl+Mod+1" : "Mod+Shift+1" },
  { id: "view.filesPanel", group: "视图", label: "文件面板", defaultCombo: IS_MAC ? "Ctrl+Mod+2" : "Mod+Shift+2" },
  { id: "view.toggleSource", group: "视图", label: "编辑 / 源码", defaultCombo: "Mod+/" },
  { id: "view.focusMode", group: "视图", label: "专注模式", defaultCombo: "F8" },
  { id: "view.typewriterMode", group: "视图", label: "打字机模式", defaultCombo: "F9" },
  { id: "view.preferences", group: "视图", label: "偏好设置", defaultCombo: "Mod+," },
  { id: "nav.back", group: "导航", label: "后退（上一文档）", defaultCombo: "Alt+ArrowLeft" },
  { id: "nav.forward", group: "导航", label: "前进（下一文档）", defaultCombo: "Alt+ArrowRight" },
];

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
  const def = SHORTCUT_DEFS.find((d) => d.id === id)?.defaultCombo ?? "";
  return custom[id]?.trim() || def;
}

export function setShortcutCombo(id: string, combo: string | null) {
  const cur = readCustomShortcuts();
  if (!combo) {
    delete cur[id];
  } else {
    cur[id] = combo;
  }
  useUi.getState().setPref("customShortcuts", JSON.stringify(cur));
}

export function resetAllShortcuts() {
  useUi.getState().setPref("customShortcuts", "{}");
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

export function eventToCombo(e: KeyboardEvent): string | null {
  if (["Control", "Meta", "Shift", "Alt"].includes(e.key)) return null;
  const hasMod = IS_MAC ? e.metaKey : e.ctrlKey;
  const hasExplicitCtrl = IS_MAC ? e.ctrlKey : false;
  if (!hasMod && !hasExplicitCtrl && !e.altKey && !/^F\d{1,2}$/.test(e.key)) return null;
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
};

const KEY_DISPLAY_WIN: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
};

export function formatCombo(combo: string, isMac: boolean): string {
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
