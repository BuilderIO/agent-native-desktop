import { getMessages, mSource, onLocaleChange, type M, type Msg } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

let currentMessages: M = mSource;
const refreshMessages = () => {
  void getMessages()
    .then((next) => {
      currentMessages = next;
    })
    .catch(() => undefined);
};
onLocaleChange(refreshMessages);
refreshMessages();

/** Resolves a `msg()` message in the active locale outside React (fork boundary shim over GT samsara.21). */
export const m = ((message, values) => currentMessages(message, values)) as M;
