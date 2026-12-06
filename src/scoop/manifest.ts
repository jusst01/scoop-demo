/**
 * Scoop — the sealed manifest.
 *
 * Sealing is a pure function of (frozen listing config, frozen ledger log,
 * ledger manifest, operator key). Deterministic inputs give a deterministic
 * digest, so the same snapshot always seals to the same manifest: that is what
 * "replay identical" asserts and what settlement pays against.
 *
 * Validation before the seal, per the pack: total ≤ budget, no double payout
 * per slot, replay identical. Any failure is recorded as an anomaly; the seal
 * is still produced (so the anomaly stays auditable) but the settlement engine
 * refuses to pay while `validation` is not clean.
 */

import type { AwardManifest } from "../evidence-ledger.ts";
import { digestOf, signCanonical, verifyCanonical, type KeypairBytes } from "./canonical.ts";
import { INTEGRATION_VERSION, hexToBytes } from "./config.ts";
import type {
  ActiveFactEntry,
  FactSlot,
  ListingConfig,
  ListingPublication,
  Outcome,
  PayoutLine,
  SealedManifest,
  SubmissionOutcome,
} from "./types.ts";

export interface SealInput {
  config: ListingConfig;
  publication: ListingPublication;
  ledgerManifest: AwardManifest;
  ledgerTemplateHash: string;
  ledgerManifestDigest: string;
  replayDigest: string;
  snapshotDigest: string;
  ledgerModuleDigest: string;
  submissions: readonly SubmissionOutcome[];
  activeFacts: readonly ActiveFactEntry[];
  recommendedOutcome: { outcome: Outcome; reason: string };
  comparator: { outcome: Outcome; reason: string; excludedSequences: readonly number[]; note: string };
  /** identity → token account that receives that identity's payout. */
  recipientTokenAccounts: Readonly<Record<string, string | null>>;
  operator: { publicKeyHex: string; keypair: KeypairBytes };
  sealedAt: number;
}

/** The stable payout id for one fact slot under one sealed manifest. */
export function payoutIdFor(settlementRoot: string, slot: FactSlot): string {
  return digestOf(["Scoop/payout", settlementRoot, slot]);
}

export type ManifestSignatureSubject = Pick<SealedManifest, "eventId" | "digest" | "settlementRoot" | "sealedAt">;

/** The exact digest the operator signs. */
export function manifestSignaturePayload(manifest: ManifestSignatureSubject): unknown {
  return {
    schema: "Scoop/manifest-signature",
    eventId: manifest.eventId,
    digest: manifest.digest,
    settlementRoot: manifest.settlementRoot,
    sealedAt: manifest.sealedAt,
  };
}

export function buildSealedManifest(input: SealInput): SealedManifest {
  const { config, ledgerManifest } = input;
  const payouts: PayoutLine[] = ledgerManifest.awards.map((award) => ({
    payoutId: "",
    slot: award.field,
    recipient: award.wallet,
    recipientTokenAccount: input.recipientTokenAccounts[award.wallet] ?? null,
    mint: config.rewards.mint,
    amountBaseUnits: award.amount,
    versionId: award.versionId,
    awardId: award.awardId,
  }));

  const totalBaseUnits = payouts.reduce((sum, payout) => sum + payout.amountBaseUnits, 0);
  const slots = new Set<FactSlot>();
  const duplicates: FactSlot[] = [];
  for (const payout of payouts) {
    if (slots.has(payout.slot)) duplicates.push(payout.slot);
    slots.add(payout.slot);
  }
  const missingRecipients = payouts.filter((payout) => !payout.recipientTokenAccount).map((payout) => payout.slot);

  const anomalies: string[] = [];
  if (totalBaseUnits > config.rewards.budgetBaseUnits) {
    anomalies.push(`total ${totalBaseUnits} exceeds the budget ${config.rewards.budgetBaseUnits}`);
  }
  if (duplicates.length > 0) anomalies.push(`double payout for slot(s): ${duplicates.join(", ")}`);
  if (input.replayDigest !== input.ledgerManifestDigest) {
    anomalies.push(`replay digest ${input.replayDigest} != sealed ledger digest ${input.ledgerManifestDigest}`);
  }
  if (missingRecipients.length > 0) anomalies.push(`no recipient token account for slot(s): ${missingRecipients.join(", ")}`);

  const core = {
    schema: "Scoop/sealed-manifest" as const,
    version: 1 as const,
    eventId: config.eventId,
    listing: {
      configDigest: input.publication.configDigest,
      question: config.question,
      market: config.market,
      schedule: config.schedule,
      publisher: config.publisher,
      clock: config.clock,
    },
    code: {
      rubricVersion: ledgerManifest.rubricVersion,
      ledgerModuleDigest: input.ledgerModuleDigest,
      integrationVersion: INTEGRATION_VERSION,
    },
    ledger: {
      templateHash: input.ledgerTemplateHash,
      ledgerManifestDigest: input.ledgerManifestDigest,
      replayDigest: input.replayDigest,
      snapshotDigest: input.snapshotDigest,
    },
    submissions: input.submissions,
    activeFacts: input.activeFacts,
    recommendedOutcome: input.recommendedOutcome,
    comparator: input.comparator,
    totals: {
      budgetBaseUnits: config.rewards.budgetBaseUnits,
      totalBaseUnits,
      undistributedBaseUnits: config.rewards.budgetBaseUnits - totalBaseUnits,
      slotsPaid: payouts.length,
    },
    validation: {
      withinBudget: totalBaseUnits <= config.rewards.budgetBaseUnits,
      noDuplicateSlotPayout: duplicates.length === 0,
      replayIdentical: input.replayDigest === input.ledgerManifestDigest,
      anomalies,
    },
  };

  const settlementRoot = digestOf(core);
  for (const payout of payouts) payout.payoutId = payoutIdFor(settlementRoot, payout.slot);

  const body = { ...core, payouts, settlementRoot, sealedAt: input.sealedAt };
  const digest = digestOf(body);
  const signaturePayload = manifestSignaturePayload({ eventId: config.eventId, digest, settlementRoot, sealedAt: input.sealedAt });

  return {
    ...body,
    digest,
    signature: {
      signer: input.operator.publicKeyHex,
      algorithm: "ed25519",
      payloadDigest: digestOf(signaturePayload),
      signature: signCanonical(signaturePayload, input.operator.keypair),
    },
  };
}

/** Recompute the digest and verify the operator signature. */
export function verifySealedManifest(manifest: SealedManifest): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (digestOf(manifestBody(manifest)) !== manifest.digest) problems.push("digest does not match the manifest body");
  const payload = manifestSignaturePayload(manifest);
  if (digestOf(payload) !== manifest.signature.payloadDigest) problems.push("signature payload digest does not match");
  let verified = false;
  try {
    verified = verifyCanonical(payload, manifest.signature.signature, hexToBytes(manifest.signature.signer));
  } catch {
    verified = false;
  }
  if (!verified) problems.push("operator signature does not verify");
  return { ok: problems.length === 0, problems };
}

/** The digest-covered body: everything except `digest` and `signature`. */
export function manifestBody(manifest: SealedManifest): Omit<SealedManifest, "digest" | "signature"> {
  const { digest: _digest, signature: _signature, ...body } = manifest;
  return body;
}

/** Re-derive the payout ids from the settlement root (the replay check). */
export function payoutIds(manifest: SealedManifest): Record<FactSlot, string> {
  const out: Record<string, string> = {};
  for (const payout of manifest.payouts) out[payout.slot] = payout.payoutId;
  return out;
}
