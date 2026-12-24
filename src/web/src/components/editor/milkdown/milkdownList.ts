/**
 * 统一列表（无序 / 有序 / 任务列表）核心逻辑与键盘行为插件：
 * - 工具栏与菜单共用的类型切换/转换（段落 ↔ 无序 ↔ 有序 ↔ 任务），单事务原子操作、不拆裂列表；
 * - 任务项回车新建条目默认未勾选（checked: false），空列表项回车/行首 Backspace 平滑降级为段落或提升层级。
 */
import { $prose } from "@milkdown/utils";
import { Plugin, TextSelection, type Transaction } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import type { Node as ProseNode, NodeType, Schema } from "@milkdown/prose/model";
import { wrapInList, liftListItem, splitListItem } from "@milkdown/prose/schema-list";
import { setBlockType } from "@milkdown/prose/commands";
import { diagLog } from "@/bridge/logger";

export type ListKind = "bullet" | "ordered" | "task";

export interface EnclosingList {
  listDepth: number;
  listNode: ProseNode;
  listPos: number;
  itemDepth: number;
  itemNode: ProseNode;
  itemPos: number;
}

/** 从当前选区起点向上定位最近的一层 list_item 及其所属列表容器。 */
export function findEnclosingList(view: EditorView): EnclosingList | null {
  const { $from } = view.state.selection;
  let itemDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === "list_item") {
      itemDepth = d;
      break;
    }
  }
  if (itemDepth < 2) return null;
  const listDepth = itemDepth - 1;
  const listNode = $from.node(listDepth);
  if (listNode.type.name !== "bullet_list" && listNode.type.name !== "ordered_list") {
    return null;
  }
  return {
    listDepth,
    listNode,
    listPos: $from.before(listDepth),
    itemDepth,
    itemNode: $from.node(itemDepth),
    itemPos: $from.before(itemDepth),
  };
}

/** 收集某列表节点内被选区覆盖的直接子 list_item 起始位置；折叠选区返回当前项。 */
function directSelectedItems(
  doc: ProseNode,
  listPos: number,
  listNode: ProseNode,
  from: number,
  to: number,
  fallbackItemPos: number,
): number[] {
  const positions: number[] = [];
  let cursor = listPos + 1;
  for (let i = 0; i < listNode.childCount; i++) {
    const child = listNode.child(i);
    const start = cursor;
    const end = cursor + child.nodeSize;
    cursor = end;
    if (child.type.name !== "list_item") continue;
    if (end > from && start < to) positions.push(start);
  }
  if (!positions.length && doc.nodeAt(fallbackItemPos)?.type.name === "list_item") {
    positions.push(fallbackItemPos);
  }
  return positions;
}

