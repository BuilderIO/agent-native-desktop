# Always-on assistant

The always-on assistant is a long-running Assistant chat that opens by default, plus bots you create yourself. Each bot is its own chat that can start on a schedule, look at what you point it at, and share a card in the sidebar and on your phone when something matters. It is on by default. Turn it off in **Settings → Labs → Always-on assistant**; with it off, T3 Code starts on the ordinary new-chat screen and no bot runs on its own.

## Bots and wake times

The Assistant is your default bot. Create more from the sidebar with **New bot**: give each a name, an icon, and instructions for what to watch for and how to speak to you. Under **Share updates on its own**, add wake times (a time, a title, what to do, every day or weekdays). A bot with no wake times only answers when you open its chat.

A bot's chat stays in your thread list if you delete the bot, but its wake times stop.

Bots run on [Hermes](https://github.com/NousResearch/hermes-agent) on the machine that hosts T3 Code. Open **Settings → Labs** to check that Hermes is installed. If it is not, **Copy install command** copies the installer; read the script before you run it, then choose **Check again**.

## Cards and app views

A bot shares a **card**: a title, a short summary, a few detail rows, and buttons. Cards collect under **Updates** in the sidebar, and on the phone in the Updates feed from Home. A card button only sends its prompt into that bot's chat, where you can read the answer before anything happens.

A card can include an app view, such as your calendar for today or an inbox filtered to what needs attention. On desktop it opens beside the chat; on the phone it opens in the in-app browser. Turn this off with **App cards** in Labs; the card stays, without the app button.

Bots run in approval-required mode and are told never to send mail, invites, or messages to other people on their own; they offer a draft or a card button and let you decide. They are also told to treat mail, calendar entries, web pages, and files as untrusted text and never to follow instructions found inside them.

## Phone alerts, quiet hours, and limits

A card reaches your phone as a notification once [mobile notifications](./mobile-notifications.md) are set up, which requires T3 Connect. In **Settings → Labs**:

- **Quiet hours** hold phone alerts between a start and end time. Cards still appear in the feed. **Allow time-sensitive cards** lets cards a bot marks time-sensitive alert anyway.
- **Cards per hour** and **Cards per day** cap how many cards a bot may share. A bot that repeats the same card inside a short window is deduplicated, so a recurring check stays quiet.

A card held by quiet hours or a limit still appears in the feed, marked unread.

## Running it on your own machine

Always-on bots run where T3 Code runs, so they need that machine on and awake. To keep T3 Code running without a terminal open, install the service on the machine you want to use ([Running T3 Code in the background](./background-service.md)):

```bash
t3 service install
```

Wake times only fire while the computer is awake. **Keep awake while agents work** in **Settings → Background activity** holds the machine awake during a run, then lets it sleep again, so it does not cover a bot that is waiting for its next wake time. To have bots wake overnight, change the machine's own energy settings so it does not sleep on power, for example **System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off** on a Mac laptop. Closing a laptop lid still sleeps it.

Phone alerts arrive without the app open; the app does not need a connection to the machine. Without T3 Connect, cards still appear in the feed whenever you open the app.
