import { T, Var, useGT } from "gt-react";
import { InfoIcon } from "lucide-react";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
export function repoOwner(repo: string) {
  const [owner] = repo.split("/");
  return owner && /^[a-z\d][a-z\d-]{0,38}$/i.test(owner) ? owner : undefined;
}
export function TrustNote({ repo }: { repo: string }) {
  const gt = useGT();
  const owner = repoOwner(repo);
  if (!owner) return null;
  return (
    <span className="block text-xs leading-relaxed text-balance text-muted-foreground wrap-anywhere">
      <T>
        Only install if you trust{" "}
        <a
          className="font-medium text-foreground hover:underline"
          href={"https://github.com/" + owner}
          target="_blank"
          rel="noreferrer"
        >
          <Var>{"@" + owner}</Var>
        </a>
        . This code hasn’t been independently reviewed.
      </T>
      {"\u00a0"}
      <Popover>
        <PopoverTrigger
          openOnHover
          render={
            <button
              type="button"
              aria-label={gt`About community code`}
              className="inline-flex size-4 items-center justify-center rounded-full align-text-bottom text-muted-foreground hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <InfoIcon
            strokeWidth={1.6}
            className="size-3.5 opacity-65 hover:opacity-100"
            aria-hidden="true"
          />
        </PopoverTrigger>
        <PopoverPopup width="sm" padding="compact" side="top">
          <p className="text-xs leading-relaxed text-popover-foreground">
            {gt`Community code can change any part of the app. It could read your files, run commands or send data over the internet.`}
          </p>
        </PopoverPopup>
      </Popover>
    </span>
  );
}
