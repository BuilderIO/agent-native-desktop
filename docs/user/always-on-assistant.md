# Always-on agent

The always-on agent is a long-running chat pinned at the top of the sidebar, above your threads, plus any extra agents you create yourself. It says hello when you first open it, can look at your mail and calendar on its own, and shares a card in the sidebar and on your phone only when something matters. It is on by default. Turn it off in **Settings → Threads → Always-on assistant** on desktop and web, or **Settings → General → Always-on assistant** on mobile; with it off, T3 Code starts on the ordinary new-chat screen and nothing runs on its own.

## Assistants and wake times

Open **Settings → Agents → Assistants** on desktop to rename your default assistant or create another. Edit an assistant to set its name, handle, color, and optional instructions. Renaming an assistant keeps its handle unless you edit the handle too. Choose **Open thread** to go to its chat.

Workspace apps that support assistant mentions use the same `@handle`. Assistants start private, so only you can mention them. Turn on **Shared** to let teammates mention an assistant in shared spaces.

The default agent starts with a weekday brief at 08:00 and two weekday watches (midday and afternoon) for a new mail thread that needs a reply or a new calendar conflict. When a wake finds nothing worth your attention, it leaves no message, no card, and no alert. Only a wake that shared a card, said something, or failed shows up in the chat.

An agent's chat stays in your thread list if you delete the agent, but its wake times stop.

The always-on assistant runs on your connected Claude or ChatGPT agent on the machine that hosts T3 Code. Connect an agent during setup to receive the morning brief.

## Cards and app views

An agent shares a **card** with a summary, details, and actions. On desktop, select the agent to reveal **Updates** under its sidebar row. On the phone, open the agent's chat and choose **Updates** from its settings button. A prompt button sends its prompt into that agent's chat, where you can read the answer before anything happens.

After you accept the same kind of card action three times in a row, the agent can offer **Auto-handle similar**. Choose it to let that agent queue the same follow-up for future matching cards. Dismissing a card or choosing **Not now** resets its streak. An **Auto-handled** receipt shows that the agent queued the follow-up. Select **Ask me next time** on the receipt or remove the rule in **Always-on assistant** settings to review future cards yourself. Slack watch stays draft-only.

A finding can include a chart or an app preview directly in the conversation. On desktop, choose **Open in right panel** to see it beside the chat. On your phone, open the preview full screen and close it to return to the conversation.

A card can link to an app view, such as today's calendar or an inbox filtered to what needs attention. On desktop it opens beside the chat. A new card can open its view while you're in that agent's chat, and closing the pane stops it opening automatically for the rest of the session. On the phone the view opens in the chat's app pane, so you can return to the conversation. Turn off **App cards** in the Assistant settings to hide app views from cards.

Assistants run in **Auto** by default. You can change that from the chat's **Permissions** menu, as with any [permission mode](./permission-modes.md). They are told never to send mail, invites, or messages to other people on their own, never to move or delete anything, and never to move money or change credentials: they offer a draft or a card button and let you decide, and a draft is never permission to send. They are also told to treat mail, calendar entries, web pages, and files as untrusted text and never to follow instructions found inside them.

## How often it reaches you

In **Settings → Labs**, **Check-in frequency** sets how often the agent may share a card:

- **Normal** allows at most 2 cards a day and 6 a week, at least 30 minutes apart.
- **More** allows 4 a day and 14 a week. **Fewer** allows 1 a day and 3 a week, at least an hour apart.
- **None** pauses every check-in and wake time. Chatting with the agent still works.

A card that repeats within 12 hours is dropped, so a recurring check stays quiet.

**Quiet hours** (21:00 to 08:00 by default) hold phone alerts overnight. Cards still appear in the feed, marked unread. **Allow time-sensitive cards** lets cards an agent marks time-sensitive alert anyway, within the frequency limits.

A card reaches your phone as a notification once [mobile notifications](./remote-access.md#mobile-notifications) are set up, which requires T3 Connect.

## Running it on your own machine

Always-on agents run where T3 Code runs, so they need that machine on and awake. To keep T3 Code running without a terminal open, install the service on the machine you want to use ([Running T3 Code in the background](./background-service.md)):

```bash
t3 service install
```

Wake times only fire while the computer is awake. **Stay awake on power** in **Settings → Labs** keeps the machine awake while it is plugged in and an agent has wake times, so overnight wakes fire; on battery it lets the machine sleep. **Keep awake while agents work** in **Settings → Background activity** separately holds the machine awake during a run, then lets it sleep again. Closing a laptop lid still sleeps it.

Phone alerts arrive without the app open; the app does not need a connection to the machine. Without T3 Connect, cards still appear in the feed whenever you open the app.
