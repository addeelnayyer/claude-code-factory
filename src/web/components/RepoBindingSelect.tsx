// Picks one of this Instance's Repo Bindings.
import { repoLabel } from "../../server/board.ts";
import type { RepoBinding } from "../api.ts";
import { Choice, ChoiceContent, ChoiceItem, ChoiceTrigger, ChoiceValue } from "./ds/Field.tsx";

/**
 * The Repo Bindings to pick from (null while they load), the picked one's ID, and what it shows until they've loaded.
 * `className` sizes the button to sit beside a screen's other controls.
 */
type RepoBindingSelectProps = {
  bindings: RepoBinding[] | null;
  value: number | null;
  onChange: (id: number) => void;
  loadingLabel?: string;
  className?: string;
};

export function RepoBindingSelect({ bindings, value, onChange, loadingLabel, className }: RepoBindingSelectProps) {
  return (
    <Choice value={value === null ? "" : String(value)} onValueChange={v => onChange(Number(v))} disabled={!bindings?.length}>
      <ChoiceTrigger className={className}>
        <ChoiceValue>{bindings ? undefined : loadingLabel}</ChoiceValue>
      </ChoiceTrigger>
      <ChoiceContent>
        {bindings?.map(b => (
          <ChoiceItem key={b.id} value={String(b.id)}>
            {repoLabel(b)}
          </ChoiceItem>
        ))}
      </ChoiceContent>
    </Choice>
  );
}
