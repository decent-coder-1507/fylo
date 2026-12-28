import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";

interface EmptyStateProps {
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}

export const EmptyState = ({ title, children, action }: EmptyStateProps) => (
  <div className="mx-auto max-w-md px-4 py-16 text-center">
    <p className="text-heading font-semibold">{title}</p>
    {children && <div className="mt-1.5 text-ink-2 text-pretty">{children}</div>}
    {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
  </div>
);

interface ErrorStateProps {
  /** What could not be done, such as "Couldn't load your folders" */
  title: string;
  error: unknown;
  onRetry?: () => void;
}

export const ErrorState = ({ title, error, onRetry }: ErrorStateProps) => (
  <div role="alert" className="mx-auto max-w-md px-4 py-16 text-center">
    <AlertTriangle aria-hidden className="mx-auto mb-3 size-6 text-warn" />
    <p className="text-heading font-semibold">{title}</p>
    <p className="mt-1.5 wrap-anywhere text-ink-2 text-pretty">{errorMessage(error)}</p>
    {onRetry && (
      <Button className="mt-5" onClick={onRetry}>
        Try again
      </Button>
    )}
  </div>
);

/** Placeholder rows with the height of the real ones, so nothing moves when the list arrives. */
export const RowsSkeleton = ({ rows = 8, label }: { rows?: number; label: string }) => (
  <div>
    <p role="status" className="sr-only">
      {label}
    </p>
    <div aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex h-10 max-wide:h-15 items-center gap-4 border-b border-line px-3">
          <div className="skeleton h-3.5" style={{ width: `${32 + ((index * 17) % 30)}%` }} />
          <div className="skeleton ml-auto h-3.5 w-16" />
        </div>
      ))}
    </div>
  </div>
);
