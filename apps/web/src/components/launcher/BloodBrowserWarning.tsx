import { bloodBrowser } from "@t3tools/shared/bloodBrowserRelease";
import { useGT } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";

export function BloodBrowserWarning() {
  const gt = useGT();
  return (
    <Alert variant="warning" role="note" controlAlignment="first-line">
      <AlertTriangleIcon aria-hidden="true" />
      <AlertTitle>{gt`Offline testing only`}</AlertTitle>
      <AlertDescription>
        <p>
          {gt`The Blood engine is experimental. Use only trusted sample data. Never enter passwords or import personal files or private browsing history.`}
        </p>
        <a
          className="w-fit font-medium underline underline-offset-2"
          href={bloodBrowser.securityUrl}
          target="_blank"
          rel="noreferrer"
        >
          {gt`Read the engine’s security guidance`}
        </a>
      </AlertDescription>
    </Alert>
  );
}
