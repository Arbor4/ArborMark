/**
 * 工作区文件树数据结构、不可变更新工具与目录清单缓存（含悬停预取）。
 */
import { fs, pathUtil, type FsEntry } from "@/bridge/fs";
import { useUi } from "@/stores/ui";

export interface TreeNode {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  mtime: number;
  children: TreeNode[] | null; // null = 未加载
  loading?: boolean; // 占位行：冷目录枚举中
}

export interface MoveResult {
  moved: number;
  errors: string[];
  renamed: string[];
}

export function toNode(entry: FsEntry): TreeNode {
  return {
    path: entry.path,
    name: entry.name,
    isDir: entry.isDir,
    size: entry.size,
    mtime: entry.mtime,
    children: entry.isDir ? null : [],
  };
}

export function sortNodes(nodes: TreeNode[]): TreeNode[] {
  return [...nodes].sort((a, b) =>
    a.isDir === b.isDir ? a.name.localeCompare(b.name, "zh") : a.isDir ? -1 : 1,
  );
}

/** 不可变地更新树中某个节点。 */
export function updateNode(
  nodes: TreeNode[],
  path: string,
  fn: (node: TreeNode) => TreeNode,
): TreeNode[] {
  return nodes.map((node) => {
    if (node.path === path) return fn(node);
    if (node.children && pathUtil.isUnder(path, node.path)) {
      return { ...node, children: updateNode(node.children, path, fn) };
    }
    return node;
  });
}

export function removeNode(nodes: TreeNode[], path: string): TreeNode[] {
  return nodes
    .filter((node) => node.path !== path)
    .map((node) =>
      node.children && pathUtil.isUnder(path, node.path)
        ? { ...node, children: removeNode(node.children, path) }
        : node,
    );
}

/** 可见节点平铺序列（Shift 连选用）。 */
export function flattenVisible(tree: TreeNode[], expanded: Set<string>): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.loading) continue; // 占位行不参与扁平序列
      out.push(node);
      if (node.isDir && expanded.has(node.path) && node.children) walk(node.children);
    }
  };
  walk(tree);
  return out;
}

/** 全树查找节点（不受展开状态限制），供展开时按需加载子目录。 */
export function findNode(nodes: TreeNode[], path: string): TreeNode | null {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.isDir && n.children && pathUtil.isUnder(path, n.path)) {
      const found = findNode(n.children, path);
      if (found) return found;
    }
  }
  return null;
}

/**
 * 目录清单缓存：hover 预取与展开点击共用，冷目录只枚举一次。
 * 全量失效点在 refresh/openFolder（所有变更操作最终都走 refresh）。
 */
const dirCache = new Map<string, TreeNode[]>();
const dirInflight = new Map<string, Promise<TreeNode[]>>();
let dirCacheVersion = 0;

export function invalidateDirCache() {
  dirCacheVersion++;
  dirCache.clear();
  dirInflight.clear();
}

export function getCachedDir(path: string): TreeNode[] | undefined {
  return dirCache.get(path);
}

export async function loadDir(path: string): Promise<TreeNode[]> {
  const hit = dirCache.get(path);
  if (hit) return hit;
  const cacheVer = dirCacheVersion;
  let p = dirInflight.get(path);
  if (!p) {
    const showHidden = useUi.getState().prefs.showHiddenFiles === true;
    p = fs
      .readDir(path)
      .then((entries) => {
        const visible = showHidden ? entries : entries.filter((e) => !e.name.startsWith("."));
        const nodes = sortNodes(visible.map(toNode));
        if (cacheVer === dirCacheVersion) {
          dirCache.set(path, nodes);
        }
        return nodes;
      })
      .finally(() => {
        dirInflight.delete(path);
      });
    dirInflight.set(path, p);
  }
  return p;
}

/** 悬停预取目录内容：点击展开时数据已就绪，消除冷目录的"点了没反应"。 */
export function prefetchDir(path: string): void {
  void loadDir(path).catch(() => {});
}

/** 首层不自动展开的重目录（展开时再按需加载，避免首屏/刷新卡顿）。 */
export const HEAVY_DIRS = new Set([
  "node_modules",
  "dist",
  "target",
  "build",
  "out",
  "release",
  ".git",
  ".toolchain",
  ".next",
]);
