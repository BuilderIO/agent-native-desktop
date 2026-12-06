import {
  getExternalAssistantProvider,
  type AlwaysOnBot,
  type AlwaysOnBotColor,
  type AlwaysOnExternalProvider,
} from "@t3tools/contracts";

import { cn } from "../../lib/utils";

export const BOT_COLORS = {
  blue: "bg-blue-500",
  green: "bg-green-500",
  amber: "bg-amber-500",
  violet: "bg-violet-500",
  pink: "bg-pink-500",
} satisfies Record<AlwaysOnBotColor, string>;

const AVATAR_SURFACES = {
  blue: "bg-blue-500/15 text-blue-950 dark:bg-blue-500/20 dark:text-blue-50",
  green: "bg-emerald-500/15 text-emerald-950 dark:bg-emerald-500/20 dark:text-emerald-50",
  amber: "bg-amber-500/15 text-amber-950 dark:bg-amber-500/20 dark:text-amber-50",
  violet: "bg-violet-500/15 text-violet-950 dark:bg-violet-500/20 dark:text-violet-50",
  pink: "bg-pink-500/15 text-pink-950 dark:bg-pink-500/20 dark:text-pink-50",
} satisfies Record<AlwaysOnBotColor, string>;

const PROVIDER_BADGE_STYLES = {
  "claude-code": "bg-amber-600 text-white",
  codex: "bg-blue-600 text-white",
  claude: "bg-orange-600 text-white",
  chatgpt: "bg-emerald-600 text-white",
  "grok-bot": "bg-violet-600 text-white",
  muse: "bg-pink-600 text-white",
} satisfies Record<AlwaysOnExternalProvider, string>;

const BOT_CRITTER_COUNT = 8;

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function critterIndexForSeed(seed: string): number {
  return hashSeed(seed) % BOT_CRITTER_COUNT;
}

export function randomAvatarSeed(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 14);
}

