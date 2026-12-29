import {
  DESKTOP_ORIGIN_ALLOWLIST,
  LABS_ORIGIN,
  desktopWorkspaces,
  reportWorkspaceAccount,
  subscribeWorkspaceAccountChanges,
  resolveWorkspaceApps,
  withDispatchPane,
  workspaceAccountKey,
} from "@agent-native/shell";
import { openSyncAccount, watchPersonalLibrary } from "../launcher/personalLibrary";
import { markStoreStep } from "~/lib/storeMilestones";
import type { DesktopPreviewAccount } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import {
  CircleUserRoundIcon,
  LogInIcon,
  LogOutIcon,
  SettingsIcon,
  ChartNoAxesColumnIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import { SidebarMenuButton } from "../ui/sidebar";

const DISPATCH_ENTRY = resolveWorkspaceApps(
  withDispatchPane(desktopWorkspaces()),
  DESKTOP_ORIGIN_ALLOWLIST,
).entries.find((entry) => entry.catalogId === "dispatch");

export function LauncherAccount({
  settings,
  usage,
}: {
  readonly settings: () => void;
  readonly usage: () => void;
}) {
  const gt = useGT();
  const id = usePrimaryEnvironmentId();
  const bridge = window.desktopBridge?.preview;
  const [account, setAccount] = useState<DesktopPreviewAccount>({ status: "unavailable" });
  const signedIn = account.status === "signed-in" ? account.email : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync only while the matching Dispatch account is signed in.
  useEffect(() => (signedIn && id ? watchPersonalLibrary() : undefined), [signedIn, id]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [broken, setBroken] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The hosted session may change while another app owns focus.
  useEffect(() => {
    if (!bridge || !id || !DISPATCH_ENTRY || busy) return;
    const entry = DISPATCH_ENTRY;
    let version = 0;
    const check = () => {
      version += 1;
      const request = version;
      void bridge.readAgentNativeAccount(id, entry.profileId, entry.url).then(
        (next) => {
          if (version === request) {
            if (next.status === "signed-in") {
              markStoreStep("signed-in-session");
              reportWorkspaceAccount(LABS_ORIGIN, workspaceAccountKey(next.email));
            } else if (next.status === "signed-out") {
              reportWorkspaceAccount(LABS_ORIGIN, null);
            }
            setAccount(next);
            setBroken(false);
          }
        },
        () => {
          if (version === request) setAccount({ status: "unavailable" });
        },
      );
    };
    const unsubscribe = subscribeWorkspaceAccountChanges(({ origin, account: next, changed }) => {
      if (origin === LABS_ORIGIN && (next || changed)) check();
    });
    check();
    window.addEventListener("focus", check);
    return () => {
      unsubscribe();
      version += 1;
      window.removeEventListener("focus", check);
    };
  }, [bridge, id, busy]);
  const user = account.status === "signed-in" ? account : null;
  const label = user?.name || user?.email || gt`Agent-Native`;
  async function logout() {
    if (!id || !bridge?.signOutAgentNativeAccount || !DISPATCH_ENTRY || busy) return;
    setBusy(true);
    try {
      const result = await bridge.signOutAgentNativeAccount(
        id,
        DISPATCH_ENTRY.profileId,
        DISPATCH_ENTRY.url,
      );
      setFailed(result.status !== "signed-out");
      if (result.status === "signed-out") {
        reportWorkspaceAccount(LABS_ORIGIN, null);
        setAccount(result);
      }
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }
  return (
    <div className="min-w-0 flex-1">
      <Menu>
        <MenuTrigger render={<SidebarMenuButton aria-label={label} disabled={busy} />}>
          {user?.image && !broken ? (
            <img
              className="size-6 rounded-full"
              referrerPolicy="no-referrer"
              onError={() => setBroken(true)}
              alt=""
              src={user.image}
            />
          ) : user ? (
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground text-xs font-medium text-background">
              {label.slice(0, 1).toUpperCase()}
            </span>
          ) : (
            <CircleUserRoundIcon />
          )}
          <span className="truncate">{label}</span>
        </MenuTrigger>
        <MenuPopup side="top" align="start" className="min-w-52">
          {user ? (
            <div className="max-w-64 truncate px-2 py-1.5 text-xs text-muted-foreground">
              {user.email}
            </div>
          ) : null}
          {account.status === "signed-out" && DISPATCH_ENTRY && (
            <MenuItem onClick={() => void openSyncAccount()}>
              <LogInIcon />
              {gt`Sign in`}
            </MenuItem>
          )}
          <MenuItem onClick={settings}>
            <SettingsIcon />
            {gt`Settings`}
          </MenuItem>
          <MenuItem onClick={usage}>
            <ChartNoAxesColumnIcon />
            {gt`Usage`}
          </MenuItem>
          {user && bridge?.signOutAgentNativeAccount ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={() => void logout()}>
                <LogOutIcon />
                {gt`Log out`}
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      {failed ? (
        <p role="alert" className="text-xs text-destructive">
          {gt`Could not log out. Try again.`}
        </p>
      ) : null}
    </div>
  );
}
