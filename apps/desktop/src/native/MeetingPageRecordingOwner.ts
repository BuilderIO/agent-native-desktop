export interface MeetingPageRecordingSender<Frame extends object = object> {
  readonly sender: { readonly id: number };
  readonly senderFrame?: Frame | null;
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
  readonly selectSession: () => Session;
  readonly selectedNote: () => string;
}) {
  return {
    authorize(sender: MeetingPageRecordingSender<Frame>, noteId: string): () => boolean {
      const main = options.mainWindow();
      const contents = options.fromId(sender.sender.id);
      const frame = sender.senderFrame;
      const epoch = options.bindingEpoch();
      const current = () =>
        options.isLive() &&
        epoch === options.bindingEpoch() &&
        !!main &&
        !main.isDestroyed() &&
        options.mainWindow() === main &&
        !!contents &&
        !contents.isDestroyed() &&
        contents.getType() === "webview" &&
        contents.hostWebContents === main.webContents &&
        frame != null &&
        !frame.isDestroyed() &&
        frame === contents.mainFrame &&
        options.ownsGuest(frame.url, options.meetingOrigin, contents.session) &&
        options.sessionFor(contents.session, options.meetingOrigin) === options.selectSession() &&
        options.selectedNote() === noteId;
      if (!current()) throw new Error("Untrusted meeting recording sender");
      return current;
    },
  };
}
