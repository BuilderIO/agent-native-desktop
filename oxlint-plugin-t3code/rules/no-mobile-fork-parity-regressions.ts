import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName } from "../utils.ts";

const RAW_COLOR_UTILITY_PATTERN = /\b(?:text|bg)-(?:white|black)\b/u;
const INTERACTIVE_ROLES = new Set(["button", "tab", "link"]);
const PRESS_HANDLER_PROPS = new Set(["onPress", "onLongPress", "onPressIn", "onPressOut"]);

const literalString = (node: unknown): Option.Option<string> => {
  if (typeof node !== "object" || node === null) return Option.none();
  if (!("type" in node) || node.type !== "Literal") return Option.none();
  if (!("value" in node) || typeof node.value !== "string") return Option.none();
  return Option.some(node.value);
};

const jsxAttrName = (attr: unknown): Option.Option<string> => {
  if (typeof attr !== "object" || attr === null) return Option.none();
  if (!("type" in attr) || attr.type !== "JSXAttribute") return Option.none();
  if (!("name" in attr) || typeof attr.name !== "object" || attr.name === null)
    return Option.none();
  if (!("type" in attr.name) || attr.name.type !== "JSXIdentifier") return Option.none();
  if (!("name" in attr.name) || typeof attr.name.name !== "string") return Option.none();
  return Option.some(attr.name.name);
};

const jsxAttrStringValue = (attr: unknown): Option.Option<string> => {
  if (typeof attr !== "object" || attr === null || !("value" in attr)) return Option.none();
  const value = attr.value;
  if (typeof value !== "object" || value === null || !("type" in value)) return Option.none();
  if (value.type === "Literal") return literalString(value);
  if (value.type === "JSXExpressionContainer" && "expression" in value) {
    return literalString(value.expression);
  }
  return Option.none();
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce T3 Code native parity in fork mobile features: no legacy RN Animated, no dead interactive Pressables, and no raw white/black color classes.",
    },
    schema: [],
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        const source = literalString(node.source);
        if (Option.isNone(source) || source.value !== "react-native") return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") continue;
          const isTypeOnly = node.importKind === "type" || specifier.importKind === "type";
          const imported = getPropertyName(specifier.imported);
          if (!isTypeOnly && Option.isSome(imported) && imported.value === "Animated") {
            context.report({
              node: specifier,
              message:
                "Import Animated from react-native-reanimated (with ReduceMotion.System) instead of react-native.",
            });
          }
        }
      },
      JSXOpeningElement(node) {
        const isPressable = node.name.type === "JSXIdentifier" && node.name.name === "Pressable";

        let hasInteractiveRole = false;
        let hasPressHandler = false;
        let hasSpread = false;

        for (const attr of node.attributes) {
          if (attr.type === "JSXSpreadAttribute") {
            hasSpread = true;
            continue;
          }
          const name = jsxAttrName(attr);
          if (Option.isNone(name)) continue;

          if (name.value === "className") {
            const val = jsxAttrStringValue(attr);
            if (Option.isSome(val) && RAW_COLOR_UTILITY_PATTERN.test(val.value)) {
              context.report({
                node: attr,
                message:
                  "Avoid raw text-white/text-black/bg-white/bg-black utilities; use semantic tokens like text-primary-foreground or bg-card.",
              });
            }
          }

          if (isPressable) {
            if (name.value === "accessibilityRole") {
              const role = jsxAttrStringValue(attr);
              if (Option.isSome(role) && INTERACTIVE_ROLES.has(role.value)) {
                hasInteractiveRole = true;
              }
            }
            if (PRESS_HANDLER_PROPS.has(name.value)) {
              hasPressHandler = true;
            }
          }
        }

        if (isPressable && hasInteractiveRole && !hasPressHandler && !hasSpread) {
          context.report({
            node,
            message:
              "Interactive Pressable has no press handler (dead control). Wire onPress/onLongPress or remove the control.",
          });
        }
      },
    };
  },
});
