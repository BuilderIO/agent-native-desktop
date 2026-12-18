export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type PatchOperation =
  | { op: "add" | "replace"; path: string; value: Json }
  | { op: "remove"; path: string };

function isObject(value: Json): value is Record<string, Json> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pointer(path: string, key: string) {
  return path + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function createJsonPatch(before: Json, after: Json): PatchOperation[] {
  const operations: PatchOperation[] = [];
  function visit(oldValue: Json, newValue: Json, path: string) {
    if (oldValue === newValue) return;
    if (isObject(oldValue) && isObject(newValue)) {
      for (const key of Object.keys(oldValue)) {
        if (!Object.hasOwn(newValue, key))
          operations.push({ op: "remove", path: pointer(path, key) });
      }
      for (const [key, value] of Object.entries(newValue)) {
        const child = pointer(path, key);
        if (Object.hasOwn(oldValue, key)) visit(oldValue[key]!, value, child);
        else operations.push({ op: "add", path: child, value });
      }
    } else if (Array.isArray(oldValue) && Array.isArray(newValue)) {
      const shared = Math.min(oldValue.length, newValue.length);
      for (let i = 0; i < shared; i++) visit(oldValue[i]!, newValue[i]!, path + "/" + i);
      for (let i = oldValue.length - 1; i >= shared; i--) {
        operations.push({ op: "remove", path: path + "/" + i });
      }
      for (let i = shared; i < newValue.length; i++) {
        operations.push({ op: "add", path: path + "/-", value: newValue[i]! });
      }
    } else {
      operations.push({ op: "replace", path, value: newValue });
    }
  }
  visit(before, after, "");
  return operations;
}

function jsonType(value: Json) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function findJsonOutliers(array: readonly Json[]): number[] {
  const keys = new Map<string, Set<string>>();
  for (const value of array) {
    if (!isObject(value)) continue;
    for (const [key, field] of Object.entries(value)) {
      const types = keys.get(key) ?? new Set<string>();
      types.add(jsonType(field));
      keys.set(key, types);
    }
  }
  return array.flatMap((value, index) =>
    isObject(value) &&
    [...keys].some(([key, types]) => !Object.hasOwn(value, key) || types.size > 1)
      ? [index]
      : [],
  );
}
