/**
 * Scoop — Public Check #2 evidence-bundle verifier. NO keys, NO wallet file.
 *
 * Run from the repo's build/ directory:
 *
 *   bash scripts/with-node.sh --experimental-transform-types evidence-bundle/verify-pc2.ts
 *
 * What it checks, using only the three preimage files in this folder, the
 * production Scoop code in ../src/scoop, and the public Solana devnet RPC:
 *
 *   A. Each preimage file's raw bytes hash (SHA-256) to exactly the digest
 *      that was anchored on devnet, and each file is byte-identical to the
 *      production canonical encoding (canonicalJson) of its parsed value.
 *   B. Replaying the evidence decision with the production code — publish
 *      the listing from pc2-listing.json, commit/reveal the four filings,
 *      finalize — reproduces the reveal reasons, outcome NO (comparator
 *      without the signed correction: YES), the outcome digest, and the
 *      ledger digests recorded inside pc2-manifest.json.
 *   C. The ten devnet transactions of the run all succeeded (meta.err is
 *      null) and the pm-AMM market account is owned by the PREDICT program.
 *
 * Exit code is non-zero if any check fails.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CommitRevealService,
  canonicalJson,
  digestOf,
  keypairFromLabel,
  keypairPublicKeyHex,
  sha256Hex,
  type ListingConfig,
} from "../src/scoop/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

// The digests anchored on devnet on 5 Dec 2026 (see ../PMAMM-PROOF.md).
const ANCHOR = {
  listing: "89303560d12dac3df063bb2aa4e906c941595c8ea71300f1dfc5fe8908d60d3a",
  manifest: "d8c231437912fe23cb36e41205f1f5e063897ac6cc5d1652e8e3ea841b4d6a8c",
  outcome: "c64db3f5f4ce6118ee8d5809a76626a4304b0b1c04a3344cc89cad5a610dfc31",
} as const;

const MARKET = "HtNoFR4kgFRKa8PznaLL3bEGQYGg1mn76bGkujvomf8H";
const PMAMM_PROGRAM = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
const RPC = "https://api.devnet.solana.com";

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}
function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// ------------------------------------------------------------ A. digests ---
console.log("\n== A. Preimage digests ==");
const files = [
  ["pc2-listing.json", ANCHOR.listing, "listing"],
  ["pc2-manifest.json", ANCHOR.manifest, "manifest"],
  ["pc2-outcome.json", ANCHOR.outcome, "outcome"],
] as const;
const parsed: Record<string, unknown> = {};
for (const [name, anchored, label] of files) {
  const bytes = readFileSync(resolve(HERE, name));
  check(`A ${label}: sha256(file bytes) == anchored digest`, sha256Bytes(bytes) === anchored, anchored);
  const text = bytes.toString("utf8");
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    value = null;
  }
  parsed[label] = value;
  check(`A ${label}: file is byte-exact canonicalJson of its value`, value !== null && canonicalJson(value) === text);
}

// ------------------------------------------------------------- B. replay ---
console.log("\n== B. Evidence-decision replay (production code) ==");
const config = parsed.listing as ListingConfig;
// The four filings of the run, in receive order. Reporter identities are the
// deterministic demo identities of scripts/pmamm-proof2.ts (public-key hex of
// keypairFromLabel); each filing's assertion is the matching source record in
// the listing itself, and each salt is sha256 of the run's salt label.
const FILINGS = [
  { identityLabel: "reporter/1", publisher: "scoop-public-check-issuer", record: "PC2-GH-LOG-2026-12-05", saltLabel: "p2s1", expectReason: "ACCEPTED" },
  { identityLabel: "reporter/2", publisher: "scoop-wire-desk", record: "PC2-GH-WIRE-2026-12-05", saltLabel: "p2s2", expectReason: "NON_MATERIAL_CORROBORATION" },
  { identityLabel: "reporter/3", publisher: "scoop-public-check-issuer", record: "PC2-I-LOG-2026-12-05", saltLabel: "p2s3", expectReason: "ACCEPTED" },
  { identityLabel: "reporter/4", publisher: "scoop-public-check-issuer", record: "PC2-I-CORR-2026-12-05", saltLabel: "p2s4", expectReason: "ACCEPTED" },
] as const;

const service = CommitRevealService.publish(config, config.schedule.listedAt);
check("B listing digest from pc2-listing.json", service.publication.configDigest === ANCHOR.listing);

const commitments: string[] = [];
for (const [index, filing] of FILINGS.entries()) {
  const source = config.sources.find((entry) => entry.publisher === filing.publisher && entry.record === filing.record);
  const assertion = source?.asserts[0];
  if (!source || !assertion) throw new Error(`listing has no source record ${filing.publisher}/${filing.record}`);
  const receipt = service.commit({
    eventId: config.eventId,
    identity: keypairPublicKeyHex(keypairFromLabel(`scoop-pc2/${filing.identityLabel}`)),
    assertion: { field: assertion.field, value: assertion.value, publisher: filing.publisher, record: filing.record, excerpt: assertion.excerpt },
    salt: sha256Hex(filing.saltLabel),
    at: config.schedule.commitOpensAt + (index + 1) * 60_000,
  });
  commitments.push(receipt.commitment ?? "");
}
const reasons: string[] = [];
for (const [index, filing] of FILINGS.entries()) {
  const source = config.sources.find((entry) => entry.publisher === filing.publisher && entry.record === filing.record);
  const assertion = source?.asserts[0];
  if (!source || !assertion) throw new Error(`listing has no source record ${filing.publisher}/${filing.record}`);
  const receipt = service.reveal({
    eventId: config.eventId,
    identity: keypairPublicKeyHex(keypairFromLabel(`scoop-pc2/${filing.identityLabel}`)),
    commitment: commitments[index] ?? "",
    assertion: { field: assertion.field, value: assertion.value, publisher: filing.publisher, record: filing.record, excerpt: assertion.excerpt },
    salt: sha256Hex(filing.saltLabel),
    at: config.schedule.revealOpensAt + (index + 1) * 60_000,
  });
  reasons.push(String(receipt.reason));
  console.log(`     reveal seq ${index} (${filing.record}): ${receipt.reason}`);
}
check(
  "B reveal reasons reproduce the run",
  JSON.stringify(reasons) === JSON.stringify(FILINGS.map((filing) => filing.expectReason)),
  reasons.join(", "),
);

const ledgerManifest = service.finalize(config.schedule.finalizeAt);
const outcome = service.outcome();
check("B replayed outcome is NO", outcome.outcome === "NO", outcome.reason);
check("B digestOf(replayed outcome) == anchored outcome digest", digestOf(outcome) === ANCHOR.outcome);
const comparator = service.replay({ excludeCorrections: true }).outcome;
check("B comparator without the signed correction is YES", comparator === "YES");

const manifest = parsed.manifest as {
  listing: { configDigest: string };
  ledger: { templateHash: string; ledgerManifestDigest: string; replayDigest: string; snapshotDigest: string };
  recommendedOutcome: { outcome: string };
  comparator: { outcome: string };
};
check("B manifest binds the anchored listing digest", manifest.listing.configDigest === ANCHOR.listing);
check("B manifest ledgerManifestDigest == replayed ledger digest", manifest.ledger.ledgerManifestDigest === digestOf(ledgerManifest));
check("B manifest replayDigest == service replay digest", manifest.ledger.replayDigest === service.replay().manifestDigest);
check("B manifest snapshotDigest == service snapshot digest", manifest.ledger.snapshotDigest === service.snapshotDigest());
check("B manifest templateHash == service template hash", manifest.ledger.templateHash === service.templateHash);
check(
  "B manifest recommended/comparator outcomes are NO / YES",
  manifest.recommendedOutcome.outcome === "NO" && manifest.comparator.outcome === "YES",
);

// ----------------------------------------------------------- C. receipts ---
console.log("\n== C. Devnet receipts (public RPC) ==");
interface RpcResponse {
  result?: { meta?: { err: unknown } | null; value?: { owner?: string } | null } | null;
  error?: { message?: string };
}
function errText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error ? `${error.message} (${cause.message})` : error.message;
}
async function rpcCall(method: string, params: unknown[]): Promise<RpcResponse> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(RPC, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as RpcResponse;
    } catch (error) {
      lastError = error;
      await new Promise((done) => setTimeout(done, 500 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("RPC call failed");
}

const TRANSACTIONS: Array<[string, string]> = [
  ["listing anchor", "5dLjoHQB6mPkEaVdA4offJJj6dK1uvANxs6ik7SB5vTLGXT5NXteMpRv8CFbxS6BYgH3x348a2jknJeLQjdTSYxv"],
  ["pm-AMM market create", "582xskyGhCMPoi6DGn3FrUVhLDqk5zPv3hXEhezugsQzNoVkrGPh51pHnf9ddpwa8tvo4szBwtiQt9JY7wT8TwhX"],
  ["manifest anchor", "2msKogTHsRJBK575unfjVfR3D5JZDYvGMvnoxaFqactgofVanSWx3f9iMCmcAYCJMQo8iUG1yNkapi8YxfpraksB"],
  ["YES swap (operator, 10 mUSDC)", "5hp4iiYHZqpiBiJ6n3CMGfbnx8GKfP92hTozuMXvP9y45ijmSCgCY2Mk5w9J5nEEEbokYW4A3U2FAwwVd6HWrF2R"],
  ["NO swap (trader2, 10 mUSDC)", "23A4oWeGd3Pu9fhBXV5uMtTAEjgc8c7kFSgdUWwXVa8CvWfXBGaoKGA8AavK3CJPzq9P8GXzWsP4MBkEWBmvqLPP"],
  ["NO swap (operator, 5 mUSDC)", "48dCezDxU52G3PAZVHqdiX5NM79tpRzqQqZWUXgLkuC6WoodJSd6vhUdRW3QGGFmo9nvmQ96zA4wNNg3bgSLt1Bx"],
  ["outcome anchor", "33ZsKQgPbxHeUpKfW4UsDUid48nkRTcSoxaJCsYu1Bf7vWrhiNB99u68468nvyiYfiodQcFkiW21Q3inTWvHctqd"],
  ["pm-AMM resolve (NO)", "2E3jsQXfNVsp94b7NPqdzSjFDiuz3y38KMgERE6hCACLmnjDV6RfRQZK977qpWFP6wqDEsP5aRF9ufwzMfmAAMdR"],
  ["claim (trader2)", "4Ut7EXmJUHJGrZKscPh5P8CqLS43sLzUJTVeaY2fMjnpF4wrmovsW4hKpiJpM7LMoApL4iRQ7LEmUncDSktYs3Dg"],
  ["claim (operator)", "24Sq5LuxBgymSYkQyzYnHXyRmmmyMsP8CVkV45izsCYZi4yViLhBbEMpJ6oczD6oYoDtsMAUWsvKrRkzH2FX3TF3"],
];
for (const [label, signature] of TRANSACTIONS) {
  try {
    const response = await rpcCall("getTransaction", [
      signature,
      { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 0 },
    ]);
    const ok = Boolean(response.result) && response.result?.meta != null && response.result.meta.err === null;
    let detail = signature.slice(0, 12) + "…";
    if (!ok) {
      if (!response.result) {
        detail += response.error?.message
          ? ` — RPC error: ${response.error.message}`
          : " — no result returned (transaction not found, or the RPC refused the request)";
      } else if (response.result.meta == null) {
        detail += " — transaction meta missing from the RPC result";
      } else {
        detail += ` — meta.err = ${JSON.stringify(response.result.meta.err)}`;
      }
    }
    check(`C tx ${label}`, ok, detail);
  } catch (error) {
    check(`C tx ${label}`, false, errText(error));
  }
  await new Promise((done) => setTimeout(done, 150));
}
try {
  const response = await rpcCall("getAccountInfo", [MARKET, { encoding: "base64", commitment: "finalized" }]);
  const ownerOk = response.result?.value?.owner === PMAMM_PROGRAM;
  check(
    "C market account is owned by the PREDICT pm-AMM program",
    ownerOk,
    ownerOk ? MARKET : `${MARKET} — owner reported by RPC: ${response.result?.value?.owner ?? "(account not found)"}`,
  );
} catch (error) {
  check("C market account owner", false, errText(error));
}

// -------------------------------------------------------------- verdict ----
console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("VERDICT: FAIL");
  process.exit(1);
}
console.log("VERDICT: PASS");
