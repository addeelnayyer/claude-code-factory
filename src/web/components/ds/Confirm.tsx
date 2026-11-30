import { useCallback, useState, type ReactElement } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.tsx";
import { Button } from "./Button.tsx";

export type ConfirmQuestion = {
  /** What it asks, ending in "?": the dialog's accessible name. */
  question: string;
  /** What the user should know before answering, under the question. Line breaks are kept. */
  detail?: string;
  /** The confirm button's name, the action it takes: "Delete Bucket", "Move anyway". */
  action: string;
  /** How the confirm button looks: danger when it removes something (the default), alarm when it can't be undone and costs work. */
  variant?: "primary" | "danger" | "alarm";
};

/**
 * The shared Confirm (ADR 0015), in place of `window.confirm`: a Radix AlertDialog named by its question, with its action
 * and a Cancel. Cancel, Escape or the action close it; Cancel has focus when it opens, so Enter never confirms by mistake.
 */
export function Confirm({ open, question, detail, action, variant = "danger", onAnswer }: ConfirmQuestion & { open: boolean; onAnswer: (confirmed: boolean) => void }) {
  return (
    <AlertDialog open={open} onOpenChange={o => !o && onAnswer(false)}>
      <AlertDialogContent
        className="mt-[15vh] max-w-md p-(--pad-panel)"
        // Radix then focuses the Cancel.
        onOpenAutoFocus={() => {}}
        {...(detail ? {} : { "aria-describedby": undefined })}
      >
        <AlertDialogTitle className="text-(length:--type-body) font-semibold text-(--text)">{question}</AlertDialogTitle>
        {detail && (
          <AlertDialogDescription className="mt-(--gap) text-(length:--type-dense) whitespace-pre-line text-(--text-muted)">{detail}</AlertDialogDescription>
        )}
        <div className="mt-(--gap-loose) flex justify-end gap-(--gap)">
          <AlertDialogCancel asChild>
            <Button>Cancel</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button variant={variant} onClick={() => onAnswer(true)}>
              {action}
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Asks with the Confirm, the way `window.confirm` did but without blocking: `await ask({ question, action })` resolves true
 * once the user confirms, false on Cancel or Escape. Render `confirmation` anywhere in the asking component.
 */
export function useConfirm(): [ask: (question: ConfirmQuestion) => Promise<boolean>, confirmation: ReactElement | null] {
  const [asking, setAsking] = useState<{ question: ConfirmQuestion; answer: (confirmed: boolean) => void } | null>(null);
  const ask = useCallback((question: ConfirmQuestion) => new Promise<boolean>(answer => setAsking({ question, answer })), []);
  const confirmation = asking && (
    <Confirm
      {...asking.question}
      open
      onAnswer={confirmed => {
        // The action also closes the dialog, which answers false: only the first answer counts.
        setAsking(current => (current === asking ? null : current));
        asking.answer(confirmed);
      }}
    />
  );
  return [ask, confirmation];
}
