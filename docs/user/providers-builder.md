# Builder.io

Builder.io is a provider in Settings > Providers. There is no setup screen on first launch: open a chat, and when no provider is connected the composer shows **Connect AI**, which opens that list.

## Connect

1. Select **Builder.io** and choose **Connect**.
2. The first time, Agent-Native sets up what Builder.io runs on. This installs one pinned package with npm, so Node.js 22 or newer must be available on the computer.
3. Your browser opens Builder.io. Sign in and approve access; the page then returns to Agent-Native on a local address.
4. Builder.io models appear in the model picker.

The account key is stored in the server's secret store. The agent process never receives it: it talks to a local proxy that adds the key to each request.

## Disconnect

Select **Builder.io** and choose **Disconnect**. This removes the connection and forgets the key. The next start does not bring it back.

## If it needs attention

**Needs attention** means Builder.io is not responding. Choose **Reconnect**; this repeats setup and sign-in.