/** 将整个列表容器切换为 bullet_list / ordered_list，并同步直接子项属性。 */
function convertListContainer(
  view: EditorView,
  schema: Schema,
  enclosing: EnclosingList,
  targetListType: NodeType,
  checkedForItems: boolean | null | "preserve",
): boolean {
  const ordered = targetListType === schema.nodes.ordered_list;
  const listAttrs = ordered
    ? { order: enclosing.listNode.attrs.order ?? 1, spread: Boolean(enclosing.listNode.attrs.spread) }
    : { spread: Boolean(enclosing.listNode.attrs.spread) };

  let tr = view.state.tr;
  tr = tr.setNodeMarkup(enclosing.listPos, targetListType, listAttrs);
  let pos = enclosing.listPos + 1;
  for (let i = 0; i < enclosing.listNode.childCount; i++) {
    const item = enclosing.listNode.child(i);
    if (item.type.name === "list_item") {
      const checked = checkedForItems === "preserve" ? item.attrs.checked ?? null : checkedForItems;
      tr = tr.setNodeMarkup(pos, undefined, {
        ...item.attrs,
        listType: ordered ? "ordered" : "bullet",
        label: ordered ? `${i + (listAttrs.order ?? 1)}.` : "•",
        checked,
      });
    }
    pos += item.nodeSize;
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** 标题等块无法直接被 list_item 首子节点容纳时，先规整为 paragraph 再包裹列表。 */
function wrapSelectionInList(view: EditorView, schema: Schema, listType: NodeType, makeTask: boolean): boolean {
  const itemType = schema.nodes.list_item;
  if (!itemType) return false;

  const tryWrap = (trIn?: Transaction) => {
    let out: Transaction | null = null;
    const baseState = trIn ? view.state.apply(trIn) : view.state;
    const ok = wrapInList(listType)(baseState, (t) => {
      out = t;
    });
    return ok && out ? (out as Transaction) : null;
  };

  let tr = tryWrap();
  if (!tr && schema.nodes.paragraph && view.state.selection.$from.parent.type.name === "heading") {
    let paraTr: Transaction | null = null;
    const ok = setBlockType(schema.nodes.paragraph)(view.state, (t) => {
      paraTr = t;
    });
    if (ok && paraTr) {
      const nextState = view.state.apply(paraTr);
      const wrapped = wrapInList(listType)(nextState, (t) => {
        paraTr = t;
      });
      if (wrapped && paraTr) tr = paraTr;
    }
  }
  if (!tr) return false;

  if (makeTask) {
    const targets: number[] = [];
    tr.doc.nodesBetween(tr.selection.from, tr.selection.to, (node, pos) => {
      if (node.type === itemType) {
        targets.push(pos);
        return false;
      }
      return true;
    });
    for (const pos of targets) {
      const node = tr.doc.nodeAt(pos);
      if (node) {
        tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: false });
      }
    }
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * 统一切换 / 转换 Milkdown 列表类型：
 * - 非列表 → 包裹为目标列表（任务列表自动设置 checked: false）；
 * - 同类型列表 → 提升回普通段落；
 * - 异类型列表 → 单事务平滑转换（无序 ↔ 有序 ↔ 任务），避免拆裂列表或生成 <ol> 内嵌套复选框。
 */
export function toggleMilkdownList(view: EditorView, schema: Schema, target: ListKind): boolean {
  diagLog("info", "milkdown.toggleList", `target=${target}`);
  const bulletType = schema.nodes.bullet_list;
  const orderedType = schema.nodes.ordered_list;
  const itemType = schema.nodes.list_item;
  if (!bulletType || !orderedType || !itemType) return false;

  const enclosing = findEnclosingList(view);
  if (!enclosing) {
    return wrapSelectionInList(view, schema, target === "ordered" ? orderedType : bulletType, target === "task");
  }

  const { from, to } = view.state.selection;
  const isOrdered = enclosing.listNode.type === orderedType;
  const targets = directSelectedItems(
    view.state.doc,
    enclosing.listPos,
    enclosing.listNode,
    from,
    to,
    enclosing.itemPos,
  );
  const hasTask = targets.some((pos) => view.state.doc.nodeAt(pos)?.attrs.checked != null);
  const allTask = targets.length > 0 && targets.every((pos) => view.state.doc.nodeAt(pos)?.attrs.checked != null);

  if (target === "ordered") {
    if (isOrdered) return liftListItem(itemType)(view.state, view.dispatch, view);
    return convertListContainer(view, schema, enclosing, orderedType, null);
  }

  if (target === "bullet") {
    if (!isOrdered && !hasTask) {
      return liftListItem(itemType)(view.state, view.dispatch, view);
    }
    if (isOrdered) {
      return convertListContainer(view, schema, enclosing, bulletType, null);
    }
    let tr = view.state.tr;
    for (const pos of targets) {
      const node = tr.doc.nodeAt(pos);
      if (node && node.attrs.checked != null) {
        tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: null });
      }
    }
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // target === "task"
  if (isOrdered) {
    return convertListContainer(view, schema, enclosing, bulletType, false);
  }
  if (allTask) {
    return liftListItem(itemType)(view.state, view.dispatch, view);
  }
  let tr = view.state.tr;
  for (const pos of targets) {
    const node = tr.doc.nodeAt(pos);
    if (node && node.attrs.checked == null) {
      tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: false });
    }
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** 菜单/命令显式设置当前列表项任务完成状态；若在有序列表或普通段落中则自动规整为任务列表。 */
export function setMilkdownTaskStatus(view: EditorView, schema: Schema, done: boolean): boolean {
  const bulletType = schema.nodes.bullet_list;
  const itemType = schema.nodes.list_item;
  if (!bulletType || !itemType) return false;

  const enclosing = findEnclosingList(view);
  if (!enclosing) {
    if (!wrapSelectionInList(view, schema, bulletType, true)) return false;
    const after = findEnclosingList(view);
    if (!after) return true;
    if (done) {
      view.dispatch(view.state.tr.setNodeMarkup(after.itemPos, undefined, { ...after.itemNode.attrs, checked: true }));
    }
    return true;
  }

  if (enclosing.listNode.type === schema.nodes.ordered_list) {
    convertListContainer(view, schema, enclosing, bulletType, done);
    return true;
  }

  const { from, to } = view.state.selection;
  const targets = directSelectedItems(
    view.state.doc,
    enclosing.listPos,
    enclosing.listNode,
    from,
    to,
    enclosing.itemPos,
  );
  let tr = view.state.tr;
  for (const pos of targets) {
    const node = tr.doc.nodeAt(pos);
    if (node) {
      tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: done });
    }
  }
  view.dispatch(tr);
  return true;
}

