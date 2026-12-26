/**
 * Milkdown WYSIWYG 编辑器（编辑态）。
 * 基于 ProseMirror，实现「在渲染结果上直接编辑」：
 * 表格原位增删行列、代码块原位高亮编辑、公式原位编辑、Mermaid 图表、嵌套引用、
 * HTML/Front Matter/高亮/上下标/Emoji/GitHub 提示块/[TOC]。
 * 源码态仍由 CodeMirror 承担（见 EditorHost）。
 *
 * 语法扩展开关（偏好设置）变更时，由 EditorArea 通过 key 重挂载本组件生效。
 */
import { useEffect, useRef } from "react";
import { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx, remarkStringifyOptionsCtx } from "@milkdown/core";
import {
  commonmark,
  emphasisKeymap,
  inlineCodeKeymap,
  listItemKeymap,
  remarkPreserveEmptyLinePlugin,
  strongKeymap,
} from "@milkdown/preset-commonmark";
import { gfm, remarkGFMPlugin, strikethroughKeymap } from "@milkdown/preset-gfm";
import { listener, listenerCtx } from "@milkdown/plugin-listener";
import { history } from "@milkdown/plugin-history";
import { clipboard } from "@milkdown/plugin-clipboard";
import { cursor } from "@milkdown/plugin-cursor";
import { math, katexOptionsCtx, remarkMathPlugin } from "@milkdown/plugin-math";
import { nord } from "@milkdown/theme-nord";
import { replaceAll, $prose } from "@milkdown/utils";
import { Plugin, TextSelection } from "@milkdown/prose/state";
import { diagramPlugins, resetMermaidTheme } from "./milkdownDiagrams";
import { flowSequencePlugins } from "./milkdownFlowSequence";
import { tocPlugin } from "./milkdownToc";
import { emojiPlugin } from "./milkdownEmoji";
import { buildSyntaxPlugins, syntaxStringifyHandlers, normalizeMarkdown, eastAsianWidth, type BulletMarker } from "./milkdownSyntax";
import { blankLinesRemark, joinEmptyParagraph, docPreserveTrailing, paragraphEmptyChildren } from "./milkdownBlankLines";
import { htmlPlugins, detailsPlugins, emptyDocNormalize, htmlRemark } from "./milkdownHtml";
import { mathViews } from "./milkdownMath";
import { codeBlockNodeView, codeHighlightPlugin, codeBlockEscapePlugin, placeBlockCaret } from "./milkdownCodeBlock";
import { imageView } from "./milkdownImage";
import { anchorPlugin } from "./milkdownAnchors";
import { flashPlugin } from "./milkdownFlash";
import { findPlugin, refreshFind } from "../findSync";
import { pasteCaretPlugin } from "./milkdownPaste";
import { captureFromMilkdown, applyToMilkdown } from "../editorViewSync";
import { attachImageHandlers } from "../imageInsert";
import { tableNodeView } from "./milkdownTable";
import { taskListNodeView } from "./milkdownTaskList";
import { listBehaviorPlugin } from "./milkdownList";
import { useWorkspace } from "@/stores/workspace";
import { useUi, EDITOR_WIDTHS } from "@/stores/ui";
import { t } from "@/bridge/i18n";
import { diagLog } from "@/bridge/logger";
import { setActiveEditor, registerEditorFlusher, onUserEdit, isProgrammaticFocusScrollAllowed } from "../activeEditor";
import "@milkdown/theme-nord/style.css";
import "katex/dist/katex.min.css";

/** 语法扩展签名：变更时触发编辑器重挂载。 */
export function syntaxSignature(prefs: Record<string, boolean | string | number>): string {
  const keys = ["enableHighlight", "enableSuperscript", "enableSubscript", "enableAlert", "enableDiagram", "enableEmoji", "blockHTML", "enableInlineMath", "enableCodeBlockMath", "preserveLineBreak", "unorderedListMarker"];
  return keys.map((k) => `${k}=${prefs[k] ?? "def"}`).join("|");
}

/**
 * 右键选区保护：macOS WKWebView 两指轻点 / 右键在空行上触发 contextmenu 时，
 * 系统会在 mousedown 阶段自动扩展选区覆盖空行及下一行首。
 * 当右击位置不在已有非空选区内时，阻止默认选区扩展并将光标折叠到点击处。
 */
