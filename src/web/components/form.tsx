// A form field's label and hint, shared by the views. Its controls are `TextInput`, `TextArea` and `Choice` in ds/Field.tsx.
import { useId, type ReactNode } from "react";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-(length:--type-body) leading-5 font-semibold">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-(length:--type-label) leading-4 text-(--text-muted)">{hint}</span>}
    </label>
  );
}

/**
 * A `Field` for several controls that each have their own label: a fieldset named by its legend, so the field's label
 * doesn't also name the first control, as a wrapping `<label>` would. The hint describes the group.
 */
export function FieldGroup({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  const hintId = useId();
  return (
    <fieldset className="block" aria-describedby={hint ? hintId : undefined}>
      <legend className="text-(length:--type-body) leading-5 font-semibold">{label}</legend>
      {children}
      {hint && (
        <span id={hintId} className="mt-1 block text-(length:--type-label) leading-4 text-(--text-muted)">
          {hint}
        </span>
      )}
    </fieldset>
  );
}
