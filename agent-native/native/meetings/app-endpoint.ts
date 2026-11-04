/** Resolve app endpoints without dropping a hosted catalog path. */
export function meetingAppEndpoint(base: string, endpoint: string): URL {
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash)
    throw new Error("Invalid meeting app URL");
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${endpoint.replace(/^\//, "")}`;
  return url;
}

/** Old journals stored the origin alone; scope and app ownership are checked by the caller. */
export function meetingJournalMatchesApp(saved: string, current: string): boolean {
  if (saved === current) return true;
  const previous = new URL(saved);
  const app = new URL(current);
  return (
    previous.origin === app.origin &&
    previous.pathname === "/" &&
    !previous.username &&
    !previous.password &&
    !previous.search &&
    !previous.hash
  );
}
