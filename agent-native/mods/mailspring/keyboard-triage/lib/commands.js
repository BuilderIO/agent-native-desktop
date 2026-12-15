// Each entry dispatches an existing Mailspring command; the palette adds no mail behavior of its own.
const COMMANDS = [
  { label: "Archive", command: "core:archive-item", hint: "E" },
  { label: "Move to Trash", command: "core:delete-item", hint: "#" },
  { label: "Star or unstar", command: "core:star-item", hint: "S" },
  { label: "Mark as read", command: "core:mark-as-read", hint: "Shift+I" },
  { label: "Mark as unread", command: "core:mark-as-unread", hint: "Shift+U" },
  { label: "Snooze", command: "core:snooze-item", hint: "Z" },
  { label: "Reply", command: "core:reply", hint: "R" },
  { label: "Reply all", command: "core:reply-all", hint: "A" },
  { label: "Forward", command: "core:forward", hint: "F" },
  { label: "Archive and open next", command: "core:remove-and-next", hint: "[" },
  { label: "Archive and open previous", command: "core:remove-and-previous", hint: "]" },
  { label: "Next conversation", command: "core:next-item", hint: "J" },
  { label: "Previous conversation", command: "core:previous-item", hint: "K" },
  { label: "Undo", command: "core:undo", hint: "Cmd+Z" },
  { label: "Search mail", command: "core:focus-search", hint: "/" },
  { label: "New message", command: "keyboard-triage:compose", hint: "C" },
  { label: "Go to Inbox", command: "navigation:go-to-inbox", hint: "G I" },
  { label: "Go to Unread", command: "navigation:go-to-unread", hint: "G U" },
  { label: "Go to Starred", command: "navigation:go-to-starred", hint: "G S" },
  { label: "Go to Sent", command: "navigation:go-to-sent", hint: "G T" },
  { label: "Go to Drafts", command: "navigation:go-to-drafts", hint: "G D" },
];

function filterCommands(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return COMMANDS;
  return COMMANDS.filter(({ label }) => {
    const text = label.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

module.exports = { COMMANDS, filterCommands };
