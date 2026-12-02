// Set up Apple Developer ID signing for the Mac build, from Windows (no Mac needed).
//
//   node scripts/mac-signing-setup.mjs request
//     Makes a private key and a certificate request (CSR) in a private folder in
//     your user profile (never in this project). Upload the CSR to Apple.
//
//   node scripts/mac-signing-setup.mjs secrets --cer <developerID.cer> --p8 <AuthKey_XXXX.p8> --key-id <KEY ID> --issuer <ISSUER ID>
//     Turns Apple's certificate + your key into a .p12, and saves it, its password
//     and the App Store Connect API key as secrets of the private build repo.
//     Nothing secret is ever printed.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const REPO = "Barry-Anil/clowder-src";
const DIR = join(homedir(), ".clowder-apple-signing");
const KEY = join(DIR, "developer-id.key");
const CSR = join(DIR, "developer-id.csr");
const CA_URL = "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer";

const openssl = (args, env) => execFileSync("openssl", args, { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
const fail = (m) => {
  console.error(`\n${m}`);
  process.exit(1);
};
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const cmd = process.argv[2];

if (cmd === "request") {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  if (existsSync(KEY)) console.log(`Using your existing private key: ${KEY}`);
  else {
    openssl(["genrsa", "-out", KEY, "2048"]);
    console.log(`Made a private key: ${KEY}  (keep it; never share it)`);
  }
  openssl(["req", "-new", "-key", KEY, "-out", CSR, "-subj", "/CN=Clowder Developer ID/O=Clowder"]);
  console.log(`
Certificate request ready: ${CSR}

Next, in your browser:
  1. developer.apple.com/account → Certificates, IDs & Profiles → Certificates → +
  2. Choose "Developer ID Application" (pick the G2 sub-CA if asked), Continue
  3. Upload the file above, Continue, then Download the .cer
  4. App Store Connect → Users and Access → Integrations → App Store Connect API →
     Team Keys → + (Access: Developer). Download the .p8 once; note its Key ID and the Issuer ID.
Then run:
  node scripts/mac-signing-setup.mjs secrets --cer <the .cer> --p8 <the .p8> --key-id <Key ID> --issuer <Issuer ID>`);
  process.exit(0);
}

if (cmd === "secrets") {
  const cer = arg("--cer");
  const p8 = arg("--p8");
  const keyId = arg("--key-id");
  const issuer = arg("--issuer");
  if (!cer || !p8 || !keyId || !issuer) fail("Give --cer, --p8, --key-id and --issuer.");
  if (!existsSync(KEY)) fail(`No private key at ${KEY}. Run "request" first (the certificate must come from that request).`);
  for (const f of [cer, p8]) if (!existsSync(resolve(f))) fail(`Can't find ${f}.`);
  if (!/^[A-Z0-9]{8,12}$/.test(keyId)) fail("The Key ID looks wrong (10 letters and digits, e.g. 2X9R4HXF34).");
  if (!/^[0-9a-f-]{36}$/i.test(issuer)) fail("The Issuer ID looks wrong (a UUID like 57246542-96fe-1a63-e053-0824d011072a).");
  const p8Text = readFileSync(resolve(p8), "utf8");
  if (!/BEGIN PRIVATE KEY/.test(p8Text)) fail("That .p8 doesn't look like an App Store Connect API key.");

  // Apple's .cer is DER; check it's a Developer ID Application certificate that matches our key
  const certPem = join(DIR, "developer-id.pem");
  openssl(["x509", "-inform", "DER", "-in", resolve(cer), "-out", certPem]);
  const subject = openssl(["x509", "-in", certPem, "-noout", "-subject"]);
  if (!/Developer ID Application/.test(subject)) fail(`That certificate isn't a "Developer ID Application" one:\n${subject.trim()}`);
  const certKey = openssl(["x509", "-in", certPem, "-noout", "-pubkey"]);
  const ourKey = openssl(["pkey", "-in", KEY, "-pubout"]);
  if (certKey.trim() !== ourKey.trim()) fail("That certificate wasn't made from this computer's request. Download the one for the CSR you uploaded.");

  // Apple's intermediate, so the build Mac can complete the chain
  const caDer = join(DIR, "DeveloperIDG2CA.cer");
  const caPem = join(DIR, "DeveloperIDG2CA.pem");
  if (!existsSync(caDer)) {
    const res = await fetch(CA_URL, { redirect: "error" });
    if (!res.ok) fail(`Couldn't download Apple's intermediate certificate (${res.status}).`);
    writeFileSync(caDer, Buffer.from(await res.arrayBuffer()));
  }
  openssl(["x509", "-inform", "DER", "-in", caDer, "-out", caPem]);

  // a .p12 macOS's keychain accepts (legacy algorithms), with a random password
  const password = randomBytes(24).toString("base64url");
  const p12 = join(DIR, "developer-id.p12");
  openssl(
    ["pkcs12", "-export", "-inkey", KEY, "-in", certPem, "-certfile", caPem, "-out", p12, "-passout", "env:P12PASS", "-keypbe", "PBE-SHA1-3DES", "-certpbe", "PBE-SHA1-3DES", "-macalg", "sha1", "-name", "Developer ID Application"],
    { P12PASS: password },
  );

  const secrets = {
    MAC_CERT_P12_BASE64: readFileSync(p12).toString("base64"),
    MAC_CERT_PASSWORD: password,
    APPLE_API_KEY_P8: p8Text.trim(),
    APPLE_API_KEY_ID: keyId,
    APPLE_API_ISSUER: issuer,
  };
  for (const [name, value] of Object.entries(secrets)) {
    const r = spawnSync("gh", ["secret", "set", name, "-R", REPO], { input: value, stdio: ["pipe", "ignore", "pipe"], encoding: "utf8" });
    if (r.status !== 0) fail(`Couldn't save ${name}: ${(r.stderr || "").trim()}`);
    console.log(`Saved ${name}`);
  }
  console.log(`
Done. The next Mac build is signed and notarized, and Mac copies update themselves.
Your private key and .p12 stay in ${DIR}. Keep that folder safe; you need it to renew.`);
  process.exit(0);
}

fail('Use "request" or "secrets". See the top of this file.');
