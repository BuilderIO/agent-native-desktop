import { msg } from "gt-react";
import { developerToolModListings } from "./developerToolsCatalog";

export const immichModListings = [
  {
    id: "rank-sharpness",
    appId: "immich",
    promoId: "immich-rank-sharpness",
    name: msg("Rank sharpness"),
    summary: msg("See which near-duplicate has the clearest detail before choosing what to keep."),
  },
  {
    id: "compare-details",
    appId: "immich",
    promoId: "immich-compare-details",
    name: msg("Compare details"),
    summary: msg("Zoom into the same face in two photos at once and pick the better expression."),
  },
] as const;

export const localWebModListings = [...developerToolModListings, ...immichModListings];

export function hasLocalWebMods(id: string) {
  return localWebModListings.some((mod) => mod.appId === id);
}
