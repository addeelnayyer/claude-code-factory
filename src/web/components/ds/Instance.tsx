import { useEffect } from "react";
import { cn } from "@/lib/utils";

/** How many Instance hues tokens.css holds (`--instance-hue-0` to `--instance-hue-7`). */
const HUES = 8;

/**
 * Which of the Instance hues an Instance name gets (ADR 0014), or null with no name, which stays neutral. The top bits of
 * the name's 32-bit FNV-1a hash, so the same name always gets the same hue, across restarts and on every machine.
 */
export function instanceHue(name: string | null): number | null {
  if (!name) return null;
  let hash = 0x811c9dc5;
  for (const c of name) hash = Math.imul(hash ^ c.codePointAt(0)!, 0x01000193) >>> 0;
  return hash >>> (32 - Math.log2(HUES));
}

/**
 * Colours the page from the Instance name: `data-instance-hue` on <html> sets the `--instance-*` roles, and the
 * `theme-color` meta follows `--instance-chrome`, so a PWA's window chrome matches. With no name, both stay neutral.
 */
export function useInstanceIdentity(name: string | null) {
  useEffect(() => {
    const root = document.documentElement;
    const hue = instanceHue(name);
    if (hue === null) delete root.dataset.instanceHue;
    else root.dataset.instanceHue = String(hue);
    // Resolved to a plain colour through an element's `color`, as the meta can't read custom properties.
    const probe = document.createElement("span");
    probe.style.color = "var(--instance-chrome)";
    root.append(probe);
    const chrome = getComputedStyle(probe).color;
    probe.remove();
    if (chrome) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", chrome);
  }, [name]);
}

/** The thin band in the Instance's hue across the top of the Nav. Decorative: the name says which Instance it is. */
export function InstanceBand({ className }: { className?: string }) {
  return <div aria-hidden className={cn("h-(--bar-height) shrink-0 bg-(--instance-band)", className)} />;
}

/**
 * A square in the Instance's hue holding the name's initial. Beside the name it's decorative; on its own, as in the Nav
 * rail, pass `label` and it's an image named "Instance <name>".
 */
export function InstanceSquare({ name, label = false, className }: { name: string; label?: boolean; className?: string }) {
  return (
    <span
      {...(label ? { role: "img", "aria-label": `Instance ${name}` } : { "aria-hidden": true })}
      className={cn(
        "grid size-(--instance-square-size) shrink-0 place-items-center rounded-(--corner-control) bg-(--instance-band) text-(length:--type-body) font-bold text-(--instance-text)",
        className,
      )}
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}
