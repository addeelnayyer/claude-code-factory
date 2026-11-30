import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { focusRing } from "./focus.ts";

/**
 * The design system's buttons (docs/design/README.md, "Buttons"). They read semantic roles only, and none is amber: an
 * answer to something that needs you, such as Allow, is a primary button, and the amber stays on the request's lamp.
 */
const buttonVariants = cva(
  [
    "inline-flex shrink-0 items-center justify-center gap-(--gap) rounded-(--corner-control) font-(family-name:--typeface-body) font-semibold whitespace-nowrap select-none",
    "disabled:cursor-not-allowed disabled:opacity-(--action-disabled-opacity) aria-busy:cursor-progress",
    focusRing,
  ],
  {
    variants: {
      variant: {
        /** The one main action of a row, panel or dialog. */
        primary: "bg-(--action-primary) text-(--action-primary-text) enabled:hover:bg-(--action-primary-hover)",
        /** Every other action. */
        secondary:
          "border border-(--action-secondary-border) bg-transparent text-(--text) enabled:hover:border-(--action-secondary-border-hover) enabled:hover:bg-(--action-secondary-hover)",
        /** An action that removes something, named by what it removes: Delete Bucket, Remove Repo Binding. */
        danger: "border border-(--action-danger) bg-transparent text-(--action-danger) enabled:hover:bg-(--action-danger-hover)",
        /** An action that can't be undone and costs work: Stop, or Clean Up when it deletes unpushed work. */
        alarm: "bg-(--action-danger) text-(--action-danger-text) enabled:hover:brightness-110",
        /** A quiet action inside a row or a header: Dismiss, Edit, collapse. */
        ghost: "bg-transparent text-(--text-muted) enabled:hover:bg-(--action-ghost-hover) enabled:hover:text-(--text)",
      },
      size: {
        default: "h-(--row-height) px-(--pad-row) text-(length:--type-dense)",
        small: "h-(--control-height-small) px-(--gap) text-(length:--type-label)",
      },
    },
    defaultVariants: { variant: "secondary", size: "default" },
  },
);

type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    /** Renders the one child in place of a `<button>`, as a link styled as a button. */
    asChild?: boolean;
    /** Waiting on the server: shows a spinner, is busy and can't be pressed again. Keeps its name. */
    pending?: boolean;
  };

export function Button({ className, variant, size, asChild = false, pending = false, disabled, children, ...props }: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size }), className);
  if (asChild)
    return (
      <Slot.Root data-slot="ds-button" className={classes} {...props}>
        {children}
      </Slot.Root>
    );
  return (
    <button
      type="button"
      data-slot="ds-button"
      className={classes}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...props}
    >
      {pending && <Spinner />}
      {children}
    </button>
  );
}

/** A small ring that turns while an action waits on the server. Decorative: the button says it's busy. */
function Spinner() {
  return <span aria-hidden className="size-(--spinner-size) animate-spin rounded-(--corner-lamp) border-2 border-current border-r-transparent" />;
}

export { buttonVariants };
