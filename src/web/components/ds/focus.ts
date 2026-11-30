/**
 * The one focus ring every design-system component draws: the neutral `--focus-ring`, never amber or a status colour
 * (ADR 0011). index.css draws the same ring in the base layer for anything without its own; this one sits above it.
 */
export const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)";
