export interface MeetingPageRecordingSender {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}

type MainWindow = {
  isDestroyed(): boolean;
  webContents: object;
};

type MainFrame = {
  isDestroyed(): boolean;
  url: string;
};

type GuestContents<Session extends object, Frame extends MainFrame> = {
  isDestroyed(): boolean;
  getType(): string;
  hostWebContents: object | null;
  mainFrame: Frame;
  session: Session;
};

export function createMeetingPageRecordingOwner<
  Session extends object,
  Frame extends MainFrame,
>(options: {
  readonly meetingOrigin: string;
  readonly mainWindow: () => MainWindow | null;
  readonly fromId: (id: number) => GuestContents<Session, Frame> | undefined;
  readonly bindingEpoch: () => number;
  readonly isLive: () => boolean;
  readonly ownsGuest: (url: string, origin: string, session: Session) => boolean;
  readonly sessionFor: (session: Session, origin: string) => Session;
  readonly selectSession: () => Session | undefined;
  readonly selectedNote: () => string;
}) {
  const bindGuest = (
    contents: GuestContents<Session, Frame> | undefined,
    senderFrame?: unknown,
  ) => {
    const main = options.mainWindow();
    const epoch = options.bindingEpoch();
    return () =>
      options.isLive() &&
      epoch === options.bindingEpoch() &&
      !!main &&
      !main.isDestroyed() &&
      options.mainWindow() === main &&
      !!contents &&
      !contents.isDestroyed() &&
      contents.getType() === "webview" &&
      contents.hostWebContents === main.webContents &&
      (senderFrame === undefined || senderFrame === contents.mainFrame) &&
      !contents.mainFrame.isDestroyed() &&
      options.ownsGuest(contents.mainFrame.url, options.meetingOrigin, contents.session) &&
      options.sessionFor(contents.session, options.meetingOrigin) === options.selectSession();
  };
  return {
    bindGuest,
    authorize(sender: MeetingPageRecordingSender, noteId: string): () => boolean {
      if (sender.senderFrame == null) throw new Error("Untrusted meeting recording sender");
      const guestCurrent = bindGuest(options.fromId(sender.sender.id), sender.senderFrame);
      const current = () => guestCurrent() && options.selectedNote() === noteId;
      if (!current()) throw new Error("Untrusted meeting recording sender");
      return current;
    },
  };
}
