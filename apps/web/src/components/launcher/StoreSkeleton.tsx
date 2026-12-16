import { useGT } from "gt-react";
import { Skeleton } from "../ui/skeleton";

function Row() {
  return (
    <div className="flex items-center gap-3 border-b border-border/65 py-3">
      <Skeleton shape="card" className="size-11 shrink-0" />
      <div className="min-w-0 flex-1 space-y-2">
        <Skeleton className="h-4 w-3/5" />
        <Skeleton className="h-3 w-2/5" />
      </div>
      <Skeleton shape="pill" className="h-7 w-14" />
    </div>
  );
}

export function DiscoverSkeleton({ appsFirst }: { appsFirst: boolean }) {
  const gt = useGT();
  return (
    <div role="status">
      <span className="sr-only">{gt("Loading mods…")}</span>
      <div
        aria-hidden
        className={
          appsFirst
            ? "grid gap-x-9 @2xl:grid-cols-2"
            : "grid gap-x-8 gap-y-6 @2xl:grid-cols-2 @5xl:grid-cols-3"
        }
      >
        {["first", "second", "third"].map((slot) =>
          appsFirst ? (
            <Row key={slot} />
          ) : (
            <div key={slot}>
              <Skeleton className="my-1 h-5 w-32" />
              <Row />
              <Row />
              <Row />
            </div>
          ),
        )}
      </div>
    </div>
  );
}

export function CommunitySkeleton() {
  const gt = useGT();
  return (
    <div role="status">
      <span className="sr-only">{gt("Loading apps…")}</span>
      <div aria-hidden className="grid gap-5 @3xl:grid-cols-2">
        {["first", "second"].map((slot) => (
          <div key={slot} className="space-y-3 rounded-xl border p-4">
            <div className="flex items-center gap-3">
              <Skeleton shape="card" className="size-12" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
            <Skeleton className="h-5 w-5/6" />
            <div className="grid grid-cols-2 gap-2">
              <Skeleton shape="card" className="aspect-video" />
              <Skeleton shape="card" className="aspect-video" />
            </div>
            <Skeleton shape="pill" className="ml-auto h-7 w-14" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ModRowsSkeleton() {
  const gt = useGT();
  return (
    <div role="status">
      <span className="sr-only">{gt("Loading mods…")}</span>
      <div aria-hidden className="grid gap-x-9 @2xl:grid-cols-2">
        {["first", "second", "third", "fourth"].map((slot) => (
          <Row key={slot} />
        ))}
      </div>
    </div>
  );
}
