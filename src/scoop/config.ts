/**
 * Scoop — listing configuration: build, validate, digest, and project onto the
 * adopted ledger's `Listing`.
 *
 * The listing is published with a digest BEFORE the commit window opens, so a
 * later reader can prove which rules were frozen. The digest binds the
 * configuration; it is not enforced by pm-AMM (the market program never reads
 * it) and `digestEnforcement` says so in the published document itself.
 */

import { computeTemplateHash, type Listing, type FieldDomain } from "../evidence-ledger.ts";
import { digestOf, toHex, verifyCanonical, type KeypairBytes } from "./canonical.ts";
import type { ListingConfig, ListingSchedule, SourceRecord } from "./types.ts";

export const INTEGRATION_VERSION = "scoop-integration/0.1.0" as const;

/** The exact payload a publisher signs for a correction record. */
export function sourceRecordPayload(record: SourceRecord): unknown {
  return {
    schema: "Scoop/source-record",
    publisher: record.publisher,
    record: record.record,
    location: record.location,
    publishedAt: record.publishedAt,
    asserts: record.asserts,
    supersedes: record.supersedes ?? null,
  };
}

export function validateSchedule(schedule: ListingSchedule): void {
  const order: Array<[string, number]> = [
    ["listedAt", schedule.listedAt],
    ["commitOpensAt", schedule.commitOpensAt],
    ["sourceCutoffAt", schedule.sourceCutoffAt],
    ["commitClosesAt", schedule.commitClosesAt],
    ["revealOpensAt", schedule.revealOpensAt],
    ["revealClosesAt", schedule.revealClosesAt],
    ["finalizeAt", schedule.finalizeAt],
  ];
  for (const [name, instant] of order) {
    if (!Number.isFinite(instant) || instant <= 0) throw new Error(`schedule.${name} must be a positive epoch-ms instant`);
  }
  if (schedule.listedAt > schedule.commitOpensAt) throw new Error("the listing must be published before the commit window opens");
  if (!(schedule.commitOpensAt < schedule.commitClosesAt)) throw new Error("the commit window must be non-empty");
  if (schedule.commitClosesAt !== schedule.revealOpensAt) {
    throw new Error("the reveal window must open when the commit window closes (the ledger has one boundary)");
  }
  if (!(schedule.revealOpensAt < schedule.revealClosesAt)) throw new Error("the reveal window must be non-empty");
  if (schedule.sourceCutoffAt < schedule.commitOpensAt) throw new Error("the source cutoff cannot precede the commit window");
  if (schedule.sourceCutoffAt > schedule.revealClosesAt) throw new Error("the source cutoff cannot follow the reveal window");
  if (schedule.finalizeAt < schedule.revealClosesAt) throw new Error("sealing cannot precede the reveal deadline");
}

/**
 * Validate the whole configuration, including the parts the ledger does not
 * model: one record per (publisher, record), slot domains, and — for every
 * correction — a signature by the listing's publisher over the record payload.
 */
