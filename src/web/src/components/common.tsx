import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useUi } from "@/stores/ui";
import { useLang } from "@/bridge/i18n";
import { CheckCircle2, AlertTriangle, Info, XCircle, X, ChevronRight } from "lucide-react";

/* ── Tooltip：轻量提示，hover 400ms 后出现 ─────────────────────────────────── */

export function Tooltip({
  label,
  children,
  side = "bottom",
}: {
  label: string;
  children: ReactNode;
  side?: "bottom" | "right" | "top";
}) {
  const [show, setShow] = useState(false);
  const [pos, setPos] = useState({ x: -9999, y: -9999 });
  const ref = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const enter = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setShow(true);
    }, 320);
  };
  const leave = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setShow(false);
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  useLayoutEffect(() => {
    if (!show) return;
    const trigger = ref.current;
    const tip = tipRef.current;
    if (!trigger || !tip) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tipW = tip.offsetWidth;
    const tipH = tip.offsetHeight;
    const margin = 8;

    let s = side;
    if (s === "top" && rect.top - tipH - 8 < margin) s = "bottom";
    else if (s === "bottom" && rect.bottom + tipH + 8 > vh - margin) s = "top";
    else if (s === "right" && rect.right + tipW + 8 > vw - margin) s = "bottom";

    const rawX = s === "right" ? rect.right + 8 : rect.left + (rect.width - tipW) / 2;
    const rawY = s === "right"
      ? rect.top + (rect.height - tipH) / 2
      : s === "top"
        ? rect.top - tipH - 8
        : rect.bottom + 8;

    setPos({
      x: Math.max(margin, Math.min(rawX, vw - tipW - margin)),
      y: Math.max(margin, Math.min(rawY, vh - tipH - margin)),
    });
  }, [show, side, label]);

  useEffect(() => {
    if (!show) return;
    const hide = () => setShow(false);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, [show]);

  return (
    <span ref={ref} onMouseEnter={enter} onMouseLeave={leave} onMouseDown={leave} className="inline-flex">
      {children}
      {show &&
        createPortal(
          <span
            ref={tipRef}
            className="am-pop-in pointer-events-none fixed z-[9999] whitespace-nowrap rounded-md border border-line bg-elevated px-2.5 py-1 text-[11.5px] text-ink shadow-menu"
            style={{ left: pos.x, top: pos.y }}
          >
            {label}
          </span>,
          document.body,
        )}
    </span>
  );
}

/* ── 上下文菜单 ───────────────────────────────────────────────────────────── */

export interface MenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  children?: MenuItem[];
  run?: () => void;
}

