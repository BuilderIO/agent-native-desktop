// Electron IPC preserves the message, but drops Error.cause and custom fields.
export const downloadErrors = {
  dns: "Can't reach the download address. The server name couldn't be found.",
  proxy: "Can't reach the download address. Check your proxy settings.",
  tls: "Can't reach the download address. A secure connection couldn't be established.",
  timeout: "Can't reach the download address. The connection timed out.",
  offline: "Can't reach the download address. Check your internet connection.",
  connection: "Can't reach the download address. Check your connection and try again.",
};

export function connectionFailure(message: string) {
  for (const [reason, text] of Object.entries(downloadErrors)) {
    if (message === text) return reason as keyof typeof downloadErrors;
  }
  return undefined;
}
