// oxlint-disable effecttsgo/global-date -- Pure civil-date arithmetic; the caller supplies the clock.
export function appDateContext(now: number, timeZone: string) {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "long",
    });
  } catch {
    return appDateContext(now, "UTC");
  }
  const parts = formatter.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  const today = `${part("year")}-${part("month")}-${part("day")}`;
  const sunday = new Date(`${today}T12:00:00Z`);
  sunday.setUTCDate(sunday.getUTCDate() - sunday.getUTCDay());
  const start = sunday.toISOString().slice(0, 10);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  const end = sunday.toISOString().slice(0, 10);
  return `<date_context>Today: ${today}, ${part("weekday")}. Timezone: ${formatter.resolvedOptions().timeZone}. Calendar weeks run Sunday–Saturday. This week: ${start} through ${end} (inclusive). Open this same week: /week/${start.replaceAll("-", "/")}.</date_context>`;
}