const rightClickGuardPlugin = $prose(() => {
  let collapseNextContextMenu = false;
  let lastClickCoords: { left: number; top: number } | null = null;
  let lastClickAt = 0;

  return new Plugin({
    props: {
      handleDOMEvents: {
        mousedown: (view, event) => {
          const isContextClick = event.button === 2 || (event.button === 0 && event.ctrlKey);
          if (!isContextClick) {
            collapseNextContextMenu = false;
            return false;
          }
          const coords = { left: event.clientX, top: event.clientY };
          const hit = view.posAtCoords(coords);
          const { selection, doc } = view.state;
          const insideExisting =
            !selection.empty && hit != null && hit.pos >= selection.from && hit.pos <= selection.to;
          collapseNextContextMenu = !insideExisting;
          lastClickCoords = coords;
          lastClickAt = Date.now();
          event.preventDefault();
          if (!insideExisting && hit != null) {
            const tr = view.state.tr.setSelection(TextSelection.near(doc.resolve(hit.pos)));
            view.dispatch(tr.setMeta("addToHistory", false));
          }
          view.focus();
          return false;
        },
        contextmenu: (view, event) => {
          if (!collapseNextContextMenu || Date.now() - lastClickAt > 1000) return false;
          collapseNextContextMenu = false;
          const { selection, doc } = view.state;
          const domSel = document.getSelection();
          if (!selection.empty || (domSel && !domSel.isCollapsed && view.dom.contains(domSel.anchorNode))) {
            const coords = lastClickCoords ?? { left: event.clientX, top: event.clientY };
            const hit = view.posAtCoords(coords);
            const target = hit ? hit.pos : selection.from;
            const tr = view.state.tr.setSelection(TextSelection.near(doc.resolve(target)));
            view.dispatch(tr.setMeta("addToHistory", false));
            view.focus();
          }
          return false;
        },
      },
    },
  });
});

/**
 * 编辑态偏好行为插件：
 * - 智能引号 / 智能破折号（输入时转换，跳过代码块与行内代码）；
 * - 成对符号自动补全（括号、引号与 Markdown 行内符号）；
 * - copyMarkdownByDefault（复制选区时默认写入 Markdown 源码）；
 * - copyCutWholeLine（无选区时复制或剪切当前段落/块）。
 */