export function validateListingConfig(config: ListingConfig): void {
  if (config.schema !== "Scoop/listing-config" || config.version !== 1) throw new Error("unknown listing config schema");
  if (!config.eventId || !config.question) throw new Error("a listing needs an eventId and a question");
  if (config.factSlots.length === 0) throw new Error("a listing needs at least one fact slot");
  validateSchedule(config.schedule);
  if (config.market.creator === config.publisher.identity) {
    throw new Error("the publisher identity must be separate from the market creator");
  }
  if (config.market.operator === config.publisher.identity) {
    throw new Error("the payout operator must be separate from the publisher identity");
  }
  if (config.rewards.perFactBaseUnits <= 0) throw new Error("rewardPerFact must be positive");
  if (config.rewards.budgetBaseUnits < 0) throw new Error("reward budget cannot be negative");
  if (config.rewards.reserveAccount === "") throw new Error("the reward reserve account must be published");

  const slots = new Set<string>();
  for (const slot of config.factSlots) {
    if (slots.has(slot.slot)) throw new Error(`duplicate fact slot ${slot.slot}`);
    slots.add(slot.slot);
    if (slot.kind === "string" && (!slot.values || slot.values.length === 0)) {
      throw new Error(`string slot ${slot.slot} needs an allowed-values list`);
    }
    if (!slot.values?.includes(slot.passValue as string) && slot.kind === "string") {
      throw new Error(`slot ${slot.slot}: passValue is outside its own domain`);
    }
    if (!slot.values?.includes(slot.failValue as string) && slot.kind === "string") {
      throw new Error(`slot ${slot.slot}: failValue is outside its own domain`);
    }
  }

  const recordKeys = new Set<string>();
  for (const record of config.sources) {
    const key = `${record.publisher} ${record.record}`;
    if (recordKeys.has(key)) throw new Error(`duplicate source record ${key}`);
    recordKeys.add(key);
    for (const assertion of record.asserts) {
      if (!slots.has(assertion.field)) throw new Error(`source ${key} asserts unknown slot ${assertion.field}`);
    }
  }

  const publisherKey = hexToBytes(config.publisher.publicKey);
  for (const record of config.sources) {
    if (!record.supersedes) continue;
    if (!record.signature) throw new Error(`correction ${record.publisher}/${record.record} must be signed`);
    const payload = sourceRecordPayload(record);
    if (record.signature.payloadDigest !== digestOf(payload)) {
      throw new Error(`correction ${record.publisher}/${record.record}: payload digest does not match the record`);
    }
    if (!verifyCanonical(payload, record.signature.signature, publisherKey)) {
      throw new Error(`correction ${record.publisher}/${record.record}: signature does not verify against the publisher key`);
    }
    if (record.signature.signedBy !== config.publisher.publicKey) {
      throw new Error(`correction ${record.publisher}/${record.record}: signed by a key other than the listing publisher`);
    }
    if (!recordKeys.has(`${record.supersedes.publisher} ${record.supersedes.record}`)) {
      throw new Error(`correction ${record.publisher}/${record.record} points at an unknown report`);
    }
  }
}

/** The listing digest published before the commit window opens. */
export function listingDigest(config: ListingConfig): string {
  return digestOf(config);
}

/** Project the Scoop config onto the ledger's frozen `Listing`. */
export function toLedgerListing(config: ListingConfig): Listing {
  const requiredFields: FieldDomain[] = config.factSlots.map((slot) =>
    slot.kind === "string"
      ? { field: slot.slot, kind: "string", values: slot.values ?? [] }
      : { field: slot.slot, kind: slot.kind },
  );
  return {
    eventId: config.eventId,
    question: config.question,
    listedAt: config.schedule.listedAt,
    revealOpensAt: config.schedule.revealOpensAt,
    cutoff: config.schedule.revealClosesAt,
    sourceAllowlist: config.sources.map((record) => ({ publisher: record.publisher, record: record.record })),
    requiredFields,
    correctableFields: config.factSlots.filter((slot) => slot.correctable).map((slot) => slot.slot),
    correctionPolicy: "official-overrides",
    officialSources: config.sources
      .filter((record) => record.official)
      .map((record) => ({ publisher: record.publisher, record: record.record, precedence: record.precedence })),
    rewardBudget: config.rewards.budgetBaseUnits,
    rewardPerFact: config.rewards.perFactBaseUnits,
  };
}

/** The ledger's own template hash for this listing (the manifest binds it). */
export function ledgerTemplateHash(config: ListingConfig): string {
  return computeTemplateHash(toLedgerListing(config));
}

export function hexToBytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]*$/i.test(hex) || hex.length % 2 !== 0) throw new Error("not a hex string");
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  // Buffer so byte-equality with node:crypto key material (also Buffer) holds under strict deepEqual.
  return Buffer.from(out);
}

/** Hex form of a keypair's public key, for publication and verification. */
export function keypairPublicKeyHex(keypair: KeypairBytes): string {
  return toHex(keypair.publicKey);
}
