import { Button } from "./ui/button.tsx";

export function RetryErrorBanner({
  message,
  onRetry,
  retryLabel = "Retry",
}: {
  message: string;
  onRetry: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="error-banner error-banner-with-action" role="alert" data-tw-surface>
      <span>{message}</span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}