function CritterIllustration({ index }: { readonly index: number }) {
  switch (index) {
    case 0:
      // Raccoon with a tiny courier cap
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <circle cx="11" cy="13" r="4.5" fill="var(--color-slate-500)" />
          <circle cx="29" cy="13" r="4.5" fill="var(--color-slate-500)" />
          <circle cx="11" cy="13" r="2.2" fill="var(--color-slate-300)" />
          <circle cx="29" cy="13" r="2.2" fill="var(--color-slate-300)" />
          <ellipse cx="20" cy="23" rx="12" ry="10.5" fill="var(--color-slate-400)" />
          <path
            d="M9.5 21.5c2.2-2.2 5.4-2.2 7.5 0l3 2.5 3-2.5c2.1-2.2 5.3-2.2 7.5 0 0 3.2-2.5 5-5.6 5H15.1c-3.1 0-5.6-1.8-5.6-5z"
            fill="var(--color-slate-700)"
          />
          <ellipse cx="20" cy="26.5" rx="5.2" ry="3.8" fill="var(--color-slate-50)" />
          <circle cx="15" cy="22.2" r="1.7" fill="var(--color-white)" />
          <circle cx="25" cy="22.2" r="1.7" fill="var(--color-white)" />
          <circle cx="15.3" cy="22.2" r="0.9" fill="var(--color-slate-900)" />
          <circle cx="25.3" cy="22.2" r="0.9" fill="var(--color-slate-900)" />
          <ellipse cx="20" cy="25.2" rx="2" ry="1.3" fill="var(--color-slate-900)" />
          <path d="M12.5 13.5c2.5-4.5 12.5-4.5 15 0z" fill="var(--color-orange-600)" />
          <rect x="11" y="13" width="18" height="2.4" rx="1.2" fill="var(--color-orange-700)" />
        </svg>
      );
    case 1:
      // Fox with headphones
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <path d="M10 20L12.5 9.5l6.5 6.5z" fill="var(--color-orange-600)" />
          <path d="M30 20L27.5 9.5 21 16z" fill="var(--color-orange-600)" />
          <path d="M12 18l1.2-5 3.5 3.8z" fill="var(--color-orange-200)" />
          <path d="M28 18l-1.2-5-3.5 3.8z" fill="var(--color-orange-200)" />
          <path
            d="M9.5 17a10.5 10.5 0 0 1 21 0"
            fill="none"
            stroke="var(--color-slate-800)"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <ellipse cx="20" cy="23.5" rx="11.5" ry="9.5" fill="var(--color-orange-500)" />
          <path
            d="M10 25c2.8 4.8 6.5 7.5 10 7.5s7.2-2.7 10-7.5c-2.8-1.8-6.2-2.5-10-1.2-3.8-1.3-7.2-.6-10 1.2z"
            fill="var(--color-orange-50)"
          />
          <rect x="7" y="18.5" width="3.2" height="7" rx="1.6" fill="var(--color-slate-900)" />
          <rect x="29.8" y="18.5" width="3.2" height="7" rx="1.6" fill="var(--color-slate-900)" />
          <circle cx="15.5" cy="22.5" r="1.5" fill="var(--color-slate-900)" />
          <circle cx="24.5" cy="22.5" r="1.5" fill="var(--color-slate-900)" />
          <ellipse cx="20" cy="26" rx="2" ry="1.3" fill="var(--color-slate-900)" />
        </svg>
      );
    case 2:
      // Otter with warm cheeks
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <circle cx="10.5" cy="16" r="3.8" fill="var(--color-amber-900)" />
          <circle cx="29.5" cy="16" r="3.8" fill="var(--color-amber-900)" />
          <ellipse cx="20" cy="22.5" rx="12" ry="10.5" fill="var(--color-amber-800)" />
          <ellipse cx="20" cy="25.5" rx="8.2" ry="6.2" fill="var(--color-amber-100)" />
          <circle cx="15.2" cy="20.5" r="1.6" fill="var(--color-slate-900)" />
          <circle cx="24.8" cy="20.5" r="1.6" fill="var(--color-slate-900)" />
          <circle cx="12.5" cy="24.5" r="2" fill="var(--color-rose-300)" opacity="0.7" />
          <circle cx="27.5" cy="24.5" r="2" fill="var(--color-rose-300)" opacity="0.7" />
          <ellipse cx="20" cy="23.8" rx="2.3" ry="1.5" fill="var(--color-amber-950)" />
          <path
            d="M17.8 27c1.2 1.2 3.2 1.2 4.4 0"
            fill="none"
            stroke="var(--color-amber-950)"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );
    case 3:
      // Owl with round glasses
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <path d="M11 16L9.5 10l6 3.5z" fill="var(--color-violet-700)" />
          <path d="M29 16l1.5-6-6 3.5z" fill="var(--color-violet-700)" />
          <ellipse cx="20" cy="23" rx="11.8" ry="10.8" fill="var(--color-violet-600)" />
          <ellipse cx="20" cy="26.5" rx="7.5" ry="5.8" fill="var(--color-violet-100)" />
          <circle
            cx="15"
            cy="20.5"
            r="4.2"
            fill="var(--color-white)"
            stroke="var(--color-indigo-950)"
            strokeWidth="1.5"
          />
          <circle
            cx="25"
            cy="20.5"
            r="4.2"
            fill="var(--color-white)"
            stroke="var(--color-indigo-950)"
            strokeWidth="1.5"
          />
          <line
            x1="19.2"
            y1="20.5"
            x2="20.8"
            y2="20.5"
            stroke="var(--color-indigo-950)"
            strokeWidth="1.5"
          />
          <circle cx="15.3" cy="20.5" r="1.6" fill="var(--color-slate-900)" />
          <circle cx="24.7" cy="20.5" r="1.6" fill="var(--color-slate-900)" />
          <path d="M18.2 24.2L20 27l1.8-2.8z" fill="var(--color-amber-500)" />
        </svg>
      );
    case 4:
      // Frog with a bright scarf
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <circle cx="13.5" cy="15" r="5" fill="var(--color-green-500)" />
          <circle cx="26.5" cy="15" r="5" fill="var(--color-green-500)" />
          <circle cx="13.5" cy="15" r="2.8" fill="var(--color-white)" />
          <circle cx="26.5" cy="15" r="2.8" fill="var(--color-white)" />
          <circle cx="13.8" cy="15" r="1.3" fill="var(--color-slate-900)" />
          <circle cx="26.8" cy="15" r="1.3" fill="var(--color-slate-900)" />
          <ellipse cx="20" cy="24.5" rx="12.5" ry="9" fill="var(--color-green-500)" />
          <ellipse cx="20" cy="27.5" rx="8.8" ry="4.8" fill="var(--color-green-100)" />
          <path
            d="M14.5 25.2c2.2 2.2 8.8 2.2 11 0"
            fill="none"
            stroke="var(--color-green-900)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <rect x="10.5" y="31" width="19" height="3.8" rx="1.9" fill="var(--color-red-500)" />
        </svg>
      );
    case 5:
      // Cat with an artist beret
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <path d="M11 20L12 10.5l6.5 5z" fill="var(--color-pink-400)" />
          <path d="M29 20L28 10.5l-6.5 5z" fill="var(--color-pink-400)" />
          <ellipse cx="20" cy="23.5" rx="11.5" ry="9.8" fill="var(--color-pink-300)" />
          <ellipse
            cx="20"
            cy="12"
            rx="9"
            ry="3.6"
            fill="var(--color-pink-700)"
            transform="rotate(-10 20 12)"
          />
          <circle cx="15.5" cy="22.5" r="1.6" fill="var(--color-slate-900)" />
          <circle cx="24.5" cy="22.5" r="1.6" fill="var(--color-slate-900)" />
          <path d="M18.6 25.2L20 26.7l1.4-1.5z" fill="var(--color-pink-700)" />
          <path
            d="M17.5 28c1.2 1 3.8 1 5 0"
            fill="none"
            stroke="var(--color-pink-900)"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case 6:
      // Panda with a bow tie
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <circle cx="11" cy="13.5" r="4.2" fill="var(--color-slate-800)" />
          <circle cx="29" cy="13.5" r="4.2" fill="var(--color-slate-800)" />
          <ellipse
            cx="20"
            cy="22.5"
            rx="11.8"
            ry="10.2"
            fill="var(--color-slate-50)"
            stroke="var(--color-slate-300)"
            strokeWidth="1"
          />
          <ellipse
            cx="15"
            cy="21.5"
            rx="3.4"
            ry="4"
            fill="var(--color-slate-800)"
            transform="rotate(-14 15 21.5)"
          />
          <ellipse
            cx="25"
            cy="21.5"
            rx="3.4"
            ry="4"
            fill="var(--color-slate-800)"
            transform="rotate(14 25 21.5)"
          />
          <circle cx="15.3" cy="21" r="1.2" fill="var(--color-white)" />
          <circle cx="24.7" cy="21" r="1.2" fill="var(--color-white)" />
          <ellipse cx="20" cy="25.5" rx="2" ry="1.3" fill="var(--color-slate-900)" />
          <path d="M15.5 31.5l4.5 2-4.5 2zM24.5 31.5l-4.5 2 4.5 2z" fill="var(--color-blue-600)" />
        </svg>
      );
    default:
      // Corgi with a sunny bandana
      return (
        <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
          <path d="M10.5 19L11.5 8.5l7 7.5z" fill="var(--color-amber-600)" />
          <path d="M29.5 19L28.5 8.5l-7 7.5z" fill="var(--color-amber-600)" />
          <path d="M12.2 17.5l.8-5.5 3.6 4.2z" fill="var(--color-amber-100)" />
          <path d="M27.8 17.5l-.8-5.5-3.6 4.2z" fill="var(--color-amber-100)" />
          <ellipse cx="20" cy="23.5" rx="11.5" ry="9.5" fill="var(--color-amber-500)" />
          <path d="M16 15.5h8l2.2 10.5c-2.2 4.2-10.2 4.2-12.4 0z" fill="var(--color-amber-50)" />
          <circle cx="15.5" cy="22" r="1.5" fill="var(--color-slate-900)" />
          <circle cx="24.5" cy="22" r="1.5" fill="var(--color-slate-900)" />
          <ellipse cx="20" cy="25.2" rx="2.1" ry="1.4" fill="var(--color-slate-900)" />
          <path d="M12.5 30.8h15L20 36z" fill="var(--color-sky-500)" />
        </svg>
      );
  }
}

