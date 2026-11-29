import type {
  AlwaysOnMemoryDocument,
  AlwaysOnSkillId,
  AlwaysOnSkillSummary,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { SettingsSection } from "../settings/components/SettingsSection";

export type MemoryView =
  | {
      readonly status: "available";
      readonly documents: ReadonlyArray<AlwaysOnMemoryDocument>;
      readonly skills: ReadonlyArray<AlwaysOnSkillSummary>;
      readonly skillsError?: string | undefined;
      readonly skillsLoading?: boolean | undefined;
    }
  | { readonly status: "unavailable"; readonly message: string };

type EditTarget =
  | { readonly kind: "memory"; readonly document: AlwaysOnMemoryDocument }
  | {
      readonly kind: "skill";
      readonly id: AlwaysOnSkillId;
      readonly name: string;
      readonly revision: string;
    };

interface MemoryActions {
  readonly readSkill: (
    id: AlwaysOnSkillId,
  ) => Promise<{ readonly text: string; readonly revision: string }>;
  readonly save: (target: EditTarget, text: string) => Promise<void>;
  readonly remove: (target: EditTarget) => Promise<void>;
}

const memoryFile = { memory: "MEMORY.md", user: "USER.md" } as const;

export function AlwaysOnMemoryPanel(props: {
  readonly memory: MemoryView | null;
  readonly error: string | null;
  readonly writable: boolean;
  readonly refresh: () => void;
  readonly onBack: () => void;
  readonly actions: MemoryActions;
}) {
  const gt = useGT();
  const { memory, error, writable, actions } = props;
  const [editor, setEditor] = useState<{ target: EditTarget; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const perform = async (action: () => Promise<void>) => {
    setActionError(null);
    setBusy(true);
    try {
      await action();
    } catch (cause: unknown) {
      setActionError(cause instanceof Error ? cause.message : gt("Could not update memory"));
    }
    setBusy(false);
  };
  const back = <Button label={gt("Back")} disabled={busy} onPress={props.onBack} />;
  const issue =
    actionError === null ? null : (
      <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
        {actionError}
      </Text>
    );

  if (memory?.status === "unavailable" || error !== null) {
    return (
      <View className="gap-3">
        <Text className="font-t3-medium text-base text-foreground">{gt("Memory unavailable")}</Text>
        <Text className="text-sm text-foreground-secondary">
          {error ?? (memory?.status === "unavailable" ? memory.message : null)}
        </Text>
        <View className="flex-row gap-2">
          {back}
          {error === null ? null : <Button label={gt("Try again")} onPress={props.refresh} />}
        </View>
      </View>
    );
  }
  if (memory === null) {
    return (
      <View className="gap-2" accessibilityState={{ busy: true }}>
        <View className="h-11 rounded-xl bg-subtle" />
        <View className="h-11 rounded-xl bg-subtle" />
        <View className="h-11 rounded-xl bg-subtle" />
      </View>
    );
  }
  if (editor !== null) {
    const target = editor.target;
    const label =
      target.kind === "skill"
        ? target.name
        : target.document.target === "memory"
          ? "MEMORY.md"
          : "USER.md";
    return (
      <View className="gap-3">
        <Text className="font-t3-medium text-base text-foreground">{label}</Text>
        <TextInput
          accessibilityLabel={label}
          value={editor.text}
          maxLength={target.kind === "memory" ? target.document.charLimit : undefined}
          editable={writable && !busy}
          multiline
          onChangeText={(text) => setEditor({ ...editor, text })}
          textAlignVertical="top"
          className="min-h-40 rounded-xl border border-border bg-card p-3 text-base text-foreground"
        />
        {issue}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt("Back")}
            disabled={busy}
            onPress={() => {
              setEditor(null);
              setActionError(null);
            }}
          />
          {writable ? (
            <>
              <Button
                label={target.kind === "memory" ? gt("Clear") : gt("Delete")}
                tone="danger"
                disabled={busy}
                onPress={() =>
                  Dialog.alert(
                    target.kind === "memory"
                      ? gt("Clear {file}?", { file: label })
                      : gt('Delete "{name}"?', { name: label }),
                    undefined,
                    [
                      { text: gt("Cancel"), style: "cancel" },
                      {
                        text: target.kind === "memory" ? gt("Clear") : gt("Delete"),
                        style: "destructive",
                        onPress: () =>
                          void perform(async () => {
                            await actions.remove(target);
                            setEditor(null);
                          }),
                      },
                    ],
                  )
                }
              />
              <Button
                label={gt("Save")}
                tone="primary"
                disabled={busy || (target.kind === "skill" && editor.text.trim().length === 0)}
                onPress={() =>
                  void perform(async () => {
                    await actions.save(target, editor.text);
                    setEditor(null);
                  })
                }
              />
            </>
          ) : null}
        </View>
      </View>
    );
  }
  const learnedSkills = memory.skills.filter((skill) => skill.source !== "bundled");
  return (
    <View className="gap-4">
      {issue}
      <SettingsSection>
        {memory.documents.map((document) => (
          <ListRow
            key={document.target}
            label={memoryFile[document.target]}
            description={document.text.trim().split("\n")[0] || gt("Nothing remembered yet")}
            disabled={busy}
            onPress={() => setEditor({ target: { kind: "memory", document }, text: document.text })}
          />
        ))}
      </SettingsSection>
      <SettingsSection title={gt("Learned skills")}>
        {memory.skillsError !== undefined ? (
          <Text className="p-3 text-sm text-foreground-secondary">{memory.skillsError}</Text>
        ) : memory.skillsLoading ? (
          <View className="h-11 rounded-xl bg-subtle" />
        ) : learnedSkills.length === 0 ? (
          <Text className="p-3 text-sm text-foreground-secondary">
            {gt("No learned skills yet")}
          </Text>
        ) : (
          learnedSkills.map((skill) => (
            <ListRow
              key={skill.id}
              label={skill.name}
              description={skill.description ?? undefined}
              disabled={busy}
              onPress={() =>
                void perform(async () => {
                  const result = await actions.readSkill(skill.id);
                  setEditor({
                    target: {
                      kind: "skill",
                      id: skill.id,
                      name: skill.name,
                      revision: result.revision,
                    },
                    text: result.text,
                  });
                })
              }
            />
          ))
        )}
      </SettingsSection>
      {back}
    </View>
  );
}
