import { useState } from "react";
import type {
  OrchestrationV2UserInputQuestion,
  ProviderUserInputAnswers,
} from "@t3tools/contracts";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function OnboardingQuestions({
  questions,
  disabled,
  onSubmit,
}: {
  questions: readonly OrchestrationV2UserInputQuestion[];
  disabled: boolean;
  onSubmit: (answers: ProviderUserInputAnswers) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const answers = buildPendingUserInputAnswers(questions, draft);
  return (
    <div className="space-y-4">
      {questions.map((question) => (
        <fieldset key={question.id} className="space-y-2">
          <legend className="text-sm">{question.question}</legend>
          <div className="flex flex-wrap gap-2">
            {question.options.map((option) => {
              const value = option.value ?? option.label;
              const selected = draft[question.id]?.selectedOptionValues ?? [];
              return (
                <Button
                  key={value}
                  size="sm"
                  variant={selected.includes(value) ? "secondary" : "outline"}
                  disabled={disabled}
                  aria-pressed={selected.includes(value)}
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      [question.id]: {
                        selectedOptionValues: question.multiSelect
                          ? selected.includes(value)
                            ? selected.filter((item) => item !== value)
                            : [...selected, value]
                          : [value],
                      },
                    }))
                  }
                >
                  {option.label}
                </Button>
              );
            })}
          </div>
          {question.allowCustomAnswer !== false ? (
            <Input
              aria-label={question.header}
              disabled={disabled}
              value={draft[question.id]?.customAnswer ?? ""}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  [question.id]: { ...current[question.id], customAnswer: event.target.value },
                }))
              }
            />
          ) : null}
        </fieldset>
      ))}
      <Button
        size="sm"
        disabled={disabled || !answers}
        onClick={() => {
          if (answers) void onSubmit(answers);
        }}
      >
        Continue
      </Button>
    </div>
  );
}
