import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

// Steve 11/5: "feels weird to put builder logo in front of each model. use the actual model creator's logo next to model
// names". The picker here is an aggregator instance (as Builder is) selling several creators' models, so each row must
// carry its creator's mark, and Auto / an unknown slug must not borrow anyone's.
it("a model row carries its creator's mark, and a route that belongs to nobody stays neutral", async () => {
  const instanceId = ProviderInstanceId.make("aggregator");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: "Aggregator",
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: {} },
        { slug: "gpt-5.5", name: "GPT-5.5", isCustom: false, capabilities: {} },
        {
          slug: "gemini-3.8-flash-high",
          name: "Gemini 3.8 Flash",
          isCustom: false,
          capabilities: {},
        },
        { slug: "auto", name: "Auto", isCustom: false, capabilities: {} },
        { slug: "house-special", name: "House special", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  const first: ModelSelection = { instanceId, model: "claude-opus-5-5" };
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  function Picker() {
    const [selection, setSelection] = useState<ModelSelection>(first);
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        onToggleModel={(nextInstanceId, model) =>
          setSelection({ instanceId: nextInstanceId, model })
        }
        onInstanceModelChange={(nextInstanceId, model) =>
          setSelection({ instanceId: nextInstanceId, model })
        }
      />
    );
  }

  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: /Claude Opus 5.5/ }).click();

  // The list renders in a portal, so read the document rather than the render container.
  const marks = () =>
    Array.from(document.querySelectorAll('[role="option"]')).map((option) => ({
      name: option.textContent ?? "",
      mark:
        option
          .querySelector("[data-model-creator-icon]")
          ?.getAttribute("data-model-creator-icon") ?? null,
    }));

  await vi.waitFor(() => expect(marks().length).toBeGreaterThan(0));
  const rows = marks();
  const byName = (fragment: string) => rows.find((row) => row.name.includes(fragment));

  expect(byName("Claude Opus 5.5")?.mark, "Claude rows name Anthropic").toBe("anthropic");
  expect(byName("GPT-5.5")?.mark, "GPT rows name OpenAI").toBe("openai");
  expect(byName("Gemini 3.8 Flash")?.mark, "Gemini rows name Google").toBe("google");
  expect(byName("Auto")?.mark, "Auto belongs to no creator").toBe("neutral");
  expect(byName("House special")?.mark, "an unknown slug keeps its provider mark").toBeNull();

  // The composer's own model button carries the same rule: it names the active model's creator.
  const triggerMark = screen.container
    .querySelector("[data-chat-provider-model-picker-icon] [data-model-creator-icon]")
    ?.getAttribute("data-model-creator-icon");
  expect(triggerMark, "the trigger names Anthropic for a Claude model").toBe("anthropic");

  // Steve kept the reseller's mark where it does belong: "the builder B on the leftmost tab in that one spot works".
  // The provider tab strip must still name the provider, so this pins the boundary between the two rules.
  const providerTab = document.querySelector('[aria-pressed][aria-label="Aggregator"]');
  expect(providerTab, "the provider tab is still rendered").not.toBeNull();
  expect(
    providerTab?.querySelector("[data-provider-package-icon], svg, img") ?? null,
  ).not.toBeNull();
  expect(
    providerTab?.querySelector("[data-model-creator-icon]") ?? null,
    "the provider tab must not wear a model creator's mark",
  ).toBeNull();
});
