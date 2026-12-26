import { TextGenerationError, type ServerProviderModel } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import { loadOpenCode2PromptModels } from "./openCode2Catalog.ts";
import { isFreeOpenCodeModel, openCode2ProviderModels, openCodeProviderModels } from "./status.ts";

export const catalogForPrompt = (
  client: Parameters<typeof OpenCodeRuntime.loadOpenCodeProviders>[0],
) =>
  OpenCodeRuntime.loadOpenCodeProviders(client).pipe(
    Effect.map(
      (providerList) =>
        openCodeProviderModels({ customModels: [] }, { providerList, agents: [] }) ?? [],
    ),
  );

export const catalogForPromptV2 = (...args: Parameters<typeof loadOpenCode2PromptModels>) =>
  loadOpenCode2PromptModels(...args).pipe(
    Effect.map((models) => openCode2ProviderModels({ customModels: [] }, models)),
  );

type Catalog = Effect.Effect<
  ReadonlyArray<ServerProviderModel>,
  OpenCodeRuntime.OpenCodeRuntimeError
>;

const readCatalog = (catalog: Catalog) =>
  catalog.pipe(
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => []),
  );

export const textModel = Effect.fnUntraced(function* (
  operation: string,
  selection: string,
  catalog: Catalog,
) {
  const slug =
    selection === "default"
      ? (yield* readCatalog(catalog)).find(
          (model) => isFreeOpenCodeModel(model) && model.supportsTextGeneration !== false,
        )?.slug
      : selection;
  const model = OpenCodeRuntime.parseOpenCodeModelSlug(slug);
  if (!model) {
    return yield* new TextGenerationError({
      operation,
      detail:
        slug === undefined
          ? "No free model is available in OpenCode."
          : "OpenCode model selection must use the 'provider/model' format.",
    });
  }
  return model;
});

export type RetryModel = Effect.Effect<"sent" | "exhausted" | undefined>;

export const unavailableResponse = (body: string | undefined, message: string | undefined) =>
  /^(?:(?:This |The )?model(?: [^\n]+)? )?is(?:n't|n’t| not) available[.!]?(?: Choose another model and try again\.)?$/iu.test(
    message?.trim() ?? "",
  ) || /"(?:type|code)"\s*:\s*"(?:ModelError|model_not_found)"/u.test(body ?? "");

export const exhaustedMessage =
  "None of the free OpenCode models are available. Try again later or choose another model.";

// Keep the original list bounded. Each refusal can advance at most once per model.
export function standInModel(first: string, catalog: Catalog) {
  let candidates: ReadonlyArray<ServerProviderModel> | undefined;
  let selected: ServerProviderModel | undefined;
  const tried = new Set([first]);
  return Effect.gen(function* () {
    if (!candidates) {
      candidates = (yield* readCatalog(catalog)).filter(isFreeOpenCodeModel);
      selected = candidates.find((model) => model.slug === first);
    }
    if (!selected) return undefined;
    const next = candidates.find((model) => !tried.has(model.slug));
    if (!next) return null;
    tried.add(next.slug);
    return {
      slug: next.slug,
      message: `${selected.name} isn't available. Trying ${next.name} for free on this turn.`,
    };
  });
}
