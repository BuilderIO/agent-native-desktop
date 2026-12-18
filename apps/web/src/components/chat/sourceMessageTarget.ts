import { createContext } from "react";

export const SourceMessageTarget = createContext<{
  messageId: string;
  attach: (element: HTMLDivElement | null) => void;
} | null>(null);
