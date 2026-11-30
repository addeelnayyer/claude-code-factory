import { useState } from "react";
import { riskOf, type AllowlistReview as Review } from "../../server/board.ts";
import { api, type Bucket } from "../api.ts";
import { Button } from "./ds/Button.tsx";
import { focusRing } from "./ds/focus.ts";
import { Lamp } from "./ds/Status.tsx";

type PromptBucket = Extract<Bucket, { kind: "prompt" }>;

/**
 * The Allowlist proposed for a Prompt Bucket's current Prompt, to accept, edit or remove entry by entry. Risky entries are
 * flagged as you type. Accepting saves the list and enables the Bucket.
 */
export function AllowlistReview({ bucket, run }: { bucket: PromptBucket & { review: Review }; run: (action: Promise<unknown>) => void }) {
  const { review } = bucket;
  if (review.status === "proposing") {
    return <p className="mt-(--gap) animate-lamp text-(length:--type-label) text-(--text)">✦ Claude is reading the Prompt to propose an Allowlist…</p>;
  }
  // A new proposal starts a fresh review.
  return <ReviewForm key={JSON.stringify(review.entries)} bucket={bucket} review={review} run={run} />;
}

function ReviewForm({
  bucket,
  review,
  run,
}: {
  bucket: PromptBucket;
  review: Exclude<Review, { status: "proposing" }>;
  run: (action: Promise<unknown>) => void;
}) {
  const [entries, setEntries] = useState(review.entries.map(({ pattern, proposed }) => ({ pattern, proposed })));
  const [pattern, setPattern] = useState("");
  const patterns = entries.map(e => e.pattern.trim()).filter(Boolean);
  const set = (i: number, value: string) => setEntries(es => es.map((e, j) => (j === i ? { ...e, pattern: value } : e)));

  return (
    <div className="mt-(--gap) space-y-(--gap) rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-raised) p-(--gap)">
      <p className="flex items-center gap-(--gap) text-(length:--type-label) font-semibold text-(--text)">
        <Lamp status="allowlist:waiting" />
        Review the Allowlist to enable this Bucket
      </p>
      {review.status === "failed" ? (
        <p className="text-(length:--type-label) text-(--error-text)">
          {review.error}{" "}
          <button onClick={() => run(api.proposeAllowlist(bucket.id))} className={`underline hover:text-(--text) ${focusRing}`}>
            Ask Claude again
          </button>
        </p>
      ) : (
        <p className="text-(length:--type-label) text-(--text-muted)">Claude proposed these for the Prompt, on top of the read-only baseline.</p>
      )}
      <ul className="space-y-(--gap-tight)">
        {entries.map((e, i) => {
          const risk = riskOf(e.pattern);
          return (
            <li key={i}>
              <div
                className={`flex items-center gap-(--gap-tight) rounded-(--corner-tag) bg-(--surface-sunken) px-(--gap-tight) ${risk ? "ring-1 ring-(--severity-high)" : ""}`}
              >
                {risk && (
                  <span className="text-(length:--type-label) text-(--severity-high)" aria-label="Risky">
                    ⚠
                  </span>
                )}
                <input
                  value={e.pattern}
                  onChange={ev => set(i, ev.target.value)}
                  aria-label={`Tool pattern ${i + 1}`}
                  className={`w-full bg-transparent py-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-label) text-(--text) ${focusRing}`}
                />
                {e.proposed && <span className="font-(family-name:--typeface-code) text-(length:--type-label) text-(--text-muted) uppercase">new</span>}
                <button
                  onClick={() => setEntries(es => es.filter((_, j) => j !== i))}
                  aria-label={`Remove ${e.pattern}`}
                  className={`text-(length:--type-label) text-(--text-faint) hover:text-(--text) ${focusRing}`}
                >
                  ✕
                </button>
              </div>
              {risk && <p className="px-(--gap-tight) text-(length:--type-label) text-(--severity-high)">{risk}</p>}
            </li>
          );
        })}
        {entries.length === 0 && <li className="text-(length:--type-label) text-(--text-muted)">Empty: Runs ask before every tool.</li>}
      </ul>
      <form
        onSubmit={ev => {
          ev.preventDefault();
          if (!pattern.trim()) return;
          setEntries(es => [...es, { pattern: pattern.trim(), proposed: false }]);
          setPattern("");
        }}
        className="flex gap-(--gap-tight)"
      >
        <input
          value={pattern}
          onChange={ev => setPattern(ev.target.value)}
          placeholder="Bash(bun test:*)"
          aria-label="Tool pattern to add"
          className={`w-full rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--gap) py-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-label) text-(--text) ${focusRing}`}
        />
        <Button type="submit" disabled={!pattern.trim()} variant="ghost" size="small">
          Add
        </Button>
      </form>
      <Button onClick={() => run(api.reviewAllowlist(bucket.id, patterns))} variant="primary" size="small" className="w-full">
        Accept {patterns.length} {patterns.length === 1 ? "entry" : "entries"}
      </Button>
    </div>
  );
}
