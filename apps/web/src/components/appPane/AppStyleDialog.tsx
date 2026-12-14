import {
  APP_USER_STYLE_MAX_BYTES,
  applyAppUserStyle,
  shellAppKey,
  undoAppUserStyle,
  useAppUserStyle,
  validateAppUserCss,
  type ShellAppEntry,
} from "@agent-native/shell";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { Toggle } from "~/components/ui/toggle";
import { ToggleGroup } from "~/components/ui/toggle-group";

const PRESET_CSS = {
  larger: "html { zoom: 1.15; }",
  largest: "html { zoom: 1.3; }",
  smaller: "html { zoom: 0.9; }",
  contrast: "html { filter: contrast(1.2); }",
  calm: "*, *::before, *::after { animation: none !important; transition: none !important; }",
} as const;

export function AppStyleDialog({
  entry,
  open,
  onOpenChange,
}: {
  entry: ShellAppEntry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const appKey = shellAppKey(entry);
  const saved = useAppUserStyle(appKey);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <StyleForm key={`${appKey}:${saved.css}`} appKey={appKey} entry={entry} />
      </DialogPopup>
    </Dialog>
  );
}

function StyleForm({ appKey, entry }: { appKey: string; entry: ShellAppEntry }) {
  const gt = useGT();
  const inputId = useId();
  const saved = useAppUserStyle(appKey);
  const [value, setValue] = useState(saved.css);
  const check = validateAppUserCss(value);
  const changed = value.trim() !== saved.css;
  const activePreset = Object.entries(PRESET_CSS).find(([, css]) => css === saved.css)?.[0];
  const presetLabels = {
    larger: gt("Larger"),
    largest: gt("Largest"),
    smaller: gt("Smaller"),
    contrast: gt("More contrast"),
    calm: gt("No motion"),
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Customize appearance</T>
        </DialogTitle>
        <DialogDescription>
          {gt(
            "Change how {appName} looks on this device, with a quick change or your own CSS. Your account, data and permissions are not changed, and Reset brings back the original.",
            { appName: entry.displayName },
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <Label>
          <T>Quick changes</T>
        </Label>
        <ToggleGroup
          className="mb-4 mt-1 flex-wrap"
          value={activePreset ? [activePreset] : []}
          onValueChange={(next) =>
            applyAppUserStyle(appKey, PRESET_CSS[next[0] as keyof typeof PRESET_CSS] ?? "")
          }
        >
          {Object.entries(presetLabels).map(([id, label]) => (
            <Toggle key={id} value={id}>
              {label}
            </Toggle>
          ))}
        </ToggleGroup>
        <Label htmlFor={inputId}>
          <T>Custom CSS (optional)</T>
        </Label>
        <Textarea
          id={inputId}
          rows={10}
          spellCheck={false}
          value={value}
          placeholder={gt("body {\n  font-size: 15px;\n}")}
          aria-invalid={check !== "ok"}
          onChange={(event) => setValue(event.target.value)}
        />
        {check === "ok" ? null : (
          <p role="alert" className="mt-2 text-sm text-destructive-foreground">
            {check === "too-large"
              ? gt("Keep styles under {limit} KB.", { limit: APP_USER_STYLE_MAX_BYTES / 1024 })
              : gt("Styles cannot load other files or run scripts. Remove @import and url().")}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button
          variant="outline"
          disabled={saved.css === "" && saved.previous === ""}
          onClick={() => undoAppUserStyle(appKey)}
        >
          <T>Undo</T>
        </Button>
        <Button
          variant="outline"
          disabled={saved.css === ""}
          onClick={() => applyAppUserStyle(appKey, "")}
        >
          <T>Reset to original</T>
        </Button>
        <Button
          disabled={!changed || check !== "ok"}
          onClick={() => applyAppUserStyle(appKey, value)}
        >
          <T>Apply</T>
        </Button>
      </DialogFooter>
    </>
  );
}
