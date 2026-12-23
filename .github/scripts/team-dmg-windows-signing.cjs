const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const settings = [
  "AZURE_TENANT_ID",
  "AZURE_CLIENT_ID",
  "AZURE_CLIENT_SECRET",
  "AZURE_TRUSTED_SIGNING_ENDPOINT",
  "AZURE_TRUSTED_SIGNING_ACCOUNT_NAME",
  "AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME",
  "AZURE_TRUSTED_SIGNING_PUBLISHER_NAME",
];

function signingMode(env) {
  if (settings.every((key) => !env[key])) return "unsigned";
  const missing = settings.filter((key) => !env[key]?.trim());
  if (missing.length) throw new Error("Missing Windows signing settings: " + missing.join(", "));
  // Compare the complete subject returned by Get-AuthenticodeSignature, including quoted commas.
  if (!/^CN=\S/.test(env.AZURE_TRUSTED_SIGNING_PUBLISHER_NAME)) {
    throw new Error("AZURE_TRUSTED_SIGNING_PUBLISHER_NAME must be the certificate subject");
  }
  return "signed";
}

function verifyPublisher(raw, expected) {
  const desktop = createRequire(join(__dirname, "../../apps/desktop/package.json"));
  const builder = createRequire(desktop.resolve("electron-builder"));
  const packager = createRequire(builder.resolve("app-builder-lib/package.json"));
  const { publisherName } = packager("js-yaml").load(raw);
  if (
    !Array.isArray(publisherName) ||
    publisherName.length !== 1 ||
    publisherName[0] !== expected
  ) {
    throw new Error("Windows updater publisher does not match the signed installer");
  }
}

module.exports = { signingMode, verifyPublisher };

if (require.main === module) {
  const [, , manifest] = process.argv;
  if (manifest) {
    verifyPublisher(readFileSync(manifest, "utf8"), process.env.EXPECTED_PUBLISHER);
  } else {
    console.log(signingMode(process.env));
  }
}
