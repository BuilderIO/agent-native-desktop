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
  Window extends MainWindow,
>(options: {
  readonly meetingOrigin: string;
  readonly mainWindow: () => Window | null;
  readonly fromId: (id: number) => GuestContents<Session, Frame> | undefined;
  readonly bindingEpoch: () => number;
  readonly isLive: () => boolean;
  readonly ownsGuest: (url: string, origin: string, session: Session) => boolean;
  readonly sessionFor: (session: Session, origin: string) => Session;
  readonly selectSession: () => Session | undefined;
  readonly selectedNote: () => string;
  readonly noteForUrl: (url: string) => string | undefined;
  readonly isWindowVisible: (window: Window) => boolean;
  readonly isVisibleGuest: (
    contents: GuestContents<Session, Frame>,
    noteId: string,
  ) => Promise<boolean>;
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
  const authorize = (sender: MeetingPageRecordingSender, noteId: string): (() => boolean) => {
    if (sender.senderFrame == null) throw new Error("Untrusted meeting recording sender");
    const contents = options.fromId(sender.sender.id);
    const guestCurrent = bindGuest(contents, sender.senderFrame);
    const current = () =>
      guestCurrent() &&
      !!contents &&
      options.noteForUrl(contents.mainFrame.url) === noteId &&
      options.selectedNote() === noteId;
    if (!current()) throw new Error("Untrusted meeting recording sender");
    return current;
  };
  return {
    bindGuest,
    authorize,
    async authorizeCalendar(sender: MeetingPageRecordingSender, noteId: string) {
      if (sender.senderFrame == null) throw new Error("Untrusted meeting recording sender");
      const contents = options.fromId(sender.sender.id);
      const guestCurrent = bindGuest(contents, sender.senderFrame);
      const main = options.mainWindow();
      const current = () =>
        guestCurrent() &&
        !!main &&
        options.isWindowVisible(main) &&
        !!contents &&
        options.noteForUrl(contents.mainFrame.url) === noteId;
      if (
        !contents ||
        !current() ||
        !(await options.isVisibleGuest(contents, noteId)) ||
        !current()
      )
        throw new Error("Meeting note is not visible");
      return current;
    },
  };
}
