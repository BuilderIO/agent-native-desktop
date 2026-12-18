import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { SelectButton } from "../ui/select";

type Choice = { readonly id: string; readonly name: string };

export function AppFilterPicker(props: {
  readonly value: string;
  readonly apps: ReadonlyMap<string, string>;
  readonly onChange: (id: string) => void;
  readonly icon?: (id: string) => ReactNode;
  readonly align?: "start" | "end";
  readonly variant?: "default" | "ghost";
  readonly className?: string;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const all: Choice = { id: "all", name: gt("All apps") };
  const items = [
    all,
    ...[...props.apps]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
  const needle = query.trim().toLocaleLowerCase();
  const filtered = needle
    ? items.filter((item) => item.name.toLocaleLowerCase().includes(needle))
    : items;
  const selected = items.find((item) => item.id === props.value) ?? all;
  return (
    <Combobox
      items={items}
      filteredItems={filtered}
      autoHighlight
      itemToStringLabel={(item) => item.name}
      isItemEqualToValue={(a, b) => a.id === b.id}
      value={selected}
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
      onValueChange={(item) => {
        if (item && item.id !== props.value) props.onChange(item.id);
      }}
    >
      <ComboboxTrigger
        aria-label={gt("Filter by app")}
        render={
          <SelectButton
            size="sm"
            variant={props.variant ?? "default"}
            className={props.className}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          {selected.id !== "all" && props.icon?.(selected.id)}
          <span className="truncate">{selected.name}</span>
        </span>
      </ComboboxTrigger>
      <ComboboxPopup align={props.align ?? "start"} className="w-64">
        <ComboboxSearchInput
          aria-label={gt("Search apps")}
          placeholder={gt("Search apps")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>
          <T>No matching apps.</T>
        </ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-80">
          {(item: Choice) => (
            <ComboboxItem key={item.id} value={item} selectedFill={false}>
              {item.id !== "all" && props.icon?.(item.id)}
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              {item.id === selected.id ? <CheckIcon className="ml-auto" /> : null}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
