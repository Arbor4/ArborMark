/**
 * 交互式目录树（```tree / ```dir / ```dirtree / ```directory-tree）解析与视图控制器。
 * 支持：Tree / Code 视图切换、文件夹折叠与全部折叠/展开、关键字过滤搜索、
 * 下载源码文件、复制目录树全文、行内注释展示以及单行悬浮 Copy path。
 */
import { invoke, isTauri } from "@/bridge/ipc";
import { fs } from "@/bridge/fs";

export interface DirectoryTreeNode {
  id: string;
  name: string;
  cleanName: string;
  path: string;
  comment: string;
  isDir: boolean;
  children: DirectoryTreeNode[];
}

export interface DirectoryTreeRenderOptions {
  getText: () => string;
  getLanguage: () => string;
  isCodeMode: () => boolean;
  onSwitchToTree: () => void;
  onSwitchToCode: () => void;
  onLangClick?: (anchor: HTMLElement) => void;
}

const TREE_LANGS = new Set(["tree", "dir", "dirtree", "directory-tree"]);

/** 判断代码块语言标识是否启用目录树渲染。 */
export function isDirectoryTreeLang(lang: string | null | undefined): boolean {
  return TREE_LANGS.has((lang ?? "").trim().toLowerCase());
}

/** 分离节点名与行尾注释（支持 ` # comment` 或 ` // comment`，保留文件名中的 `#`）。 */
function splitNameAndComment(rawRest: string): { name: string; comment: string } {
  const trimmed = rawRest.trim();
  const m = /^(.*?)\s+(?:#|\/\/)\s*(.*)$/.exec(trimmed);
  if (!m) return { name: trimmed, comment: "" };
  return { name: m[1].trim(), comment: m[2].trim() };
}

/** 把 ASCII 目录树或缩进文本解析为嵌套节点树。 */
export function parseDirectoryTree(raw: string): DirectoryTreeNode[] {
  const roots: DirectoryTreeNode[] = [];
  const stack: Array<{ key: number; node: DirectoryTreeNode }> = [];
  const boxedRe = /^([ \t│|]*)(├──|└──|├─|└─|\+--|\\--)[ \t]*(.+)$/;

  for (const rawLine of raw.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    // 跳过纯竖线对齐装饰行（例如 `│   │`）
    if (/^[ \t│|]+$/.test(rawLine)) continue;

    let key: number;
    let rest: string;
    const boxed = boxedRe.exec(rawLine);
    if (boxed) {
      const prefix = boxed[1].replace(/\t/g, "    ");
      key = prefix.length;
      rest = boxed[3];
    } else {
      const lead = (/^[ \t]*/.exec(rawLine)?.[0] ?? "").replace(/\t/g, "    ");
      const trimmed = rawLine.trim();
      if (trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
      // 裸行键值为缩进列数 - 0.5，使列 0 的 `atoms/` 成为列 0 `└── child` 的父级
      key = lead.length - 0.5;
      rest = trimmed;
    }

    const { name, comment } = splitNameAndComment(rest);
    if (!name) continue;

    while (stack.length > 0 && stack[stack.length - 1].key >= key) {
      stack.pop();
    }

    const node: DirectoryTreeNode = {
      id: "",
      name,
      cleanName: name.replace(/\/+$/, ""),
      path: name,
      comment,
      isDir: name.endsWith("/"),
      children: [],
    };

    if (stack.length > 0) {
      stack[stack.length - 1].node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ key, node });
  }

  const seenIds = new Map<string, number>();
  const finalize = (nodes: DirectoryTreeNode[], parentPath: string) => {
    for (const node of nodes) {
      const hasChildren = node.children.length > 0;
      node.isDir = node.name.endsWith("/") || hasChildren;
      if (node.isDir && node.cleanName !== "." && !node.name.endsWith("/")) {
        node.name = `${node.cleanName}/`;
      }
      const clean = node.cleanName;
      const basePath = !parentPath || parentPath === "." ? clean : `${parentPath}/${clean}`;
      node.path = node.isDir && basePath !== "." ? `${basePath}/` : basePath;
      const count = seenIds.get(node.path) ?? 0;
      seenIds.set(node.path, count + 1);
      node.id = `${node.path}#${count}`;
      if (hasChildren) finalize(node.children, basePath === "." ? "" : basePath);
    }
  };
  finalize(roots, "");
  return roots;
}

/* ── 内联 Lucide 风格 SVG 图标 ────────────────────────────────────────────── */

function svgIcon(paths: string, size = 15, cls = ""): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="${cls}" aria-hidden="true">${paths}</svg>`;
}

const ICON_SEARCH = svgIcon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 15);
const ICON_FOLD_ALL = svgIcon('<path d="M5 10h5V5"/><path d="m10 10-6-6"/><path d="M19 14h-5v5"/><path d="m14 14 6 6"/>', 15);
const ICON_UNFOLD_ALL = svgIcon('<path d="M4 10V4h6"/><path d="m4 4 6 6"/><path d="M20 14v6h-6"/><path d="m20 20-6-6"/>', 15);
const ICON_DOWNLOAD = svgIcon('<circle cx="12" cy="12" r="9"/><path d="M12 8v8"/><path d="m8.5 12.5 3.5 3.5 3.5-3.5"/>', 15);
const ICON_COPY = svgIcon('<rect width="13" height="13" x="9" y="9" rx="2.2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 15);
const ICON_COPY_SM = svgIcon('<rect width="13" height="13" x="9" y="9" rx="2.2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 13);
const ICON_CHECK = svgIcon('<path d="M20 6 9 17l-5-5"/>', 15);
const ICON_CHECK_SM = svgIcon('<path d="M20 6 9 17l-5-5"/>', 13);
const ICON_CHEVRON_DOWN = svgIcon('<path d="m6 9 6 6 6-6"/>', 14);
const ICON_CHEVRON_RIGHT = svgIcon('<path d="m9 6 6 6-6 6"/>', 14);
const ICON_FOLDER = svgIcon('<path d="M3 6a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6l1.3 1.4H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>', 15);
const ICON_FILE = svgIcon('<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z"/><path d="M14 2v6h6"/>', 15);
const ICON_CLOSE = svgIcon('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 14);

function createHighlightedText(text: string, query: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!query) {
    frag.appendChild(document.createTextNode(text));
    return frag;
  }
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let pos = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(q, pos);
    if (idx < 0) {
      frag.appendChild(document.createTextNode(text.slice(pos)));
      break;
    }
    if (idx > pos) frag.appendChild(document.createTextNode(text.slice(pos, idx)));
    const mark = document.createElement("mark");
    mark.className = "am-dirtree-hit";
    mark.textContent = text.slice(idx, idx + query.length);
    frag.appendChild(mark);
    pos = idx + query.length;
  }
  return frag;
}

function collectAllDirIds(nodes: DirectoryTreeNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.isDir && n.children.length > 0) {
      out.push(n.id);
      collectAllDirIds(n.children, out);
    }
  }
  return out;
}

function filterTree(
  nodes: DirectoryTreeNode[],
  query: string,
): { nodes: DirectoryTreeNode[]; matches: number } {
  if (!query) return { nodes, matches: 0 };
  const q = query.toLowerCase();
  let matches = 0;

  const walk = (list: DirectoryTreeNode[]): DirectoryTreeNode[] => {
    const res: DirectoryTreeNode[] = [];
    for (const node of list) {
      const selfHit =
        node.name.toLowerCase().includes(q) ||
        node.path.toLowerCase().includes(q) ||
        node.comment.toLowerCase().includes(q);
      if (selfHit) matches++;
      const filteredChildren = selfHit ? node.children : walk(node.children);
      if (selfHit || filteredChildren.length > 0) {
        res.push({ ...node, children: filteredChildren });
      }
    }
    return res;
  };

  return { nodes: walk(nodes), matches };
}

/** 创建挂载于 codeBlockNodeView 内部的目录树头栏与树状视图控制器。 */
export function createDirectoryTreeController(opts: DirectoryTreeRenderOptions) {
  const collapsedIds = new Set<string>();
  let searchOpen = false;
  let searchQuery = "";
  let parsedRoots: DirectoryTreeNode[] = [];
  let copyAllTimer: ReturnType<typeof setTimeout> | null = null;

  /* ── 顶部栏 ─────────────────────────────────────────────────────────────── */
  const header = document.createElement("div");
  header.className = "am-dirtree-header";
  header.contentEditable = "false";

  const left = document.createElement("div");
  left.className = "am-dirtree-header-left";
  const title = document.createElement("span");
  title.className = "am-dirtree-title";
  title.textContent = "Directory tree";
  const langChip = document.createElement("button");
  langChip.type = "button";
  langChip.className = "am-dirtree-lang-chip";
  langChip.title = "点击修改代码块语言";
  langChip.addEventListener("click", (e) => {
    e.stopPropagation();
    opts.onLangClick?.(langChip);
  });
  left.append(title, langChip);

  const actions = document.createElement("div");
  actions.className = "am-dirtree-actions";

  const segmented = document.createElement("div");
  segmented.className = "am-dirtree-segmented";
  segmented.setAttribute("role", "tablist");
  segmented.setAttribute("aria-label", "Directory tree view mode");

  const treeTab = document.createElement("button");
  treeTab.type = "button";
  treeTab.className = "am-dirtree-tab active";
  treeTab.setAttribute("role", "tab");
  treeTab.textContent = "Tree";
  treeTab.addEventListener("mousedown", (e) => e.preventDefault());
  treeTab.addEventListener("click", (e) => {
    e.stopPropagation();
    opts.onSwitchToTree();
  });

  const codeTab = document.createElement("button");
  codeTab.type = "button";
  codeTab.className = "am-dirtree-tab";
  codeTab.setAttribute("role", "tab");
  codeTab.textContent = "Code";
  codeTab.addEventListener("mousedown", (e) => e.preventDefault());
  codeTab.addEventListener("click", (e) => {
    e.stopPropagation();
    opts.onSwitchToCode();
  });
  segmented.append(treeTab, codeTab);

  const mkIconBtn = (iconHtml: string, label: string) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "am-dirtree-icon-btn";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.innerHTML = iconHtml;
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    return btn;
  };

  const searchBtn = mkIconBtn(ICON_SEARCH, "搜索文件或注释");
  const foldBtn = mkIconBtn(ICON_FOLD_ALL, "全部折叠");
  const downloadBtn = mkIconBtn(ICON_DOWNLOAD, "下载目录树文本");
  const copyAllBtn = mkIconBtn(ICON_COPY, "复制目录树全文");

  actions.append(segmented, searchBtn, foldBtn, downloadBtn, copyAllBtn);
  header.append(left, actions);

  /* ── 搜索栏 ─────────────────────────────────────────────────────────────── */
  const searchBar = document.createElement("div");
  searchBar.className = "am-dirtree-searchbar";
  searchBar.contentEditable = "false";
  searchBar.style.display = "none";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "am-dirtree-search-input";
  searchInput.placeholder = "搜索文件名、路径或注释…";
  searchInput.spellcheck = false;

  const searchCount = document.createElement("span");
  searchCount.className = "am-dirtree-search-count";

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "am-dirtree-search-close";
  searchClearBtn.title = "关闭搜索";
  searchClearBtn.innerHTML = ICON_CLOSE;
  searchBar.append(searchInput, searchCount, searchClearBtn);

  /* ── 树形渲染区域 ───────────────────────────────────────────────────────── */
  const treeContainer = document.createElement("div");
  treeContainer.className = "am-dirtree-view";
  treeContainer.contentEditable = "false";
  treeContainer.setAttribute("role", "tree");

  const syncHeaderControls = () => {
    const codeMode = opts.isCodeMode();
    treeTab.classList.toggle("active", !codeMode);
    treeTab.setAttribute("aria-selected", String(!codeMode));
    codeTab.classList.toggle("active", codeMode);
    codeTab.setAttribute("aria-selected", String(codeMode));
    langChip.textContent = opts.getLanguage() || "tree";
    langChip.style.display = codeMode ? "inline-flex" : "none";

    const dirIds = collectAllDirIds(parsedRoots);
    const hasExpanded = dirIds.some((id) => !collapsedIds.has(id));
    foldBtn.disabled = codeMode || dirIds.length === 0;
    foldBtn.innerHTML = hasExpanded ? ICON_FOLD_ALL : ICON_UNFOLD_ALL;
    foldBtn.title = hasExpanded ? "全部折叠" : "全部展开";
    foldBtn.setAttribute("aria-label", foldBtn.title);

    searchBtn.disabled = codeMode;
    searchBtn.classList.toggle("active", searchOpen && !codeMode);
    searchBar.style.display = searchOpen && !codeMode ? "flex" : "none";
  };

  const renderRows = () => {
    parsedRoots = parseDirectoryTree(opts.getText());
    treeContainer.innerHTML = "";
    syncHeaderControls();

    const q = searchQuery.trim();
    const { nodes: visibleRoots, matches } = q ? filterTree(parsedRoots, q) : { nodes: parsedRoots, matches: 0 };

    if (q) {
      searchCount.textContent = matches > 0 ? `${matches} 项匹配` : "无匹配";
    } else {
      searchCount.textContent = "";
    }

    if (visibleRoots.length === 0) {
      const empty = document.createElement("div");
      empty.className = "am-dirtree-empty";
      empty.textContent = q ? `未找到匹配 “${q}” 的节点` : "目录树为空，点击右上角 Code 编辑内容";
      treeContainer.appendChild(empty);
      return;
    }

    const listEl = document.createElement("div");
    listEl.className = "am-dirtree-list";

    const appendNodes = (nodes: DirectoryTreeNode[], depth: number) => {
      for (const node of nodes) {
        const expandable = node.isDir && node.children.length > 0;
        const isCollapsed = !q && expandable && collapsedIds.has(node.id);

        const row = document.createElement("div");
        row.className = `am-dirtree-row${node.isDir ? " is-dir" : " is-file"}`;
        row.setAttribute("role", "treeitem");
        if (expandable) row.setAttribute("aria-expanded", String(!isCollapsed));
        row.style.setProperty("--depth", String(depth));

        const main = document.createElement("div");
        main.className = "am-dirtree-main";

        if (expandable) {
          const chevron = document.createElement("span");
          chevron.className = "am-dirtree-chevron";
          chevron.innerHTML = isCollapsed ? ICON_CHEVRON_RIGHT : ICON_CHEVRON_DOWN;
          main.appendChild(chevron);
        } else {
          const spacer = document.createElement("span");
          spacer.className = "am-dirtree-chevron-spacer";
          main.appendChild(spacer);
        }

        const icon = document.createElement("span");
        icon.className = "am-dirtree-icon";
        icon.innerHTML = node.isDir ? ICON_FOLDER : ICON_FILE;
        main.appendChild(icon);

        const nameEl = document.createElement("span");
        nameEl.className = "am-dirtree-name";
        nameEl.appendChild(createHighlightedText(node.name, q));
        main.appendChild(nameEl);

        if (node.comment) {
          const commentEl = document.createElement("span");
          commentEl.className = "am-dirtree-comment";
          commentEl.title = node.comment;
          commentEl.appendChild(createHighlightedText(node.comment, q));
          main.appendChild(commentEl);
        }

        const copyPathBtn = document.createElement("button");
        copyPathBtn.type = "button";
        copyPathBtn.className = "am-dirtree-copy-path";
        copyPathBtn.setAttribute("aria-label", `Copy path ${node.path}`);
        copyPathBtn.innerHTML = `${ICON_COPY_SM}<span>Copy path</span>`;

        let pathTimer: ReturnType<typeof setTimeout> | null = null;
        copyPathBtn.addEventListener("mousedown", (e) => e.preventDefault());
        copyPathBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          e.preventDefault();
          try {
            await navigator.clipboard.writeText(node.path);
            copyPathBtn.classList.add("copied");
            copyPathBtn.innerHTML = `${ICON_CHECK_SM}<span>Copied</span>`;
          } catch {
            copyPathBtn.innerHTML = `<span>Copy failed</span>`;
          }
          if (pathTimer) clearTimeout(pathTimer);
          pathTimer = setTimeout(() => {
            copyPathBtn.classList.remove("copied");
            copyPathBtn.innerHTML = `${ICON_COPY_SM}<span>Copy path</span>`;
          }, 1400);
        });

        row.append(main, copyPathBtn);

        if (expandable) {
          row.addEventListener("click", (e) => {
            e.stopPropagation();
            if (q) return;
            if (collapsedIds.has(node.id)) collapsedIds.delete(node.id);
            else collapsedIds.add(node.id);
            renderRows();
          });
        }

        listEl.appendChild(row);
        if (expandable && !isCollapsed) {
          appendNodes(node.children, depth + 1);
        }
      }
    };

    appendNodes(visibleRoots, 0);
    treeContainer.appendChild(listEl);
  };

  /* ── 交互事件绑定 ───────────────────────────────────────────────────────── */
  const closeSearch = () => {
    searchOpen = false;
    searchQuery = "";
    searchInput.value = "";
    renderRows();
  };

  searchBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (opts.isCodeMode()) return;
    if (searchOpen) {
      closeSearch();
    } else {
      searchOpen = true;
      syncHeaderControls();
      queueMicrotask(() => searchInput.focus());
    }
  });

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderRows();
  });
  searchInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      closeSearch();
    }
  });
  searchClearBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeSearch();
  });

  foldBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (opts.isCodeMode()) return;
    const dirIds = collectAllDirIds(parsedRoots);
    if (dirIds.length === 0) return;
    const hasExpanded = dirIds.some((id) => !collapsedIds.has(id));
    if (hasExpanded) {
      dirIds.forEach((id) => collapsedIds.add(id));
    } else {
      collapsedIds.clear();
    }
    renderRows();
  });

  downloadBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    const content = opts.getText();
    const firstRoot = parsedRoots[0]?.cleanName.replace(/[^a-zA-Z0-9._-]+/g, "-") || "directory";
    const filename = `${firstRoot === "." ? "directory" : firstRoot}-tree.txt`;
    try {
      if (isTauri()) {
        const res = await invoke<{ canceled: boolean; filePath: string | null }>("dialog.showSaveDialog", {
          title: "下载目录树",
          defaultPath: filename,
          filters: [{ name: "文本文件 (*.txt)", extensions: ["txt", "md"] }],
        });
        if (!res.canceled && res.filePath) {
          await fs.writeFile(res.filePath, content);
        }
      } else {
        const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
    } catch {
      /* 用户取消或系统保存异常 */
    }
  });

  copyAllBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(opts.getText());
      copyAllBtn.classList.add("copied");
      copyAllBtn.innerHTML = ICON_CHECK;
      if (copyAllTimer) clearTimeout(copyAllTimer);
      copyAllTimer = setTimeout(() => {
        copyAllBtn.classList.remove("copied");
        copyAllBtn.innerHTML = ICON_COPY;
      }, 1500);
    } catch {
      /* 忽略剪贴板权限错误 */
    }
  });

  return {
    header,
    searchBar,
    treeContainer,
    render() {
      renderRows();
    },
    syncMode() {
      syncHeaderControls();
    },
    destroy() {
      if (copyAllTimer) clearTimeout(copyAllTimer);
    },
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 导出 HTML / PNG 长图使用的静态目录树标记（无脚本、仅依赖基础内联与导出 CSS）。 */
export function renderDirectoryTreeHtml(raw: string): string {
  const roots = parseDirectoryTree(raw);
  if (roots.length === 0) {
    return `<pre class="hljs"><code>${escapeHtml(raw)}</code></pre>`;
  }
  const rows: string[] = [];
  const walk = (nodes: DirectoryTreeNode[], depth: number) => {
    for (const node of nodes) {
      const pad = 10 + depth * 20;
      const icon = node.isDir ? "▾ 📁" : "📄";
      const comment = node.comment
        ? `<span class="am-dirtree-export-comment">${escapeHtml(node.comment)}</span>`
        : "";
      rows.push(
        `<div class="am-dirtree-export-row${node.isDir ? " is-dir" : ""}" style="padding-left:${pad}px">` +
          `<span class="am-dirtree-export-icon">${icon}</span>` +
          `<span class="am-dirtree-export-name">${escapeHtml(node.name)}</span>` +
          comment +
        `</div>`,
      );
      if (node.children.length > 0) walk(node.children, depth + 1);
    }
  };
  walk(roots, 0);
  return (
    `<div class="am-dirtree-export">` +
      `<div class="am-dirtree-export-header">Directory tree</div>` +
      `<div class="am-dirtree-export-body">${rows.join("")}</div>` +
    `</div>`
  );
}
