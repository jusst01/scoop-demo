/**
 * Scoop Public Check #1 — the controlled demo scenario.
 *
 * Fixed trial ids A, B, C; two independent fact slots (the combined status of
 * A and B, and the status of C). The issuer documents A and B as passing, then
 * publishes an initial report that C passes; after re-inspection it publishes a
 * SIGNED correction that points at the initial report and says C failed.
 *
 * Published schedule, 5 December 2026 (WIB = UTC+7):
 *
 *   listing published      10:30 WIB   03:30 UTC
 *   commit opens           11:00 WIB   04:00 UTC
 *   source cutoff          12:00 WIB   05:00 UTC
 *   commit closes / reveal 12:30 WIB   05:30 UTC
 *   reveal closes          13:00 WIB   06:00 UTC
 *   finalize               13:00 WIB   06:00 UTC
 *
 * The scenario is controlled and announced as such in the listing itself; it is
 * never presented as a spontaneous external event.
 */

import { digestOf, signCanonical, type KeypairBytes } from "./canonical.ts";
import { sourceRecordPayload } from "./config.ts";
import type {
  ClockLabel,
  ListingConfig,
  MarketBinding,
  PublisherIdentity,
  RewardConfig,
  SourceRecord,
} from "./types.ts";

const DAY = Date.UTC(2026, 11, 5); // 5 Dec 2026, 00:00 UTC
const HOUR = 3_600_000;

export const PUBLIC_CHECK_1_EVENT_ID = "SCOOP-PUBLIC-CHECK-1";

export const PUBLIC_CHECK_1_QUESTION =
  "Apakah semua dari tiga percobaan pada Scoop Public Check #1 dinyatakan lulus pada catatan resmi yang berlaku hingga 5 Desember 2026, 12:00 WIB (05:00 UTC)?";

export const PUBLIC_CHECK_1_SCHEDULE = {
  listedAt: DAY + 3.5 * HOUR, // 10:30 WIB
  commitOpensAt: DAY + 4 * HOUR, // 11:00 WIB
  sourceCutoffAt: DAY + 5 * HOUR, // 12:00 WIB
  commitClosesAt: DAY + 5.5 * HOUR, // 12:30 WIB
  revealOpensAt: DAY + 5.5 * HOUR, // 12:30 WIB
  revealClosesAt: DAY + 6 * HOUR, // 13:00 WIB
  finalizeAt: DAY + 6 * HOUR, // 13:00 WIB
} as const;

const ISSUER = "scoop-public-check-issuer";
const AB_LOG = "SPC1-AB-LOG-2026-12-05";
const AB_MIRROR = "SPC1-AB-MIRROR-2026-12-05";
const AB_WIRE = "SPC1-AB-WIRE-2026-12-05";
const C_LOG = "SPC1-C-LOG-2026-12-05";
const C_CORR = "SPC1-C-CORR-2026-12-05";

/** The first A/B log's excerpt, reused verbatim by the mirror copy. */
export const AB_FIRST_EXCERPT = "Scoop Public Check #1 log: trials A and B both pass; trial C is logged separately.";

export interface PublicCheckInput {
  clock: ClockLabel;
  publisher: PublisherIdentity & { keypair: KeypairBytes };
  market: MarketBinding;
  operator: string;
  rewards: RewardConfig;
}

export interface PublicCheckFixture {
  config: ListingConfig;
  correction: SourceRecord;
}

