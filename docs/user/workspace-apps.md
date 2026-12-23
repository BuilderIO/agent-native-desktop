# Workspace apps and the agent

Your workspace apps, such as Mail, Calendar, Tasks and Docs, open inside the desktop
app. The agent in any thread can read them and act in them for you, so you can ask for "archive
the newsletters from this week" or "turn the action items in today's notes into tasks" from the
chat.

## Navigate between apps

Use the sidebar button next to the window controls to hide or show navigation. Recent lists
apps alongside conversations. Use the tabs above the app to switch apps within a conversation.
Choose **+** there to open another app. Closing the app pane keeps its tabs available.

**Apps & Mods → Mods** shows mods for your apps first. Choose **All apps** to see the full catalog or
select a single app from the dropdown.

## Open T3 in another window or as a Mac app

In the T3 toolbar, choose **… → Open in new window** to use your current Agent Native session
in a separate window.

On an Apple silicon Mac, install Agent Native in Applications and open T3. Choose **… → Install
as Mac app**, then **… → Open Mac app**. The standalone app appears as **T3 (Custom)** in
your home folder’s Applications folder. It has its own profile, so sign in on first launch.
Your original T3 installation stays in place. The installed app uses T3’s desktop runtime.
Sign in to T3 Connect to discover your machines in **Settings → Environments**. The embedded
view and its pop-out run the local web client in a separate session. They do not share the Mac
app’s login. A display name in T3 does not set up SSH or grant agents access to other machines.

Agent Native manages the custom build's updates. The first native install downloads a verified
desktop release. Kept client changes are bundled with the desktop app, so only keep changes
you trust with your desktop permissions. Preview builds stay in the embedded view.

Drag the app to the Dock for quick access. If you already have a Desktop shortcut, **… → Remove
from Desktop** removes only the shortcut.

Kept changes take effect the next time you launch the standalone app. While Agent Native is
running, launching T3 also checks whether a scheduled update is due. Go to **Apps & Mods → Installed →
Recent activity** and choose **Open chat** for details or help with a failed install.

## What runs on this Mac

Check the app’s detail in Apps & Mods before you install. A native app runs in its own window.
A local web build runs inside Agent Native. GitHub imports use the project's static web build
and cannot supply a missing backend, OS integration or desktop login. If a build requires one
of those features, use the project's native installation or a dedicated launcher for that app.
The preview and the installed app can have separate data. Save your work before switching.

## Publish a saved app

In **My Apps**, right-click a saved app and choose **Publish app**, or use **… → Publish app**
inside the app. Your agent prepares a description, an icon, two screenshots and a setup recipe
in the app’s chat. Choose **View files** to inspect the listing and check the account and
destination before sending anything. Close the listing to keep working.

**Submit for review** sends the saved app files and listing privately to reviewers.
After approval, **Publish on GitHub** is a separate choice that makes those files public.
For an existing public GitHub import, reviewers receive the listing and the public repository
link. Private GitHub imports cannot be listed.

## Work beside an app

With a workspace Mail or Calendar app, Codex and Claude chats use it instead of the model’s own
Gmail or Google Calendar connector. This is on by default. Change **Use my workspace Mail and
Calendar instead of the model’s own connectors** under **Settings → Providers → Workspace apps**;
the change applies when a chat next starts or resumes. Other connectors stay available.

Drag the right edge of the chat pane to resize it. Close chat with the **×** in its upper
right corner to give the app the full window.

With an app open, press `mod+.` to dock the chat beside it, and again to give the app the full
width. The shortcut works from the app page too. Change it under **Settings → Keybindings**
(**App: Toggle Chat Beside App**).

A message you send while docked tells the agent which app, page and selection you have open. The
message shows a chip naming what was shared.

When you ask from a normal thread instead, an app the agent opens lands in a pane beside the
conversation. Open app panes re-read their data after the agent acts, so its changes usually show
without a reload.

The first time the agent uses an app, it connects with the account you are already signed in to
in that app.

Highlight text in a workspace app or select a layer in PhotoCraft to include it in your next
message. Use the × on the selection to leave it out. Text selections include up to 2,000 characters.

When the agent needs visual context, it can take a screenshot of the app pane beside the chat.
Sending a message no longer attaches a screenshot automatically. Other apps and the chat itself
stay outside the capture.

## What the agent asks before doing

The agent asks you before an app action that reaches other people or cannot be undone:

- sending, replying to or forwarding a message
- deleting or trashing something
- inviting people to an event, or changing an event in a way that notifies its guests
- sharing, posting, commenting or publishing

The request appears in the thread with the app, the action and exactly what will be sent. Choose
**Approve** or **Deny**. An approval covers that one action with those exact details; if the
agent changes anything, it has to ask again.
On web and desktop, requests summarize the action, its recipients and other supplied details, and
the time left to decide; expand **Details** to inspect the exact tool and full arguments.

Everything else runs without asking: reading, searching, drafting, archiving, labelling, and
creating or editing your own notes and tasks.

A few things to know:

- This is separate from [permission modes](permission-modes.md). A thread on **Full access**
  still asks before these app actions.
- A request expires after five minutes. Ask the agent again to get a new one.
- Restarting the server clears requests that are waiting.
- Pending requests are kept by the machine that runs the thread, so the same request shows on
  every web or desktop client connected to it.
