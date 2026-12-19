import { GITHUB_SEARCH_TERMS_MAX, type AppGithubSearchAnswer } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

/** The answer a chat's GitHub search request gets back: only what the person chose. */
export function githubSearchAnswer(
  choice: "search" | "cancel",
  terms: string,
): typeof AppGithubSearchAnswer.Type {
  const approved = terms.trim().slice(0, GITHUB_SEARCH_TERMS_MAX);
  return choice === "search" && approved
    ? { status: "approved", terms: approved }
    : { status: "declined" };
}

/**
 * Asks before the agent searches GitHub. The terms are editable and nothing is sent until Search;
 * closing or Cancel declines. The dialog never sends anything itself.
 */
export function GithubSearchConsent({
  suggested,
  onAnswer,
}: {
  suggested: string;
  onAnswer: (answer: typeof AppGithubSearchAnswer.Type) => void;
}) {
  const gt = useGT();
  const hint = useId();
  const [terms, setTerms] = useState(suggested);
  const empty = terms.trim() === "";
  return (
    <Dialog open onOpenChange={(open) => !open && onAnswer(githubSearchAnswer("cancel", terms))}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt("Search GitHub for apps?")}</DialogTitle>
          <DialogDescription id={hint}>
            {gt(
              "Nothing in the Store matched. These words will be sent to GitHub, a service outside this computer. Edit them first, or cancel.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            aria-label={gt("Search terms")}
            aria-describedby={hint}
            maxLength={GITHUB_SEARCH_TERMS_MAX}
            value={terms}
            onChange={(e) => setTerms(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !empty) {
                e.preventDefault();
                onAnswer(githubSearchAnswer("search", terms));
              }
            }}
          />
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onAnswer(githubSearchAnswer("cancel", terms))}>
            {gt("Cancel")}
          </Button>
          <Button disabled={empty} onClick={() => onAnswer(githubSearchAnswer("search", terms))}>
            {gt("Search GitHub")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
