import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

export interface QuestionsAppCardOption {
  readonly label: string;
  readonly value: string;
}

export function QuestionsAppCard({
  prompt,
  options,
  allowNote = false,
  disabled = false,
  submitting = false,
  onSubmit,
}: {
  readonly prompt: string;
  readonly options: ReadonlyArray<QuestionsAppCardOption>;
  readonly allowNote?: boolean;
  readonly disabled?: boolean;
  readonly submitting?: boolean;
  readonly onSubmit: (value: string, note: string) => void;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState("");
  return (
    <fieldset disabled={disabled || submitting} className="min-w-0 space-y-3">
      <legend className="text-sm font-medium leading-6">{prompt}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <Button
            key={option.value}
            type="button"
            size="sm"
            variant={selected === option.value ? "secondary" : "outline"}
            aria-pressed={selected === option.value}
            onClick={() => setSelected(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
      {allowNote ? (
        <Textarea
          aria-label={gt("Optional note")}
          placeholder={gt("Add a note")}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={2}
        />
      ) : null}
      <Button
        size="sm"
        disabled={(selected === null && !note.trim()) || disabled || submitting}
        onClick={() => onSubmit(selected ?? "", note)}
      >
        {gt("Submit answer")}
      </Button>
    </fieldset>
  );
}