const editorBehaviorPlugin = $prose((ctx) => {
  const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "`": "`" };
  return new Plugin({
    props: {
      handleTextInput: (view, from, to, text) => {
        if (from !== to || text.length !== 1) return false;
        const { state } = view;
        const $from = state.doc.resolve(from);
        const parentName = $from.parent.type.name;
        if (parentName === "code_block" || parentName === "frontmatter") return false;
        const inInlineCode = $from.marks().some((m) => m.type.name === "inlineCode");
        if (inInlineCode) return false;

        const prefs = useUi.getState().prefs;
        const timing = String(prefs.smartyPantsTiming ?? "input");

        // 智能破折号：-- → —
        if (timing !== "render" && prefs.smartDashes !== false && text === "-" && $from.parentOffset > 0) {
          const prevChar = state.doc.textBetween(from - 1, from);
          if (prevChar === "-") {
            view.dispatch(state.tr.insertText("—", from - 1, to));
            return true;
          }
        }

        // 智能引号：" / ' → “ ” / ‘ ’
        if (timing !== "render" && prefs.smartQuotes !== false && (text === '"' || text === "'")) {
          const prevChar = $from.parentOffset > 0 ? state.doc.textBetween(from - 1, from) : "";
          const isOpen = !prevChar || /[\s(\[{—\u2014]/.test(prevChar);
          const ch = text === '"' ? (isOpen ? "“" : "”") : (isOpen ? "‘" : "’");
          view.dispatch(state.tr.insertText(ch, from, to));
          return true;
        }

        // 成对符号补全
        if (text === "]" && state.doc.textBetween(from, Math.min(from + 1, state.doc.content.size)) === "]") {
          if (prefs.autoPair !== false) {
            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from + 1)));
            return true;
          }
        }
        const closer = PAIRS[text];
        if (closer) {
          if (text === "`") {
            if (prefs.autoPairMarkdown === false) return false;
            // 行首连敲 ``` 时不干预代码块输入规则
            const lineBefore = $from.parent.textContent.slice(0, $from.parentOffset);
            if (/^`*$/.test(lineBefore)) return false;
          } else if (prefs.autoPair === false) {
            return false;
          } else if (
            text === "[" &&
            $from.parentOffset === 0 &&
            parentName === "paragraph" &&
            $from.depth >= 2 &&
            $from.node($from.depth - 1).type.name === "list_item"
          ) {
            // 列表项行首输入 `[ ] ` / `[x] ` 创建任务列表时不自动补右括号
            return false;
          }
          const tr = state.tr.insertText(text + closer, from, to);
          tr.setSelection(TextSelection.create(tr.doc, from + 1));
          view.dispatch(tr);
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        copy: (view, event) => {
          const prefs = useUi.getState().prefs;
          const { selection, doc, schema } = view.state;
          if (selection.empty) {
            if (prefs.copyCutWholeLine === false) return false;
            const { $from } = selection;
            if (!$from.parent.isTextblock) return false;
            const text = $from.parent.textContent + "\n";
            event.clipboardData?.setData("text/plain", text);
            event.preventDefault();
            return true;
          }
          if (prefs.copyMarkdownByDefault === true) {
            const slice = doc.slice(selection.from, selection.to);
            const wrapped = schema.topNodeType.createAndFill(null, slice.content) ?? schema.topNodeType.create(null, slice.content);
            const md = ctx.get(serializerCtx)(wrapped);
            event.clipboardData?.setData("text/plain", md);
            event.preventDefault();
            return true;
          }
          return false;
        },
        cut: (view, event) => {
          const prefs = useUi.getState().prefs;
          if (prefs.copyCutWholeLine === false) return false;
          if (!view.editable) return false;
          const { selection, doc, schema } = view.state;
          if (!selection.empty) return false;
          const { $from } = selection;
          if (!$from.parent.isTextblock || $from.depth < 1) return false;
          const text = $from.parent.textContent + "\n";
          event.clipboardData?.setData("text/plain", text);
          const pos = $from.before($from.depth);
          const end = pos + $from.parent.nodeSize;
          const tr = view.state.tr.delete(pos, end);
          if (tr.doc.content.size === 0) tr.insert(0, schema.nodes.paragraph.create());
          const caret = Math.min(pos, tr.doc.content.size);
          view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1)));
          event.preventDefault();
          return true;
        },
      },
    },
  });
});

export function MilkdownEditor() {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const loadingRef = useRef(true);
  const userInteractedRef = useRef(false);
  const lastPath = useRef<string | null>(null);
  const readyRef = useRef(false);
  const reloadToken = useWorkspace((s) => s.reloadToken);
  const lastReloadToken = useRef(reloadToken);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMarkdownRef = useRef<string | null>(null);
  const pendingDocSyncRef = useRef(false);
  const isComposingRef = useRef(false);
  const suppressTypewriterUntilRef = useRef(0);
  const resetScrollGuardRef = useRef<((scrollTop?: number) => void) | null>(null);

  // 立即将挂起的 Markdown 序列化写入全局 Workspace，保证保存、失焦、切换时零数据丢失
  const currentBullet = (): BulletMarker => {
    const m = String(useUi.getState().prefs.unorderedListMarker ?? "-");
    return m === "*" || m === "+" ? m : "-";
  };
  const flushPendingSync = () => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    const ed = editorRef.current;
    if (!ed || !readyRef.current || loadingRef.current) return;
    if (!pendingDocSyncRef.current && pendingMarkdownRef.current === null) return;
    pendingDocSyncRef.current = false;
    let raw = pendingMarkdownRef.current;
    pendingMarkdownRef.current = null;
    if (raw === null) {
      ed.action((ctx) => {
        raw = ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc);
      });
    }
    if (raw !== null) {
      const normalized = normalizeMarkdown(raw, currentBullet());
      useWorkspace.getState().setContent(normalized);
      updateEmptyHint();
    }
  };

  const activePath = useWorkspace((s) => s.activePath);
  const content = useWorkspace((s) => s.content);
  const readonlyMode = useUi((s) => s.readonlyMode);
  const focusMode = useUi((s) => s.focusMode);
  const typewriterMode = useUi((s) => s.typewriterMode);
  const fontSize = useUi((s) => s.fontSize);
  const editorWidth = useUi((s) => s.editorWidth);
  const indentFirstLine = useUi((s) => s.prefs.indentFirstLine);
  const lineWrapping = useUi((s) => s.prefs.lineWrapping);
  const spellcheck = useUi((s) => s.prefs.spellcheck);
  const showLineNumbersForFence = useUi((s) => s.prefs.showLineNumbersForFence === true);
  const codeBlockWrap = useUi((s) => s.prefs.codeBlockWrap === true);
  const autoNumberingMode = useUi((s) => {
    const mode = String(s.prefs.autoNumberingMode ?? "");
    if (mode === "all" || mode === "ams" || mode === "none") return mode;
    return s.prefs.autoNumberingForMath === true ? "all" : "none";
  });

  // 空文档占位提示：仅单个空段落、非输入法组合态且可编辑时显示
  const syncEmptyHintWithDoc = (doc: {
    childCount: number;
    firstChild: { type: { name: string }; content: { size: number } } | null;
  }) => {
    const host = containerRef.current;
    if (!host) return;
    const first = doc.firstChild;
    const pmEmpty =
      doc.childCount === 1 && !!first && first.type.name === "paragraph" && first.content.size === 0;
    const domHasText = Boolean(host.querySelector(".ProseMirror")?.textContent?.length);
    const locked = useUi.getState().readonlyMode || (useWorkspace.getState().activePath ?? "").startsWith("help://");
    host.dataset.empty = pmEmpty && !domHasText && !isComposingRef.current && !locked ? "true" : "false";
    host.style.setProperty("--am-empty-hint", `"${t("editor.emptyHint")}"`);
  };

  const updateEmptyHint = () => {
    const ed = editorRef.current;
    if (!containerRef.current || !ed) return;
    ed.action((c) => {
      syncEmptyHintWithDoc(c.get(editorViewCtx).state.doc);
    });
  };

  /* 创建编辑器（只一次；语法开关变更经 key 重挂载） */
  useEffect(() => {
    if (!containerRef.current) return;
    let destroyed = false;
    const ws = useWorkspace.getState();
    const prefs = useUi.getState().prefs;
    const enabled = (k: string, def = true) => {
      const v = prefs[k];
      return v === undefined ? def : v !== false && v !== "false";
    };

    let editor = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, containerRef.current!);
        ctx.set(defaultValueCtx, ws.content || "");
        // KaTeX 容错：非法公式渲染为错误文本而非抛异常崩溃。
        ctx.set(katexOptionsCtx.key, {
          throwOnError: false,
          strict: false,
          trust: false,
          output: "html",
        });
        resetMermaidTheme();
        // GFM 序列化规范（严格对齐 Typora / VS Code / Obsidian）：
        // 1. 关闭 singleTilde（把 ~ 留给下标）
        // 2. 表格管道对齐（tablePipeAlign）
        // 3. 单元格两侧空格补白（tableCellPadding）
        // 4. CJK 东亚宽字符感知（中英混排下管道线 | 完美垂直对齐）
        ctx.set(remarkGFMPlugin.options.key, {
          singleTilde: false,
          tableCellPadding: true,
          tablePipeAlign: true,
          stringLength: eastAsianWidth,
        });
        // 行内样式与列表缩进组合键统一交由全局 App.tsx 快捷键系统分发，
        // 保证偏好设置修改后立即生效且旧默认键不再残留（仅保留 Tab / Shift-Tab 列表缩进）。
        ctx.set(strongKeymap.key, { ToggleBold: { shortcuts: [] } });
        ctx.set(emphasisKeymap.key, { ToggleEmphasis: { shortcuts: [] } });
        ctx.set(inlineCodeKeymap.key, { ToggleInlineCode: { shortcuts: [] } });
        ctx.set(strikethroughKeymap.key, { ToggleStrikethrough: { shortcuts: [] } });
        ctx.set(listItemKeymap.key, {
          NextListItem: { shortcuts: "Enter" },
          SinkListItem: { shortcuts: "Tab" },
          LiftListItem: { shortcuts: "Shift-Tab" },
          LiftFirstListItem: { shortcuts: ["Backspace", "Delete"] },
        });
        // 内联公式 $...$ 开关（块级 $$ 始终支持）。
        ctx.set(remarkMathPlugin.options.key as never, { singleDollarTextMath: enabled("enableInlineMath") });
        // 合并自定义 stringify handler（高亮/上下标/YAML/提示块回写源码）。
        // join：空段落回写为纯空行（每个空段落一个额外空行），与解析侧空行还原构成不动点。
        const opts = ctx.get(remarkStringifyOptionsCtx) as {
          handlers?: Record<string, unknown>;
          encode?: unknown[];
          join?: unknown[];
          bullet?: string;
          bulletOther?: string;
          bulletOrdered?: string;
          rule?: string;
          ruleRepetition?: number;
          ruleSpaces?: boolean;
          emphasis?: string;
          strong?: string;
          fence?: string;
          fences?: boolean;
          listItemIndent?: string;
          incrementListMarker?: boolean;
        };
        const bullet = currentBullet();
        ctx.set(remarkStringifyOptionsCtx, {
          ...opts,
          // 统一遵循主流 Markdown（CommonMark / GFM / Typora）标准：
          bullet,
          bulletOther: bullet === "*" ? "-" : "*",
          bulletOrdered: ".",
          rule: "-",
          ruleRepetition: 3,
          ruleSpaces: false,
          emphasis: "*",
          strong: "*",
          fence: "`",
          fences: true,
          listItemIndent: "one",
          incrementListMarker: true,
          join: [joinEmptyParagraph, ...(opts.join ?? [])] as never,
          handlers: { ...(opts.handlers ?? {}), ...syntaxStringifyHandlers },
        });
        ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
          // 保留仅作兜底；主变更通道已由下方 dirtySyncPlugin 同步捕获
          if (loadingRef.current || !pendingDocSyncRef.current) return;
          pendingMarkdownRef.current = markdown;
        });
      })
      .config(nord);

    // 同步文档变更感知：绕过 listener 插件内置的 200ms 防抖盲区，
    // 任意 ProseMirror 文档变更立即标记 dirty 并调度 180ms 序列化，保存/切文件时可瞬时冲刷最新 doc。
    const dirtySyncPlugin = $prose(
      () =>
        new Plugin({
          state: {
            init: () => null,
            apply: (tr) => {
              if (tr.docChanged) {
                syncEmptyHintWithDoc(tr.doc);
              }
              if (tr.docChanged && !loadingRef.current) {
                userInteractedRef.current = true;
                pendingDocSyncRef.current = true;
                pendingMarkdownRef.current = null;
                useWorkspace.getState().markDirty();
                if (!isComposingRef.current) {
                  if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
                  syncTimerRef.current = setTimeout(() => {
                    syncTimerRef.current = null;
                    flushPendingSync();
                  }, 180);
                }
              }
              return null;
            },
          },
        }),
    );

    // details 合并插件须在 commonmark 之前注册，避免块级 HTML 被流水线转为段落
    // htmlRemark  likewise 先注册：块级 HTML 保持 html_block 原子（居中/间距由块级 CSS 控制）
    if (enabled("blockHTML")) editor = editor.use(detailsPlugins).use(htmlRemark);
    // 空行保留插件先于 commonmark：旧版 <br /> 占位先迁移为空段落
    editor = editor.use(blankLinesRemark);
    const skipPreserveBr = new Set<unknown>([remarkPreserveEmptyLinePlugin.options, remarkPreserveEmptyLinePlugin.plugin]);

    editor = editor
      // 列表按键行为先于 commonmark，确保空列表项退出与任务项回车默认未勾选优先接管
      .use(listBehaviorPlugin)
      // 去掉 preset 的 <br /> 空行占位插件，空段落以纯空行回写源码
      .use(commonmark.filter((p) => !skipPreserveBr.has(p)))
      // 覆盖 preset doc 的末尾空段落裁剪，保证空行往返不丢；保证空段落 children 为 []
      .use(docPreserveTrailing)
      .use(paragraphEmptyChildren)
      .use(gfm)
      .use(listener)
      .use(dirtySyncPlugin)
      .use(history)
      .use(clipboard)
      .use(pasteCaretPlugin)
      .use(rightClickGuardPlugin)
      .use(editorBehaviorPlugin)
      .use(cursor)
      .use(math)
      .use(buildSyntaxPlugins(prefs))
      .use(codeBlockNodeView)
      .use(codeHighlightPlugin)
      .use(codeBlockEscapePlugin)
      .use(imageView)
      .use(anchorPlugin)
      .use(flashPlugin)
      .use(findPlugin)
      .use(tableNodeView)
      .use(taskListNodeView)
      .use(mathViews)
      .use(tocPlugin)
      .use(emptyDocNormalize);

    if (enabled("enableDiagram")) editor = editor.use(diagramPlugins).use(flowSequencePlugins);
    if (enabled("enableEmoji")) editor = editor.use(emojiPlugin);
    if (enabled("blockHTML")) editor = editor.use(htmlPlugins);

    editor
      .create()
      .then((ed) => {
        if (destroyed) {
          ed.destroy();
          return;
        }
        editorRef.current = ed;
        readyRef.current = true;
        lastPath.current = useWorkspace.getState().activePath;
        setActiveEditor({ kind: "milkdown", editor: ed });
        registerEditorFlusher(flushPendingSync);
        // 视图切换：恢复源码态光标对应的块/行位置
        applyToMilkdown(ed, useWorkspace.getState().content);
        refreshFind();
        ed.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          view.dom.setAttribute("aria-label", "Markdown 编辑区");
          view.dom.classList.add("am-milkdown-view");
          // 初始空文档可能默认填充为空 HTML 原子（渲染「（空 HTML）」占位）；归一为空 paragraph
          const doc = view.state.doc;
          const first = doc.firstChild;
          const blankHtml =
            first &&
            (first.type.name === "html_details" || first.type.name === "html_block") &&
            !String(first.attrs.value ?? "").trim();
          if (doc.childCount === 0) {
            view.dispatch(view.state.tr.insert(0, view.state.schema.nodes.paragraph.create()));
          } else if (doc.childCount === 1 && blankHtml) {
            view.dispatch(view.state.tr.replaceWith(0, doc.content.size, view.state.schema.nodes.paragraph.create()));
          }
        });
        // 仅当工作区当前非脏状态时建立规范化基线；若从源码态切回等已存在未保存修改，保留 dirty=true
        if (!useWorkspace.getState().dirty) {
          ed.action((ctx) => {
            const md = ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc);
            useWorkspace.getState().setBaseline(normalizeMarkdown(md, currentBullet()));
          });
        }
        updateEmptyHint();
        loadingRef.current = false;
      })
      .catch((err) => {
        console.error("[milkdown] 创建失败", err);
      });

    return () => {
      flushPendingSync();
      registerEditorFlusher(null);
      destroyed = true;
      readyRef.current = false;
      captureFromMilkdown(editorRef.current);
      setActiveEditor(null);
      editorRef.current?.destroy().catch(() => {});
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 监听用户真实编辑事件（工具栏操作、复选框点击、键盘输入、粘贴、剪切、拖放、IME 拼音等） */
  useEffect(() => {
    const un = onUserEdit(() => {
      if (!loadingRef.current) userInteractedRef.current = true;
    });

    const el = containerRef.current;
    if (!el) return un;

    const handleBeforeInput = (e: Event) => {
      if (!loadingRef.current) userInteractedRef.current = true;
      const ie = e as InputEvent;
      if (ie.inputType?.startsWith("insert") && containerRef.current) {
        containerRef.current.dataset.empty = "false";
      }
    };
    const handleInput = () => {
      if (!loadingRef.current) userInteractedRef.current = true;
      updateEmptyHint();
    };
    const handleCompositionStart = () => {
      isComposingRef.current = true;
      if (containerRef.current) containerRef.current.dataset.empty = "false";
    };
    const handleCompositionUpdate = () => {
      isComposingRef.current = true;
      if (containerRef.current) containerRef.current.dataset.empty = "false";
    };
    const handleCompositionEnd = () => {
      isComposingRef.current = false;
      if (!loadingRef.current) userInteractedRef.current = true;
      requestAnimationFrame(updateEmptyHint);
      if (pendingDocSyncRef.current || pendingMarkdownRef.current !== null) {
        if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
        syncTimerRef.current = setTimeout(() => {
          syncTimerRef.current = null;
          flushPendingSync();
        }, 180);
      }
    };
    const handleBlur = () => {
      flushPendingSync();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        // 保存快捷键按下时，瞬间冲刷挂起微防抖内容，确保保存落盘包含最新所有击键
        flushPendingSync();
        return;
      }
      const ignore = [
        "Control", "Shift", "Alt", "Meta", "CapsLock", "Escape",
        "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
        "PageUp", "PageDown", "Home", "End",
      ];
      if (ignore.includes(e.key)) return;
      if ((e.metaKey || e.ctrlKey) && ["c", "a"].includes(e.key.toLowerCase())) return;
      if (!loadingRef.current) userInteractedRef.current = true;
    };

    el.addEventListener("input", handleInput, true);
    el.addEventListener("beforeinput", handleBeforeInput, true);
    el.addEventListener("compositionstart", handleCompositionStart, true);
    el.addEventListener("compositionupdate", handleCompositionUpdate, true);
    el.addEventListener("compositionend", handleCompositionEnd, true);
    el.addEventListener("blur", handleBlur, true);
    el.addEventListener("paste", handleInput, true);
    el.addEventListener("cut", handleInput, true);
    el.addEventListener("drop", handleInput, true);
    el.addEventListener("keydown", handleKeyDown, true);

    return () => {
      un();
      el.removeEventListener("input", handleInput, true);
      el.removeEventListener("beforeinput", handleBeforeInput, true);
      el.removeEventListener("compositionstart", handleCompositionStart, true);
      el.removeEventListener("compositionupdate", handleCompositionUpdate, true);
      el.removeEventListener("compositionend", handleCompositionEnd, true);
      el.removeEventListener("blur", handleBlur, true);
      el.removeEventListener("paste", handleInput, true);
      el.removeEventListener("cut", handleInput, true);
      el.removeEventListener("drop", handleInput, true);
      el.removeEventListener("keydown", handleKeyDown, true);
    };
  }, []);

  /* 文件切换 / 外部重载（从磁盘重载、外部修改感知） → 重置文档并建立新基线 */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !readyRef.current) return;

    const pathChanged = activePath !== lastPath.current;
    const reloadTriggered = reloadToken !== lastReloadToken.current;

    if (!pathChanged && !reloadTriggered) return;

    const prevPath = lastPath.current;
    lastPath.current = activePath;
    lastReloadToken.current = reloadToken;

    // 从未命名的空白/草稿文档首次保存到磁盘路径时，若内容与当前编辑器一致则仅更新路径，不重建文档以免丢失光标位置
    const isFirstSaveTransition =
      !reloadTriggered &&
      pathChanged &&
      (prevPath === null || prevPath.startsWith("untitled://")) &&
      Boolean(activePath && !activePath.startsWith("untitled://") && !activePath.startsWith("help://"));
    if (isFirstSaveTransition) {
      let currentMd = "";
      editor.action((ctx) => {
        currentMd = normalizeMarkdown(ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc), currentBullet());
      });
      if (currentMd === normalizeMarkdown(content || "", currentBullet())) {
        return;
      }
    }

    // 1. 丢弃任何未入库的微防抖挂起更新，防止冲掉新从磁盘加载的内容
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    pendingMarkdownRef.current = null;
    pendingDocSyncRef.current = false;

    // 2. 外部重载时保持滚动位置；切换文件时优先恢复前进/后退历史滚动位，否则重置回顶部
    const scroller = containerRef.current?.parentElement;
    const prevScrollTop = reloadTriggered && !pathChanged ? scroller?.scrollTop : 0;
    const restoreScrollTop = pathChanged ? useWorkspace.getState().consumePendingScrollTop() : null;
    const targetTop = restoreScrollTop ?? 0;
    if (pathChanged) {
      resetScrollGuardRef.current?.(targetTop);
      suppressTypewriterUntilRef.current = performance.now() + 200;
    }

    // 3. 置位 loading 与交互标记，避免 replaceAll 触发 listener 被误当成用户打字
    loadingRef.current = true;
    userInteractedRef.current = false;

    // 4. 全量替换 ProseMirror 文档为目标内容（同步完成即解除 loading，不留 300ms 盲区）
    try {
      editor.action(replaceAll(content || ""));
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        if (pathChanged && restoreScrollTop == null) {
          const startSel = TextSelection.atStart(view.state.doc);
          if (!view.state.selection.eq(startSel)) {
            view.dispatch(view.state.tr.setSelection(startSel).setMeta("addToHistory", false));
          }
        }
        const md = ctx.get(serializerCtx)(view.state.doc);
        useWorkspace.getState().setBaseline(normalizeMarkdown(md, currentBullet()));
      });
      updateEmptyHint();
    } finally {
      loadingRef.current = false;
    }

    if (pathChanged && scroller) {
      resetScrollGuardRef.current?.(targetTop);
      scroller.scrollTop = targetTop;
      requestAnimationFrame(() => {
        if (scroller) {
          resetScrollGuardRef.current?.(targetTop);
          scroller.scrollTop = targetTop;
        }
      });
    } else if (reloadTriggered && !pathChanged && scroller && prevScrollTop != null && prevScrollTop > 0) {
      requestAnimationFrame(() => {
        if (scroller) scroller.scrollTop = prevScrollTop;
      });
    }
  }, [activePath, content, reloadToken]);

  /* 只读模式（含内置帮助文档） */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !readyRef.current) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const locked = readonlyMode || (activePath ?? "").startsWith("help://");
      view.dom.setAttribute("contenteditable", locked ? "false" : "true");
    });
    updateEmptyHint();
  }, [readonlyMode, activePath]);

  /* 拼写检查 */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !readyRef.current) return;
    editor.action((ctx) => {
      ctx.get(editorViewCtx).dom.setAttribute("spellcheck", spellcheck ? "true" : "false");
    });
  }, [spellcheck]);

  /* 打字机模式：光标所在行始终保持在视口垂直居中 */
  useEffect(() => {
    if (!typewriterMode) return;
    const host = containerRef.current;
    const scroller = host?.parentElement;
    if (!host || !scroller) return;
    const centerCaret = () => {
      if (loadingRef.current || performance.now() < suppressTypewriterUntilRef.current) return;
      const ed = editorRef.current;
      if (!ed) return;
      ed.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        if (!view.hasFocus()) return;
        const coords = view.coordsAtPos(view.state.selection.head);
        const rect = scroller.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        const delta = (coords.top + coords.bottom) / 2 - mid;
        if (Math.abs(delta) > 4) {
          scroller.scrollTop += delta;
        }
      });
    };
    const onSelection = () => requestAnimationFrame(centerCaret);
    const onTypewriterInput = () => {
      suppressTypewriterUntilRef.current = 0;
      onSelection();
    };
    document.addEventListener("selectionchange", onSelection);
    host.addEventListener("input", onTypewriterInput, true);
    requestAnimationFrame(centerCaret);
    return () => {
      document.removeEventListener("selectionchange", onSelection);
      host.removeEventListener("input", onTypewriterInput, true);
    };
  }, [typewriterMode]);

  /* 防止窗口失焦重激活（Alt+Tab / Windows 拖动窗口）或非点击聚焦（Tab 切回）时，
     浏览器将 contenteditable 滚回屏外的旧光标或选区所在标题 */
  useEffect(() => {
    const host = containerRef.current;
    const scroller = host?.parentElement;
    if (!host || !scroller) return;

    let savedScrollTop = scroller.scrollTop;
    let lastHostPointerAt = 0;
    let suppressRecordUntil = 0;
    let restoreCancelAt = 0;
    let rafId = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let userInputAbort = false;

    const cancelPendingRestore = () => {
      userInputAbort = true;
      restoreCancelAt = 0;
      suppressRecordUntil = 0;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (timerId) {
        clearTimeout(timerId);
        timerId = null;
      }
    };

    resetScrollGuardRef.current = (scrollTop = 0) => {
      savedScrollTop = scrollTop;
      cancelPendingRestore();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (scroller.contains(e.target as Node)) {
        lastHostPointerAt = performance.now();
      }
      cancelPendingRestore();
    };

    const onWheel = () => {
      cancelPendingRestore();
    };

    const onKeyDown = () => {
      cancelPendingRestore();
    };

    const onScroll = () => {
      if (performance.now() < suppressRecordUntil) return;
      savedScrollTop = scroller.scrollTop;
    };

    const saveBeforeBlur = () => {
      if (performance.now() >= suppressRecordUntil) {
        savedScrollTop = scroller.scrollTop;
      }
    };

    const preserveScrollOnFocus = (e: Event) => {
      if (isProgrammaticFocusScrollAllowed()) {
        cancelPendingRestore();
        return;
      }
      const isWinFocus = e.target === window;
      const target = e.target as Node | null;
      const inHost = isWinFocus
        ? host.contains(document.activeElement)
        : !!target && host.contains(target);
      if (!inHost) return;
      if (performance.now() - lastHostPointerAt < 250) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement
      ) {
        return;
      }

      const targetTop = savedScrollTop;
      userInputAbort = false;
      suppressRecordUntil = performance.now() + 140;
      restoreCancelAt = performance.now() + 100;
      suppressTypewriterUntilRef.current = performance.now() + 160;

      const applyRestore = () => {
        if (userInputAbort || performance.now() > restoreCancelAt) return;
        if (Math.abs(scroller.scrollTop - targetTop) > 1) {
          scroller.scrollTop = targetTop;
        }
      };

      applyRestore();
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        applyRestore();
      });
      if (timerId) clearTimeout(timerId);
      // 覆盖 prosemirror-view handlers.focus 中 20ms 延迟触发的 selectionToDOM(view)
      timerId = setTimeout(() => {
        timerId = null;
        applyRestore();
      }, 35);
    };

    scroller.addEventListener("pointerdown", onPointerDown, true);
    scroller.addEventListener("wheel", onWheel, { passive: true, capture: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    host.addEventListener("keydown", onKeyDown, true);
    host.addEventListener("focusin", preserveScrollOnFocus, true);
    host.addEventListener("focusout", saveBeforeBlur, true);
    window.addEventListener("blur", saveBeforeBlur);
    window.addEventListener("focus", preserveScrollOnFocus);

    return () => {
      resetScrollGuardRef.current = null;
      cancelPendingRestore();
      scroller.removeEventListener("pointerdown", onPointerDown, true);
      scroller.removeEventListener("wheel", onWheel, true);
      scroller.removeEventListener("scroll", onScroll);
      host.removeEventListener("keydown", onKeyDown, true);
      host.removeEventListener("focusin", preserveScrollOnFocus, true);
      host.removeEventListener("focusout", saveBeforeBlur, true);
      window.removeEventListener("blur", saveBeforeBlur);
      window.removeEventListener("focus", preserveScrollOnFocus);
    };
  }, []);

  /* 粘贴 / 拖拽图片：按「插入与路径」偏好落盘或 data URI 插入 */
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    return attachImageHandlers(host);
  }, []);

  /* 点击编辑区空白（host/滚动容器 padding）：光标落到最近块下一行行首（无则补空行），
     行首 Backspace 整块移除；捕获阶段拦截，避免 ProseMirror 默认落选区。 */
  useEffect(() => {
    const host = containerRef.current;
    const scroller = host?.parentElement;
    if (!host || !scroller) return;
    const onBlank = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey) return;
      const t = e.target as HTMLElement;
      if (t.closest("button, input, textarea, a, summary, .am-table-toolbar, .am-task-box")) return;
      const ed = editorRef.current;
      if (!ed) return;
      let handled = false;
      ed.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        diagLog("info", "milkdown.onBlank", `y=${Math.round(e.clientY)} childCount=${view.state.doc.childCount}`);
        handled = placeBlockCaret(view, e.clientX, e.clientY);
      });
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    scroller.addEventListener("mousedown", onBlank, true);
    return () => scroller.removeEventListener("mousedown", onBlank, true);
  }, []);

  return (
    <div className="absolute inset-0 overflow-y-auto bg-editor">
      <div
        ref={containerRef}
        className={`am-milkdown-host mx-auto px-10 pt-10 pb-24 ${focusMode ? "am-focus-mode" : ""} ${indentFirstLine ? "am-indent-first" : ""} ${lineWrapping === false ? "am-no-wrap" : ""} ${showLineNumbersForFence ? "am-fence-linenos" : ""} ${codeBlockWrap ? "am-codeblock-wrap" : ""} ${autoNumberingMode !== "none" ? "am-math-numbered" : ""} ${autoNumberingMode === "ams" ? "am-math-ams" : ""}`}
        style={{ maxWidth: EDITOR_WIDTHS[editorWidth], fontSize: `${fontSize}px` }}
        data-testid="milkdown-host"
      />
    </div>
  );
}