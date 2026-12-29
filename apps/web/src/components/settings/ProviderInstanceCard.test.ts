import { expect, it } from "vite-plus/test";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { providerModelsForDisplay } from "@t3tools/client-runtime/provider-models";

it("surfaces a hidden legacy server model as a custom model when saved in customModels", () => {
  const liveModels: ReadonlyArray<ServerProviderModel> = [
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      isCustom: false,
      capabilities: null,
    },
    {
      slug: "claude-opus-4-7",
      name: "Claude Opus 4.7",
      isCustom: false,
      isLegacy: true,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [{ id: "high", label: "High" }],
          },
        ],
      },
    },
  ];

  const displayed = providerModelsForDisplay(liveModels, [
    { slug: "claude-opus-4-7", name: "claude-opus-4-7", capabilities: null },
  ]);

  expect(displayed).toEqual([
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      isCustom: false,
      capabilities: null,
    },
    {
      slug: "claude-opus-4-7",
      name: "Claude Opus 4.7",
      isCustom: true,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [{ id: "high", label: "High" }],
          },
        ],
      },
    },
  ]);
});
