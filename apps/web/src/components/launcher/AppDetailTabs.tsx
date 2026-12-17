import { Tabs } from "@base-ui/react/tabs";
import { useGT } from "gt-react";
import { type ReactNode, useContext } from "react";
import { StoreShare } from "./StoreShare";

const tabStyle =
  "inline-flex min-h-10 items-center rounded-lg px-5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-background data-active:text-foreground data-active:shadow-sm";

export function AppDetailTabs({
  name,
  children,
  mods,
}: {
  name: string;
  children: ReactNode;
  mods: ReactNode;
}) {
  const gt = useGT();
  const store = useContext(StoreShare);
  return (
    <Tabs.Root
      defaultValue={store?.mod ? "mods" : "overview"}
      onValueChange={() => store?.clearMod()}
      className="space-y-5"
    >
      <Tabs.List
        aria-label={name}
        activateOnFocus
        className="flex w-fit max-w-full rounded-xl bg-muted p-1"
      >
        <Tabs.Tab value="overview" className={tabStyle}>
          {gt("Overview")}
        </Tabs.Tab>
        <Tabs.Tab value="mods" className={tabStyle}>
          {gt("Mods")}
        </Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="overview" className="space-y-5">
        {children}
      </Tabs.Panel>
      <Tabs.Panel value="mods" className="space-y-5">
        {mods}
      </Tabs.Panel>
    </Tabs.Root>
  );
}
