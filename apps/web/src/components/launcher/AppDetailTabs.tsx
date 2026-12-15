import { Tabs } from "@base-ui/react/tabs";
import { useGT } from "gt-react";
import { BotIcon, PuzzleIcon } from "lucide-react";
import type { ReactNode } from "react";

const tabStyle =
  "inline-flex min-h-10 items-center gap-2 rounded-lg px-5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-background data-active:text-foreground data-active:shadow-sm";

export function AppDetailTabs({
  name,
  children,
  mods,
  agents,
}: {
  name: string;
  children: ReactNode;
  mods: ReactNode;
  agents?: ReactNode;
}) {
  const gt = useGT();
  return (
    <Tabs.Root defaultValue="overview" className="space-y-5">
      <Tabs.List
        aria-label={name}
        activateOnFocus
        className="flex w-fit max-w-full rounded-xl bg-muted p-1"
      >
        <Tabs.Tab value="overview" className={tabStyle}>
          {gt("Overview")}
        </Tabs.Tab>
        <Tabs.Tab value="mods" className={tabStyle}>
          <PuzzleIcon className="size-4" />
          {gt("Mods")}
        </Tabs.Tab>
        {agents ? (
          <Tabs.Tab value="agents" className={tabStyle}>
            <BotIcon className="size-4" />
            {gt("Agents")}
          </Tabs.Tab>
        ) : null}
      </Tabs.List>
      <Tabs.Panel value="overview" className="space-y-5">
        {children}
      </Tabs.Panel>
      <Tabs.Panel value="mods" className="space-y-5">
        {mods}
      </Tabs.Panel>
      {agents ? (
        <Tabs.Panel value="agents" className="space-y-5">
          {agents}
        </Tabs.Panel>
      ) : null}
    </Tabs.Root>
  );
}