/** 提升空列表项；若空壳项带有嵌套子列表，提升后清理空壳段落保留子项。 */
function liftEmptyListItem(view: EditorView, schema: Schema): boolean {
  const itemType = schema.nodes.list_item;
  if (!itemType) return false;
  let tr: Transaction | null = null;
  const ok = liftListItem(itemType)(view.state, (t) => {
    tr = t;
  });
  if (!ok || !tr) return false;
  let out: Transaction = tr;
  const $p = out.selection.$from;
  let caret = out.selection.from;
  if ($p.parent.isTextblock && $p.parent.content.size === 0 && $p.depth >= 1) {
    const parentName = $p.node($p.depth - 1).type.name;
    // 顶层空壳带子列表：提升后若仅留一个空段落在子列表前，清掉空壳让子列表就位
    const next = $p.index($p.depth - 1) + 1 < $p.node($p.depth - 1).childCount
      ? $p.node($p.depth - 1).child($p.index($p.depth - 1) + 1)
      : null;
    if (
      parentName !== "list_item" &&
      next &&
      (next.type.name === "bullet_list" || next.type.name === "ordered_list")
    ) {
      const pos = $p.before($p.depth);
      out = out.delete(pos, pos + $p.parent.nodeSize);
      caret = pos;
    }
  }
  if (out.doc.content.size === 0) {
    out = out.insert(0, schema.nodes.paragraph.create());
  }
  view.dispatch(out.setSelection(TextSelection.near(out.doc.resolve(Math.min(caret, out.doc.content.size)), 1)).scrollIntoView());
  return true;
}

/**
 * 列表键盘行为插件（需先于 commonmark 注册）：
 * - 空列表项 Enter / 行首 Backspace：嵌套则提升一级，顶层则平滑退回普通段落；
 * - 任务项 Enter 拆分：新建任务项默认未勾选（checked: false），不继承已完成打勾状态。
 */
export const listBehaviorPlugin = $prose(
  () =>
    new Plugin({
      props: {
        handleKeyDown: (view, event) => {
          if (event.isComposing || event.keyCode === 229) return false;
          if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
          if (event.key !== "Enter" && event.key !== "Backspace") return false;

          const { selection, schema } = view.state;
          if (!selection.empty) return false;
          const { $from } = selection;
          if ($from.depth < 2 || $from.parent.type.name !== "paragraph") return false;

          const itemNode = $from.node($from.depth - 1);
          if (itemNode.type.name !== "list_item") return false;

          const isFirstChildOfItem = $from.index($from.depth - 1) === 0;
          const isEmptyPara = $from.parent.content.size === 0;

          if (event.key === "Backspace") {
            if (!isFirstChildOfItem || $from.parentOffset !== 0 || !isEmptyPara) return false;
            return liftEmptyListItem(view, schema);
          }

          // Enter: 空列表项提升一级 / 退出列表；任务项回车新建未勾选子项
          const itemType = schema.nodes.list_item;
          if (!itemType) return false;

          if (isEmptyPara && $from.indexAfter($from.depth - 1) === itemNode.childCount) {
            return liftEmptyListItem(view, schema);
          }

          if (itemNode.attrs.checked != null) {
            const atStart = $from.parentOffset === 0 && isFirstChildOfItem;
            let splitTr: Transaction | null = null;
            const ok = splitListItem(itemType)(view.state, (t) => {
              splitTr = t;
            });
            if (!ok || !splitTr) return false;
            let tr: Transaction = splitTr;
            const itemPos = $from.before($from.depth - 1);
            const firstItem = tr.doc.nodeAt(itemPos);
            if (firstItem && firstItem.type === itemType) {
              const secondPos = itemPos + firstItem.nodeSize;
              const secondItem = tr.doc.nodeAt(secondPos);
              if (atStart) {
                // 在行首按 Enter：保留原项文本与勾选态（移到下方），新生成的上方空项设为未勾选
                tr = tr.setNodeMarkup(itemPos, undefined, { ...firstItem.attrs, checked: false });
              } else if (secondItem && secondItem.type === itemType && secondItem.attrs.checked !== false) {
                tr = tr.setNodeMarkup(secondPos, undefined, { ...secondItem.attrs, checked: false });
              }
            }
            view.dispatch(tr.scrollIntoView());
            return true;
          }

          return false;
        },
      },
    }),
);
