import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { inputVariants } from "@/components/ui/input.tsx";

/** A multi-line Input. */
function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(inputVariants(), className)} {...props} />;
}

export { Textarea };
