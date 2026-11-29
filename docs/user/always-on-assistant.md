# Always-on agent

The always-on agent is a long-running chat pinned at the top of the sidebar, above your threads, plus any extra agents you create yourself. It says hello when you first open it, can look at your mail and calendar on its own, and shares a card in the sidebar and on your phone only when something matters. It is on by default. Turn it off in **Settings → Labs → Always-on assistant**; with it off, T3 Code starts on the ordinary new-chat screen and nothing runs on its own.

## Agents and wake times

The starred **Agent** is your default. Create more from the sidebar with **New bot**: give each a name, an icon, and instructions for what to watch for and how to speak to you. Under **Share updates on its own**, add wake times (a time, a title, what to do, every day or weekdays). An agent with no wake times only answers when you open its chat.

The default agent starts with a weekday brief at 08:00 and two weekday watches (midday and afternoon) for a new mail thread that needs a reply or a new calendar conflict. When a wake finds nothing worth your attention, it leaves no message, no card, and no alert. Only a wake that shared a card, said something, or failed shows up in the chat.

An agent's chat stays in your thread list if you delete the agent, but its wake times stop.

Agents run on [Hermes](https://github.com/NousResearch/hermes-agent) on the machine that hosts T3 Code. Open **Settings → Labs** to check that Hermes is installed. If it is not, **Copy install command** copies the installer; read the script before you run it, then choose **Check again**.

## Cards and app views

An agent shares a **card**: a title, a short summary, a few detail rows, and buttons. Cards collect under **Updates** in the sidebar, and on the phone in the Updates feed from Home. A card button only sends its prompt into that agent's chat, where you can read the answer before anything happens.

A card can include an app view, such as your calendar for today or an inbox filtered to what needs attention. On desktop it opens beside the chat; on the phone it opens in the in-app browser. Turn this off with **App cards** in Labs; the card stays, without the app button.

Agents run in approval-required mode. They are told never to send mail, invites, or messages to other people on their own, never to move or delete anything, and never to move money or change credentials: they offer a draft or a card button and let you decide, and a draft is never permission to send. They are also told to treat mail, calendar entries, web pages, and files as untrusted text and never to follow instructions found inside them.

## How often it reaches you

In **Settings → Labs**, **Check-in frequency** sets how often the agent may share a card:

- **Normal** allows at most 2 cards a day and 6 a week, at least 30 minutes apart.
- **More** allows 4 a day and 14 a week. **Fewer** allows 1 a day and 3 a week, at least an hour apart.
- **None** pauses every check-in and wake time. Chatting with the agent still works.

A card that repeats within 12 hours is dropped, so a recurring check stays quiet.

**Quiet hours** (21:00 to 08:00 by default) hold phone alerts overnight. Cards still appear in the feed, marked unread. **Allow time-sensitive cards** lets cards an agent marks time-sensitive alert anyway, within the frequency limits.

A card reaches your phone as a notification once [mobile notifications](./mobile-notifications.md) are set up, which requires T3 Connect.

## Running it on your own machine

Always-on agents run where T3 Code runs, so they need that machine on and awake. To keep T3 Code running without a terminal open, install the service on the machine you want to use ([Running T3 Code in the background](./background-service.md)):

```bash
t3 service install
```

Wake times only fire while the computer is awake. **Keep awake while agents work** in **Settings → Background activity** holds the machine awake during a run, then lets it sleep again, so it does not cover an agent that is waiting for its next wake time. To have agents wake overnight, change the machine's own energy settings so it does not sleep on power, for example **System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off** on a Mac laptop. Closing a laptop lid still sleeps it.

Phone alerts arrive without the app open; the app does not need a connection to the machine. Without T3 Connect, cards still appear in the feed whenever you open the app.
