import type { CSSProperties } from "react";
import type { RunStatus } from "../../../server/board.ts";
import { cn } from "@/lib/utils";

/**
 * Every status the design system draws: ADR 0015's table (docs/design/README.md, "Status colours"). Each has its role,
 * its lamp and its word, so colour is never the only signal.
 */
export type Status =
  | `run:${RunStatus}`
  | "bucket:enabled"
  | "bucket:disabled"
  | "allowlist:waiting"
  | `connection:${ConnectionStatus}`;

/** A Claude or Tracker Connection's condition, or "unchecked" before the board has called it. */
type ConnectionStatus = "connected" | "signed-out" | "refused" | "unchecked";

/** How a status's lamp shows: a steady or pulsing dot, or, for a status with no lamp, a square swatch. */
type LampKind = "steady" | "pulsing" | "none";

export const STATUS: Record<Status, { word: string; role: string; lamp: LampKind }> = {
  "run:queued": { word: "waiting", role: "--status-run-waiting", lamp: "steady" },
  "run:running": { word: "running", role: "--status-run-running", lamp: "pulsing" },
  "run:awaiting_approval": { word: "awaiting approval", role: "--status-run-awaiting-approval", lamp: "pulsing" },
  "run:awaiting_answer": { word: "awaiting answer", role: "--status-run-awaiting-answer", lamp: "pulsing" },
  "run:finished": { word: "finished", role: "--status-run-finished", lamp: "steady" },
  "run:failed": { word: "failed", role: "--status-run-failed", lamp: "steady" },
  "run:interrupted": { word: "interrupted", role: "--status-run-interrupted", lamp: "steady" },
  "run:stopped": { word: "stopped", role: "--status-run-stopped", lamp: "steady" },
  "bucket:enabled": { word: "Enabled", role: "--status-bucket-enabled", lamp: "none" },
  "bucket:disabled": { word: "Disabled", role: "--status-bucket-disabled", lamp: "none" },
  "allowlist:waiting": { word: "Allowlist waiting for review", role: "--status-allowlist-waiting", lamp: "pulsing" },
  "connection:connected": { word: "Connected", role: "--status-connection-connected", lamp: "steady" },
  "connection:signed-out": { word: "Signed out", role: "--status-connection-signed-out", lamp: "pulsing" },
  "connection:refused": { word: "Refused", role: "--status-connection-refused", lamp: "pulsing" },
  "connection:unchecked": { word: "Not checked", role: "--status-connection-unchecked", lamp: "steady" },
};

/** Statuses whose colour is too dim to read as text; their word is drawn in the muted text colour instead. */
const DIM: ReadonlySet<Status> = new Set([
  "run:queued",
  "bucket:enabled",
  "bucket:disabled",
  "connection:unchecked",
]);

/**
 * A status's lamp. Beside its word it's decorative and hidden from assistive technology. On its own, pass `label`
 * (`true` for the status's word, or the screen's own words) and it becomes an image named by it.
 */
export function Lamp({ status, label, className }: { status: Status; label?: true | string; className?: string }) {
  const s = STATUS[status];
  const colour = `var(${s.role})`;
  const style: CSSProperties =
    status === "bucket:disabled"
      ? { background: `repeating-linear-gradient(135deg, ${colour} 0 2px, transparent 2px 4px)`, boxShadow: `inset 0 0 0 1px ${colour}` }
      : { background: colour };
  const name = label === true ? s.word : label;
  return (
    <span
      {...(name ? { role: "img", "aria-label": name } : { "aria-hidden": true })}
      data-lamp={s.lamp}
      className={cn(
        "inline-block shrink-0",
        s.lamp === "none" ? "size-(--lamp-size) rounded-(--corner-tag)" : "size-(--lamp-size) rounded-(--corner-lamp)",
        s.lamp === "pulsing" && "animate-lamp",
        className,
      )}
      style={style}
    />
  );
}

/**
 * A status as a pill: its lamp and its word, in the status's colour. `label` puts it in the screen's own words, such as
 * "Allowlist to review"; the colour and lamp still come from `status`.
 */
export function StatusPill({ status, label, className }: { status: Status; label?: string; className?: string }) {
  const s = STATUS[status];
  return (
    <span
      className={cn(
        "inline-flex h-(--pill-height) shrink-0 items-center gap-(--gap-tight) rounded-(--corner-pill) border border-(--border-subtle) px-(--gap) text-(length:--type-label) leading-none font-semibold whitespace-nowrap",
        className,
      )}
      style={{ color: DIM.has(status) ? "var(--text-muted)" : `var(${s.role})` }}
    >
      <Lamp status={status} />
      {label ?? s.word}
    </span>
  );
}
