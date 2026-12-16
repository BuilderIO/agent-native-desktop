import { ModScreenshot } from "./ModScreenshot";

export function ModComparison({
  name,
}: {
  readonly name: string;
  readonly before: string;
  readonly after: string;
  readonly viewBox: string;
}) {
  return <ModScreenshot id="rows" name={name} />;
}