interface SubMenuAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function sameAnchor(a: SubMenuAnchor | null, b: SubMenuAnchor | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

function ContextMenuPanel({
  items,
  grid,
  point,
  anchorRect,
  depth,
  openPath,
  setOpenAt,
  cancelClose,
  scheduleCloseAt,
  onClose,
}: {
  items: MenuItem[];
  grid?: MenuItem[];
  point?: { x: number; y: number };
  anchorRect?: SubMenuAnchor;
  depth: number;
  openPath: string[];
  setOpenAt: (depth: number, id: string) => void;
  cancelClose: () => void;
  scheduleCloseAt: (depth: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight?: number }>({
    left: point?.x ?? (anchorRect ? anchorRect.right - 4 : 0),
    top: point?.y ?? (anchorRect ? anchorRect.top - 4 : 0),
  });
  const [scrollTick, setScrollTick] = useState(0);
  const [subAnchor, setSubAnchor] = useState<SubMenuAnchor | null>(null);

  const openId = openPath[depth] ?? null;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const width = el.offsetWidth || 210;
    const naturalHeight = Math.max(el.scrollHeight + 2, 40);

    let left: number;
    let top: number;
    if (point) {
      left = Math.max(4, Math.min(point.x, vw - width - margin));
      top = Math.max(4, Math.min(point.y, vh - naturalHeight - margin));
    } else if (anchorRect) {
      left = anchorRect.right - 4;
      if (left + width > vw - margin) {
        left = Math.max(margin, anchorRect.left - width + 4);
      }
      top = anchorRect.top - 4;
      if (top + naturalHeight > vh - margin) {
        top = Math.max(margin, vh - naturalHeight - margin);
      }
    } else {
      return;
    }

    const maxHeight = Math.max(120, vh - top - margin);
    setPos((prev) =>
      prev.left === left && prev.top === top && prev.maxHeight === maxHeight
        ? prev
        : { left, top, maxHeight },
    );
  }, [point?.x, point?.y, anchorRect?.left, anchorRect?.top, anchorRect?.right, anchorRect?.bottom, items, grid]);

  useLayoutEffect(() => {
    if (!openId) {
      setSubAnchor((prev) => (prev === null ? prev : null));
      return;
    }
    const rowEl = rowRefs.current[openId];
    if (!rowEl) {
      setSubAnchor((prev) => (prev === null ? prev : null));
      return;
    }
    const r = rowEl.getBoundingClientRect();
    const next: SubMenuAnchor = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    setSubAnchor((prev) => (sameAnchor(prev, next) ? prev : next));
  }, [openId, pos, scrollTick]);

  const rowCls = (item: MenuItem, active: boolean) =>
    `flex w-full items-center gap-2.5 rounded-md px-2.5 py-[5px] text-left text-[12.5px] transition-colors ${
      item.disabled
        ? "cursor-default text-ink-muted opacity-50"
        : item.danger
          ? "text-danger hover:bg-danger/10"
          : active
            ? "bg-hover text-ink"
            : "text-ink hover:bg-hover"
    }`;

  const activeSub = openId ? items.find((item) => item.id === openId && !item.disabled && item.children?.length) : undefined;

  return createPortal(
    <>
      <div
        ref={ref}
        role="menu"
        data-am-context-menu="true"
        className="am-pop-in fixed z-[9000] w-max min-w-[210px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-line bg-elevated p-1 shadow-menu"
        style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight ?? "calc(100vh - 16px)" }}
        onMouseEnter={cancelClose}
        onScroll={() => setScrollTick((n) => n + 1)}
        onContextMenu={(e) => e.preventDefault()}
      >
        {grid && grid.length > 0 && (
          <>
            <div className="grid grid-cols-6 gap-0.5 p-1" onMouseEnter={() => scheduleCloseAt(depth)}>
              {grid.map((g) => (
                <Tooltip key={g.id} label={g.shortcut ? `${g.label}  ${g.shortcut}` : g.label} side="top">
                  <button
                    role="menuitem"
                    aria-label={g.shortcut ? `${g.label} ${g.shortcut}` : g.label}
                    disabled={g.disabled}
                    onClick={() => { if (g.disabled) return; onClose(); g.run?.(); }}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
                  >
                    {g.icon}
                  </button>
                </Tooltip>
              ))}
            </div>
            <div className="mx-2 my-1 h-px bg-line" />
          </>
        )}
        {items.map((item) => {
          if (item.separator) return <div key={item.id} className="mx-2 my-1 h-px bg-line" />;
          const hasChildren = Boolean(item.children?.length);
          const isOpen = hasChildren && !item.disabled && openId === item.id;
          if (hasChildren) {
            return (
              <div
                key={item.id}
                ref={(el) => {
                  rowRefs.current[item.id] = el;
                }}
              >
                <button
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={isOpen}
                  disabled={item.disabled}
                  className={rowCls(item, isOpen)}
                  onMouseEnter={() => {
                    if (item.disabled) {
                      scheduleCloseAt(depth);
                      return;
                    }
                    cancelClose();
                    setOpenAt(depth, item.id);
                  }}
                  onClick={() => {
                    if (item.disabled) return;
                    cancelClose();
                    setOpenAt(depth, item.id);
                  }}
                >
                  <span className="flex w-4 justify-center opacity-75">{item.icon}</span>
                  <span className="flex-1">{item.label}</span>
                  <ChevronRight size={12} className="opacity-60" />
                </button>
              </div>
            );
          }
          return (
            <button
              key={item.id}
              role="menuitem"
              title={item.shortcut ? `${item.label}  ${item.shortcut}` : item.label}
              disabled={item.disabled}
              className={rowCls(item, false)}
              onMouseEnter={() => scheduleCloseAt(depth)}
              onClick={() => {
                if (item.disabled) return;
                onClose();
                item.run?.();
              }}
            >
              <span className="flex w-4 justify-center opacity-75">{item.icon}</span>
              <span className="flex-1">{item.label}</span>
              {item.shortcut && <span className="ml-3 font-mono text-[10.5px] text-ink-muted">{item.shortcut}</span>}
            </button>
          );
        })}
      </div>
      {activeSub?.children && subAnchor && (
        <ContextMenuPanel
          items={activeSub.children}
          anchorRect={subAnchor}
          depth={depth + 1}
          openPath={openPath}
          setOpenAt={setOpenAt}
          cancelClose={cancelClose}
          scheduleCloseAt={scheduleCloseAt}
          onClose={onClose}
        />
      )}
    </>,
    document.body,
  );
}

