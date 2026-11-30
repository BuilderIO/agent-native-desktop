export interface SlackWatchFixtureMessage {
  readonly ts: string;
  readonly text: string;
  readonly user?: string;
  readonly threadTs?: string;
}

export interface SlackWatchFixtureWorkspace {
  readonly channels: Readonly<
    Record<string, { readonly messages: ReadonlyArray<SlackWatchFixtureMessage> }>
  >;
}

/** Recorded workspace for tests only; never used in production paths. */
export const SLACK_WATCH_FIXTURE: SlackWatchFixtureWorkspace = {
  channels: {
    C_TRUST_FIXTURE: {
      messages: [
        {
          ts: "1732900800.000100",
          user: "U_ALICE",
          text: "Can someone summarize what we decided on the rollout plan?",
        },
        {
          ts: "1732900900.000200",
          user: "U_BOB",
          text: "I think we ship read-only channel watch first, then posting after explicit opt-in.",
        },
      ],
    },
  },
};
