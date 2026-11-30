import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { browserStorage, type FilterStorage } from "../../backlog-filter.ts";
import { cn } from "@/lib/utils";
import { Button } from "./Button.tsx";
import { focusRing } from "./focus.ts";
import { SectionHeader } from "./SectionHeader.tsx";

const MIN_WIDTH = 440;
const MAX_WIDTH = 720;
const WIDTH_KEY = "detail-panel-width:v1";
/** How far one arrow key press on the resize handle moves it. */
const KEY_STEP = 16;

const clamp = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));

/** The panel's width remembered on this machine, or 440px when none can be read. Always 440–720px. */
export function restoreWidth(storage: FilterStorage): number {
  try {
    const saved = Number(storage.getItem(WIDTH_KEY));
    return saved ? clamp(saved) : MIN_WIDTH;
  } catch {
    return MIN_WIDTH;
  }
}

/** Remembers the panel's width on this machine, kept to 440–720px; storage errors are ignored. */
export function rememberWidth(storage: FilterStorage, width: number): void {
  try {
    storage.setItem(WIDTH_KEY, String(clamp(width)));
  } catch {
    // Storage blocked or full: the width just isn't remembered.
  }
}

/** A dialog, alert dialog or floating panel (a dropdown, a select's list, a tooltip). Each handles its own Escape. */
const LAYER = '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper]';
const layerAbove = (panel: HTMLElement) => [...document.querySelectorAll(LAYER)].some(layer => layer !== panel);
const isTextEntry = (target: EventTarget | null) =>
  target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');

/**
 * The one Detail panel (ADR 0013) for a Work Item. Docked on the right of its list and
 * non-modal: nothing traps focus or covers the list, which stays scrollable, selectable and live beside it. Below about
 * 1100px it overlays the right of the page in place of docking. Its width can be dragged, or moved with the arrow keys on
 * its handle, between 440 and 720px, and is remembered per viewer.
 *
 * Its role and accessible name come from its user, since the flow tests find each by them: a Work Item's is a `dialog`
 * named by its title; a `complementary` region is named by `label`.
 *
 * Escape and the close button close it, then hand focus back to the row that opened it: the last thing focused outside
 * it, or `returnFocus` when the user knows better (a strip that may have been drawn again). An Escape aimed at a layer
 * above it (a dialog or a dropdown) or typed into a text field is left to that layer or field. The panel never closes
 * itself or changes what it shows: live updates re-render its contents and nothing else.
 *
 * With `autoFocus`, opening it moves focus onto the panel, as a dialog's opening does, so the keyboard carries on from
 * there; it still traps nothing, and Tab leaves it as from any other part of the page.
 */