export function buildPublicCheck1Config(input: PublicCheckInput): PublicCheckFixture {
  const correction = signedCorrection({
    publisher: ISSUER,
    record: C_CORR,
    location: `scoop-artifact://public-check-1/${C_CORR}`,
    publishedAt: DAY + 4 * HOUR + 58 * 60_000, // 11:58 WIB, before the 12:00 cutoff
    official: true,
    precedence: 2,
    asserts: [
      {
        field: "cStatus",
        value: "FAIL",
        excerpt: "Signed correction: re-inspection of trial C shows FAIL; this supersedes the initial C report.",
      },
    ],
    supersedes: { publisher: ISSUER, record: C_LOG },
    keypair: input.publisher.keypair,
    publisherPublicKey: input.publisher.publicKey,
  });

  const config: ListingConfig = {
    schema: "Scoop/listing-config",
    version: 1,
    eventId: PUBLIC_CHECK_1_EVENT_ID,
    question: PUBLIC_CHECK_1_QUESTION,
    rules: {
      yesWhen: "every fact slot passes (A and B pass, and C passes)",
      noWhen: "at least one slot fails, with every slot verifiable from the frozen sources",
      holdWhen: "a slot has no accepted fact, or two records that both look valid disagree",
      scenarioDisclosure:
        "Controlled demo: the issuer's initial C report and its signed correction are part of the announced Public Check #1 scenario, not a spontaneous external event.",
    },
    factSlots: [
      {
        slot: "abStatus",
        description: "combined status of trials A and B",
        kind: "string",
        values: ["PASS", "FAIL"],
        passValue: "PASS",
        failValue: "FAIL",
        correctable: true,
      },
      {
        slot: "cStatus",
        description: "status of trial C",
        kind: "string",
        values: ["PASS", "FAIL"],
        passValue: "PASS",
        failValue: "FAIL",
        correctable: true,
      },
    ],
    procedure: {
      description: "Three fixed trials (A, B, C) are run once and recorded in the issuer's public log.",
      passCriteria: "A trial passes when its recorded result is PASS for every check in the published procedure.",
      recordLocation: "scoop-artifact://public-check-1/sources/ (digests anchored as devnet/local memo transactions)",
      trials: ["A", "B", "C"],
    },
    schedule: { ...PUBLIC_CHECK_1_SCHEDULE },
    sources: [
      {
        publisher: ISSUER,
        record: AB_LOG,
        location: `scoop-artifact://public-check-1/${AB_LOG}`,
        publishedAt: DAY + 4 * HOUR + 20 * 60_000, // 11:20 WIB
        official: true,
        precedence: 1,
        asserts: [{ field: "abStatus", value: "PASS", excerpt: AB_FIRST_EXCERPT }],
      },
      {
        publisher: ISSUER,
        record: AB_MIRROR,
        location: `scoop-artifact://public-check-1/${AB_MIRROR}`,
        publishedAt: DAY + 4 * HOUR + 22 * 60_000, // 11:22 WIB
        official: false,
        precedence: 0,
        asserts: [
          {
            field: "abStatus",
            value: "PASS",
            // Same words, different casing/punctuation: a literal mirror copy.
            excerpt: "scoop public check #1 log — trials A and B both pass, trial C is logged separately",
          },
        ],
      },
      {
        publisher: "scoop-wire-desk",
        record: AB_WIRE,
        location: `scoop-artifact://public-check-1/${AB_WIRE}`,
        publishedAt: DAY + 4 * HOUR + 25 * 60_000, // 11:25 WIB
        official: false,
        precedence: 0,
        asserts: [
          {
            field: "abStatus",
            value: "PASS",
            // Reworded: corroboration, not a new material fact.
            excerpt: "Wire desk reports both trial A and trial B cleared their checks in the Public Check.",
          },
        ],
      },
      {
        publisher: ISSUER,
        record: C_LOG,
        location: `scoop-artifact://public-check-1/${C_LOG}`,
        publishedAt: DAY + 4 * HOUR + 45 * 60_000, // 11:45 WIB
        official: true,
        precedence: 1,
        asserts: [
          {
            field: "cStatus",
            value: "PASS",
            excerpt: "Scoop Public Check #1 log: trial C passes on first inspection.",
          },
        ],
      },
      correction,
    ],
    publisher: { identity: input.publisher.identity, publicKey: input.publisher.publicKey, signatureScheme: "ed25519" },
    market: input.market,
    rewards: input.rewards,
    ordering: {
      rule: "Receipts are ordered by the adapter's receive sequence; the ledger's first-accepted-wins rule decides between competing facts.",
      source: "adapter-receive-log",
    },
    tieBreak: "Equal precedence with different values holds resolution; a correction needs strictly stronger official evidence.",
    correctionPolicy: "official-overrides",
    digestEnforcement:
      "The listing digest binds the published configuration for readers. pm-AMM does not read or enforce it; the operator does.",
    clock: input.clock,
  };

  return { config, correction };
}

function signedCorrection(input: {
  publisher: string;
  record: string;
  location: string;
  publishedAt: number;
  official: boolean;
  precedence: number;
  asserts: SourceRecord["asserts"];
  supersedes: { publisher: string; record: string };
  keypair: KeypairBytes;
  publisherPublicKey: string;
}): SourceRecord {
  const base: SourceRecord = {
    publisher: input.publisher,
    record: input.record,
    location: input.location,
    publishedAt: input.publishedAt,
    official: input.official,
    precedence: input.precedence,
    asserts: input.asserts,
    supersedes: input.supersedes,
  };
  const payload = sourceRecordPayload(base);
  return {
    ...base,
    signature: {
      signedBy: input.publisherPublicKey,
      signature: signCanonical(payload, input.keypair),
      payloadDigest: digestOf(payload),
    },
  };
}

/** The three trials' identity in the Public Check, for the results view. */
export const PUBLIC_CHECK_1_TRIALS = ["A", "B", "C"] as const;
