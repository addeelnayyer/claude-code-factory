import type { Answer } from "../../../server/approvals.ts";
import type { Approval } from "../../../server/board.ts";
import { primaryInput } from "../../../server/transcript.ts";
import { Hint } from "../Hint.tsx";
import { Button } from "./Button.tsx";
import { Lamp } from "./Status.tsx";

/**
 * A Run's requests to use a tool, each answered with Allow or Deny (ADR 0015: never "Approve", which reads as a pull
 * request vote). Each is a group named by the pattern Allow adds to `allowlist`, which its "+ pattern" chip shows. The request's
 * lamp is amber, since it needs you; Allow, the answer, is a primary button. While one answer is `busy`, none can be
 * given again; a failed answer shows under the requests. Answering them is `useApprovalAnswers`' job (RunParts.tsx).
 */
export function ApprovalRequests({
  approvals,
  allowlist = "the Bucket's Allowlist",
  busy,
  error,
  onAnswer,
}: {
  approvals: Approval[];
  allowlist?: string;
  busy: number | null;
  error: string | null;
  onAnswer: (id: number, decision: Answer) => void;
}) {
  if (!approvals.length) return null;
  return (
    <div className="flex flex-col gap-(--gap)">
      {approvals.map(a => (
        <div
          key={a.id}
          role="group"
          aria-label={`Approval for ${a.pattern}`}
          className="flex flex-col gap-(--gap) rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) p-(--pad-row) text-(length:--type-dense)"
        >
          <div className="flex items-center gap-(--gap) text-(--text-muted)">
            <Lamp status="run:awaiting_approval" />
            <span>
              Claude wants to use <span className="font-(family-name:--typeface-code) font-semibold text-(--text)">{a.toolName}</span>
            </span>
          </div>
          <pre className="max-h-32 overflow-auto rounded-(--corner-tag) bg-(--surface-scope) px-(--gap) py-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-mono) whitespace-pre-wrap text-(--text)">
            {describeCall(a)}
          </pre>
          <div className="flex min-w-0 items-center gap-(--gap)">
            <Hint text={`Allow it, and add ${a.pattern} to ${allowlist}`}>
              <Button variant="primary" size="small" onClick={() => onAnswer(a.id, "approve")} disabled={busy !== null}>
                Allow
              </Button>
            </Hint>
            <Button size="small" onClick={() => onAnswer(a.id, "deny")} disabled={busy !== null}>
              Deny
            </Button>
            <Hint text={`Allow adds this to ${allowlist}`}>
              <span className="min-w-0 truncate font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-faint)">+ {a.pattern}</span>
            </Hint>
          </div>
        </div>
      ))}
      {error && <p className="text-(length:--type-dense) text-(--error-text)">{error}</p>}
    </div>
  );
}

/** The call's command, file or pattern, or its whole input. */
const describeCall = ({ input }: Approval) => primaryInput(input) ?? JSON.stringify(input, null, 2);
