interface CheckboxProps extends Omit<React.ComponentProps<"input">, "type"> {
  label: string;
  indeterminate?: boolean;
}

/** The label around it makes the whole cell clickable, which is large enough for a finger. */
export function Checkbox({ label, indeterminate = false, ...props }: CheckboxProps) {
  return (
    <label className="flex size-10 cursor-pointer items-center justify-center max-wide:size-11">
      <input
        type="checkbox"
        aria-label={label}
        {...props}
        ref={(input) => {
          if (input) input.indeterminate = indeterminate;
        }}
        className="size-4 cursor-pointer accent-accent"
      />
    </label>
  );
}