export function BotAvatar({
  bot,
  size = "md",
}: {
  readonly bot: Pick<AlwaysOnBot, "color" | "icon"> &
    Partial<Pick<AlwaysOnBot, "id" | "name" | "avatarSeed" | "externalProvider">>;
  readonly size?: "sm" | "md";
}) {
  const color = bot.color ?? "blue";
  const seed = bot.avatarSeed ?? bot.id ?? bot.name ?? bot.icon;
  const critterIndex = critterIndexForSeed(seed);
  const providerSpec = getExternalAssistantProvider(bot.externalProvider);

  return (
    <span
      className={cn(
        "relative grid shrink-0 place-items-center rounded-full ring-1 ring-border/50",
        size === "sm" ? "size-7" : "size-9",
        AVATAR_SURFACES[color],
      )}
    >
      <span className="size-full overflow-hidden rounded-full">
        <CritterIllustration index={critterIndex} />
      </span>
      {providerSpec ? (
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -bottom-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-3xs font-bold leading-none ring-2 ring-background",
            PROVIDER_BADGE_STYLES[providerSpec.id],
          )}
        >
          {providerSpec.badge}
        </span>
      ) : (
        <span
          aria-hidden
          className={cn(
            "absolute right-0 bottom-0 size-2.5 rounded-full ring-2 ring-background",
            BOT_COLORS[color],
          )}
        />
      )}
    </span>
  );
}