export function ContextMenu({
  x,
  y,
  items,
  grid,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  grid?: MenuItem[];
  onClose: () => void;
}) {
  const [openPath, setOpenPath] = useState<string[]>([]);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const setOpenAt = useCallback((depth: number, id: string) => {
    setOpenPath((prev) => {
      if (prev[depth] === id && prev.length === depth + 1) return prev;
      const next = prev.slice(0, depth);
      next[depth] = id;
      return next;
    });
  }, []);

  const scheduleCloseAt = useCallback((depth: number) => {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      setOpenPath((prev) => (prev.length > depth ? prev.slice(0, depth) : prev));
    }, 90);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  useEffect(() => {
    setOpenPath([]);
  }, [x, y]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.('[data-am-context-menu="true"]')) onClose();
    };
    const onScroll = (e: Event) => {
      const target = e.target as Element | null;
      if (target?.closest?.('[data-am-context-menu="true"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <ContextMenuPanel
      items={items}
      grid={grid}
      point={{ x, y }}
      depth={0}
      openPath={openPath}
      setOpenAt={setOpenAt}
      cancelClose={cancelClose}
      scheduleCloseAt={scheduleCloseAt}
      onClose={onClose}
    />
  );
}

/* ── 模态框 ───────────────────────────────────────────────────────────────── */

export function Modal({
  open,
  onClose,
  children,
  width = 560,
  labelledBy,
  align = "center",
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  labelledBy?: string;
  align?: "center" | "top";
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className={`am-fade-in fixed inset-0 z-[8000] flex justify-center bg-black/40 p-6 backdrop-blur-[2px] ${
        align === "top" ? "items-start pt-[10vh]" : "items-center"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        className="am-pop-in am-glass max-h-[86vh] w-full overflow-hidden rounded-2xl border border-line-strong bg-elevated shadow-modal"
        style={{ maxWidth: width }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/* ── Toast 通知 ───────────────────────────────────────────────────────────── */

const TOAST_ICONS = {
  info: <Info size={15} className="text-info" />,
  success: <CheckCircle2 size={15} className="text-ok" />,
  warning: <AlertTriangle size={15} className="text-warn" />,
  danger: <XCircle size={15} className="text-danger" />,
};

export function Toasts() {
  const { t: tr } = useLang();
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  return createPortal(
    <div className="am-no-print pointer-events-none fixed bottom-16 left-1/2 z-[9500] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className="am-toast-in am-glass pointer-events-auto flex items-center gap-2.5 rounded-lg border border-line bg-elevated px-3.5 py-2 text-[12.5px] text-ink shadow-menu"
        >
          {TOAST_ICONS[t.kind]}
          <span>{t.message}</span>
          {t.action && (
            <button
              className="ml-1 rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent-soft"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            aria-label={tr("关闭通知")}
            className="ml-0.5 rounded p-0.5 text-ink-muted hover:bg-hover hover:text-ink"
            onClick={() => dismiss(t.id)}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/* ── 主题适配确认弹窗 ───────────────────────────────────────────────────────── */

export function ConfirmDialog() {
  const dlg = useUi((s) => s.confirmDialog);
  const resolveConfirm = useUi((s) => s.resolveConfirm);
  const { t } = useLang();

  return (
    <Modal open={!!dlg} onClose={() => resolveConfirm(false)} width={420} labelledBy="am-confirm-title">
      {dlg && (
        <div className="p-5">
          <div className="flex items-start gap-3">
            <span className={`mt-0.5 shrink-0 ${dlg.danger ? "text-danger" : "text-accent"}`}>
              {dlg.danger ? <AlertTriangle size={18} /> : <Info size={18} />}
            </span>
            <div className="min-w-0 flex-1">
              <h3 id="am-confirm-title" className="text-[14px] font-semibold text-ink">
                {dlg.title || t("确认")}
              </h3>
              <p className="mt-2 max-h-[45vh] overflow-y-auto whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink-secondary">
                {dlg.message}
              </p>
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => resolveConfirm(false)}
              className="h-7 rounded-md border border-line px-3 text-[12px] text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
            >
              {dlg.cancelText || t("取消")}
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => resolveConfirm(true)}
              className={`h-7 rounded-md px-3 text-[12px] font-medium text-on-accent transition-colors ${
                dlg.danger ? "bg-danger hover:opacity-90" : "bg-accent hover:bg-accent-hover"
              }`}
            >
              {dlg.confirmText || t("确定")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/* ── 空状态 ───────────────────────────────────────────────────────────────── */

export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <span className="mb-1 text-ink-muted opacity-60">{icon}</span>
      <p className="text-[13px] font-medium text-ink-secondary">{title}</p>
      {hint && <p className="max-w-[220px] text-[11.5px] leading-relaxed text-ink-muted">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/* ── 开关 ─────────────────────────────────────────────────────────────────── */

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`relative h-[20px] w-[36px] shrink-0 rounded-full transition-[background-color] duration-150 ${
        disabled ? "cursor-not-allowed opacity-45" : ""
      } ${
        checked ? "bg-accent" : "bg-line-strong"
      }`}
    >
      <span
        className={`absolute left-[2px] top-[2px] h-4 w-4 rounded-full shadow-sm transition-transform duration-150 ${
          checked ? "translate-x-4 bg-on-accent" : "translate-x-0 bg-white"
        }`}
      />
    </button>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
}) {
  return (
    <button
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-[4px] border transition-colors duration-150 ${
        checked ? "border-accent bg-accent text-on-accent" : "border-line-strong bg-field text-transparent hover:border-accent"
      }`}
    >
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 6L9 17l-5-5" />
      </svg>
    </button>
  );
}