export function DetailPanel({
  id,
  role,
  label,
  identity,
  title,
  status,
  actions,
  children,
  onClose,
  onEscape,
  returnFocus,
  autoFocus = false,
  storage = browserStorage,
}: {
  /** For a row that opens it to name it in `aria-controls`. */
  id?: string;
  role: "dialog" | "complementary";
  /** The accessible name. Without it, the panel is named by its title. */
  label?: string;
  /** The line above the title that says where the item is, such as "Pipeline › Bucket". */
  identity?: ReactNode;
  title: ReactNode;
  /** The item's status lamp and word, such as a `StatusPill`. */
  status?: ReactNode;
  /** The item's actions, each with any disabled reason as text beside it (`ActionWithReason`). */
  actions?: ReactNode;
  /** The body: `DetailSection`s, a pending Approval or Question first and the Transcript last. */
  children: ReactNode;
  onClose: () => void;
  /**
   * Heard first on an Escape that would close the panel. It answers true when the screen took it itself, such as to
   * close an inline confirmation in the panel, and the panel then stays open.
   */
  onEscape?: () => boolean;
  returnFocus?: () => void;
  /** Moves focus onto the panel when it opens, for a panel whose rows can't be tabbed to (a Work Item's strips). */
  autoFocus?: boolean;
  /** Where the width is remembered: the browser's storage, or a test's. */
  storage?: FilterStorage;
}) {
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState(() => restoreWidth(storage));
  // The effects below read these through refs, so they're added once and never see a stale callback.
  const escape = useRef(onEscape);
  escape.current = onEscape;
  const close = useRef(() => {});
  close.current = () => {
    onClose();
    if (returnFocus) returnFocus();
    else if (opener.current?.isConnected) opener.current.focus();
  };

  useEffect(() => {
    const remember = (el: Element | null) => {
      if (el instanceof HTMLElement && el !== document.body && !panel.current?.contains(el) && !el.closest(LAYER)) opener.current = el;
    };
    remember(document.activeElement);
    if (autoFocus) panel.current?.focus({ preventScroll: true });
    const onFocusIn = (e: FocusEvent) => remember(e.target as Element | null);
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTextEntry(e.target) || !panel.current || layerAbove(panel.current)) return;
      if (escape.current?.()) return;
      close.current();
    };
    document.addEventListener("focusin", onFocusIn);
    // Heard on the way down, before a layer above closes itself on the same Escape and is gone by the time it bubbles.
    window.addEventListener("keydown", onEscape, { capture: true });
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("keydown", onEscape, { capture: true });
    };
    // Focused on opening only, never again as it re-renders.
  }, []);

  function resize(next: number) {
    const w = clamp(next);
    setWidth(w);
    return w;
  }

  function startDrag(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startWidth = width;
    let latest = startWidth;
    handle.setPointerCapture(e.pointerId);
    // The handle is on the panel's left edge, so dragging left widens it.
    const move = (m: PointerEvent) => void (latest = resize(startWidth + startX - m.clientX));
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      rememberWidth(storage, latest);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  function resizeByKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    const next = { ArrowLeft: width + KEY_STEP, ArrowRight: width - KEY_STEP, Home: MIN_WIDTH, End: MAX_WIDTH }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    rememberWidth(storage, resize(next));
  }

  return (
    <section
      ref={panel}
      id={id}
      role={role}
      {...(label ? { "aria-label": label } : { "aria-labelledby": titleId })}
      data-slot="ds-detail-panel"
      tabIndex={autoFocus ? -1 : undefined}
      style={{ width }}
      className={cn(
        "relative flex h-full max-w-[calc(100vw-var(--detail-panel-gutter))] shrink-0 flex-col border-l border-(--border-subtle) bg-(--surface-raised) text-(length:--type-body) text-(--text)",
        // Too narrow to dock beside its list: it overlays the right of the page instead.
        "max-[1100px]:fixed max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-40 max-[1100px]:shadow-[-8px_0_24px_rgb(0_0_0/0.5)]",
      )}
    >
      <div
        role="separator"
        aria-label="Resize panel"
        aria-orientation="vertical"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={startDrag}
        onKeyDown={resizeByKey}
        className={cn(
          "absolute inset-y-0 left-0 z-10 w-(--resize-handle-width) -translate-x-1/2 cursor-col-resize touch-none",
          "after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-transparent hover:after:bg-(--border-strong) focus-visible:after:bg-(--focus-ring)",
          focusRing,
        )}
      />
      <header className="space-y-(--gap) border-b border-(--border-subtle) p-(--pad-panel)">
        <div className="flex items-start gap-(--gap)">
          <div className="min-w-0 flex-1 space-y-(--gap-tight)">
            {identity && <div className="truncate font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-muted)">{identity}</div>}
            <h2 id={titleId} className="text-(length:--type-title) leading-snug font-semibold text-(--text)">
              {title}
            </h2>
            {status && <div className="flex flex-wrap items-center gap-(--gap)">{status}</div>}
          </div>
          <Button variant="ghost" size="small" aria-label="Close" onClick={() => close.current()}>
            <span aria-hidden>✕</span>
          </Button>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-(--gap)">{actions}</div>}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </section>
  );
}

/**
 * One titled section of a Detail panel's body: a region named by its title, under a `SectionHeader` with any count,
 * status lamp, hint and actions.
 */
export function DetailSection({
  title,
  count,
  status,
  hint,
  actions,
  children,
  className,
}: {
  title: string;
  count?: number;
  status?: Parameters<typeof SectionHeader>[0]["status"];
  /** A short note beside the title, such as "2 Closed". */
  hint?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={cn("border-b border-(--border-subtle) last:border-b-0", className)}>
      <SectionHeader level={3} title={title} count={count} status={status} hint={hint} actions={actions} className="px-(--pad-panel)" />
      <div className="p-(--pad-panel)">{children}</div>
    </section>
  );
}
