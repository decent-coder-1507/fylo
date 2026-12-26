import { Loader2 } from "lucide-react";

type Variant = "primary" | "secondary" | "quiet" | "danger";

const BASE =
  "inline-flex items-center justify-center gap-2 h-9 pointer-coarse:h-11 px-3.5 rounded-control text-body font-medium whitespace-nowrap select-none transition-colors duration-150 disabled:opacity-55 disabled:cursor-not-allowed aria-disabled:opacity-55 aria-disabled:cursor-not-allowed";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-on-accent hover:not-disabled:bg-accent-hover",
  secondary: "border border-edge bg-surface text-ink hover:not-disabled:bg-sunken",
  quiet: "text-ink-2 hover:not-disabled:bg-sunken hover:not-disabled:text-ink",
  danger: "bg-bad text-on-bad hover:not-disabled:opacity-90",
};

/** For links that look like buttons */
export const buttonClass = (variant: Variant = "secondary") => `${BASE} ${VARIANTS[variant]}`;

interface ButtonProps extends React.ComponentProps<"button"> {
  variant?: Variant;
  loading?: boolean;
}

export function Button({ variant = "secondary", loading = false, className = "", children, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || loading}
      aria-busy={loading || undefined}
      className={`${buttonClass(variant)} ${className}`}
    >
      {loading && <Loader2 aria-hidden className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

interface IconButtonProps extends Omit<React.ComponentProps<"button">, "aria-label" | "title"> {
  label: string;
}

/** The label is required, because an icon alone has no name for screen readers. */
export function IconButton({ label, className = "", children, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={`inline-flex shrink-0 items-center justify-center size-9 pointer-coarse:size-11 rounded-control text-ink-2 hover:not-disabled:bg-sunken hover:not-disabled:text-ink transition-colors duration-150 disabled:opacity-40 disabled:cursor-not-allowed [&_svg]:size-5 ${className}`}
    >
      {children}
    </button>
  );
}
