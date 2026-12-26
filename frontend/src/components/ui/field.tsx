import { useId } from "react";

interface FieldProps extends React.ComponentProps<"input"> {
  label: string;
  help?: React.ReactNode;
  error?: string | null;
}

/** A labelled input. An error takes the place of the help text and is read out. */
export function Field({ label, help, error, className = "", ...props }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      <input
        type="text"
        {...props}
        id={id}
        aria-invalid={!!error}
        aria-describedby={error || help ? `${id}-note` : undefined}
        className={`mt-1.5 h-9 w-full rounded-control border bg-surface px-3 text-body max-wide:h-11 max-wide:text-reading ${error ? "border-bad" : "border-edge"} ${className}`}
      />
      {(error || help) && (
        <div id={`${id}-note`} className="mt-1.5 wrap-anywhere">
          {error ? (
            <p role="alert" className="text-bad">
              {error}
            </p>
          ) : (
            <p className="text-ink-2">{help}</p>
          )}
        </div>
      )}
    </div>
  );
}

export const inputClass =
  "h-9 rounded-control border border-edge bg-surface px-3 text-body max-wide:h-11 max-wide:text-reading";
