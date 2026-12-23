import { getMessages, mSource, onLocaleChange, type M } from "gt-react-native";

export type MessageResolver = M;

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
