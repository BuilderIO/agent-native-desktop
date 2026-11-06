import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateBanner } from "./UpdateBanner.tsx";

// Source components/UpdateBanner.tsx copy, rendered by app.tsx:5342 in the recorder home:
// idle/checking/not-available render nothing; available/downloading use the pending alert;
// downloaded offers Update; error shows the shell's own message with Dismiss and Retry.
describe("update banner", () => {
  const props = { onRetry: () => {}, onInstall: () => {} };

  it("renders nothing while the check is silent", () => {
    expect(renderToStaticMarkup(<UpdateBanner status={{ state: "idle" }} {...props} />)).toBe("");
    expect(renderToStaticMarkup(<UpdateBanner status={{ state: "checking" }} {...props} />)).toBe(
      "",
    );
    expect(
      renderToStaticMarkup(<UpdateBanner status={{ state: "not-available" }} {...props} />),
    ).toBe("");
  });

  it("shows the offered and in-progress copy", () => {
    const available = renderToStaticMarkup(
      <UpdateBanner status={{ state: "available", version: "0.3.1" }} {...props} />,
    );
    expect(available).toContain("update-banner--pending");
    expect(available).toContain("Update available");
    expect(available).toContain("Downloading the latest version…");

    const downloading = renderToStaticMarkup(
      <UpdateBanner status={{ state: "downloading", version: "0.3.1", percent: 42 }} {...props} />,
    );
    expect(downloading).toContain("Downloading update");
    expect(downloading).toContain("42% complete");
    expect(downloading).toContain("animate-spin");
  });

  it("offers the install control once the download is ready", () => {
    const html = renderToStaticMarkup(
      <UpdateBanner status={{ state: "downloaded", version: "0.3.1" }} {...props} />,
    );
    expect(html).toContain("update-banner--ready");
    expect(html).toContain("Update ready");
    expect(html).toContain(">Update</button>");
  });

  it("shows the shell's own error text with Dismiss and Retry", () => {
    const html = renderToStaticMarkup(
      <UpdateBanner status={{ state: "error", message: "net::ERR_CONNECTION" }} {...props} />,
    );
    expect(html).toContain("update-banner--error");
    expect(html).toContain("Update check failed");
    expect(html).toContain("net::ERR_CONNECTION");
    expect(html).toContain("Dismiss");
    expect(html).toContain("Retry");
  });
});
