/**
 * Scoop — the commit/reveal service flow around the adopted ledger.
 *
 * One method per step of INTEGRATION-PACK.md §"Alur implementasi":
 *
 *   publish  → listing config + digest, before the commit window opens
 *   commit   → half-open window, hash + salt bound to market and identity
 *   reveal   → half-open window, pairing checked, source admissibility checked
 *   finalize → the ledger seals; a replay from the same log must match
 *   seal     → deterministic manifest, digest, operator signature (manifest.ts)
 *
 * Ordering: "first" follows the ledger's tested rules, never the operator's
 * click order. Every submission is stamped with its receive sequence when the
 * commit arrives; a reveal that arrives while an earlier sequence is still
 * unadjudicated is QUEUED and processed in sequence order, at the instant it was
 * received. The ledger therefore sees the log the commit window produced.
 *
 * Consistency with the ledger: a rejected reveal never consumes its commitment
 * (the adopted ledger behaves the same way — see its B3/B20 tests), so a
 * reporter can correct a malformed reveal inside the window.
 *
 * The service holds no funds and talks to no chain: both are the runner's job.
 */

import {
  EvidenceLedger,
  computeTemplateHash,
  createCommitment,
  RUBRIC_VERSION,
  type AcceptedFact,
  type AwardManifest,
  type EvidenceAssertion,
  type RejectionReason,
} from "../evidence-ledger.ts";
import { digestOf } from "./canonical.ts";
import { INTEGRATION_VERSION, listingDigest, toLedgerListing } from "./config.ts";
import { SourceRegistry } from "./sources.ts";
import { deriveOutcome } from "./outcome.ts";
import type {
  ActiveFactEntry,
  AdapterRejection,
  AnyRejection,
  CommitReceipt,
  CommitRequest,
  FactSlot,
  ListingConfig,
  ListingPublication,
  Outcome,
  RevealOutcome,
  RevealReceipt,
  RevealRequest,
  SubmissionOutcome,
} from "./types.ts";

interface CommitRecord {
  commitment: string;
  eventId: string;
  identity: string;
  assertion: EvidenceAssertion;
  salt: string;
  sequence: number;
  committedAt: number;
  /** Set only when the ledger accepted the reveal. */
  reveal: RevealReceipt | null;
  /** Audit trail of every adjudication that did not succeed. */
  rejections: RevealReceipt[];
  /** Receive instant of a reveal held back by ordering. */
  pendingAt: number | null;
}

interface Adjudication {
  sequence: number;
  record: CommitRecord;
  receipt: RevealReceipt;
}

export interface ServiceLogEntry {
  sequence: number;
  kind: "commit" | "reveal";
  identity: string;
  eventId: string;
  assertion: EvidenceAssertion;
  salt: string;
  commitment: string;
  at: number;
}

export interface ReplayResult {
  manifest: AwardManifest;
  manifestDigest: string;
  outcome: Outcome;
  excludedSequences: number[];
}

const HEX64 = /^[0-9a-fA-F]{64}$/;

export class CommitRevealService {
  private readonly ledger: EvidenceLedger;
  private readonly registry: SourceRegistry;
  private readonly commits = new Map<string, CommitRecord>();
  private readonly commitReceipts: CommitReceipt[] = [];
  private readonly revealReceipts: RevealReceipt[] = [];
  private readonly adjudications: Adjudication[] = [];
  private readonly queue: string[] = [];
  private nextSequence = 0;
  private nowValue: number;
  private sealed = false;
  private ledgerManifest: AwardManifest | null = null;
  private sealedAt: number | null = null;

  private constructor(
    readonly config: ListingConfig,
    readonly publication: ListingPublication,
  ) {
    this.registry = new SourceRegistry(config);
    this.nowValue = config.schedule.listedAt;
    this.ledger = new EvidenceLedger(toLedgerListing(config), (assertion) => this.registry.verifies(assertion), () => this.nowValue);
  }

  /** Step 1: publish the frozen configuration (digest included) before commit opens. */
  static publish(config: ListingConfig, publishedAt: number): CommitRevealService {
    if (publishedAt > config.schedule.commitOpensAt) {
      throw new Error(
        `the listing must be published at or before the commit window opens (${publishedAt} > ${config.schedule.commitOpensAt})`,
      );
    }
    const publication: ListingPublication = {
      eventId: config.eventId,
      configDigest: listingDigest(config),
      publishedAt,
      clock: config.clock,
    };
    return new CommitRevealService(config, publication);
  }

  get listingDigest(): string {
    return this.publication.configDigest;
  }

  get templateHash(): string {
    return computeTemplateHash(toLedgerListing(this.config));
  }

  /** Step 2: commit, inside `[commitOpensAt, commitClosesAt)`. */
  commit(request: CommitRequest): CommitReceipt {
    const at = request.at;
    const reject = (reason: AnyRejection, message: string): CommitReceipt => {
      const receipt: CommitReceipt = {
        receiptId: digestOf({
          kind: "scoop/commit-receipt",
          eventId: request.eventId,
          identity: request.identity,
          assertion: request.assertion,
          at,
          reason,
        }),
        eventId: request.eventId,
        identity: request.identity,
        field: request.assertion.field,
        commitment: "",
        receivedAt: at,
        sequence: -1,
        orderingSource: "adapter-receive-log",
        status: "REJECTED",
        reason,
        message,
      };
      this.commitReceipts.push(receipt);
      return receipt;
    };

    if (request.eventId !== this.config.eventId) return reject("WRONG_MARKET", `this service serves ${this.config.eventId}`);
    if (this.sealed) return reject("COMMIT_WINDOW_CLOSED", "the ledger is sealed");
    if (at < this.config.schedule.commitOpensAt) {
      return reject("COMMIT_NOT_OPEN", `the commit window opens at ${this.config.schedule.commitOpensAt}`);
    }
    if (at >= this.config.schedule.commitClosesAt) {
      return reject("COMMIT_WINDOW_CLOSED", `the commit window closed at ${this.config.schedule.commitClosesAt}`);
    }
    if (!HEX64.test(request.salt)) return reject("SALT_INVALID", "the salt must be 32 bytes, hex encoded");

    const sequence = this.nextSequence;
    const result = this.ledger.commit(request.eventId, request.identity, request.assertion, request.salt, at);
    if (!result.ok || !result.commitment) {
      return reject((result.reason as AnyRejection) ?? "COMMIT_WINDOW_CLOSED", `the ledger refused the commit: ${result.reason}`);
    }

    this.nextSequence += 1;
    const record: CommitRecord = {
      commitment: result.commitment.commitment,
      eventId: request.eventId,
      identity: request.identity,
      assertion: { ...request.assertion },
      salt: request.salt,
      sequence,
      committedAt: at,
      reveal: null,
      rejections: [],
      pendingAt: null,
    };
    this.commits.set(record.commitment, record);
    const receipt: CommitReceipt = {
      receiptId: digestOf({ kind: "scoop/commit-receipt", commitment: record.commitment, identity: record.identity, sequence, at }),
      eventId: record.eventId,
      identity: record.identity,
      field: record.assertion.field,
      commitment: record.commitment,
      receivedAt: at,
      sequence,
      orderingSource: "adapter-receive-log",
      status: "RECEIVED",
    };
    this.commitReceipts.push(receipt);
    return receipt;
  }

  /** Step 3: reveal, inside `[revealOpensAt, revealClosesAt)`. */
  reveal(request: RevealRequest): RevealReceipt {
    const at = request.at;
    if (request.eventId !== this.config.eventId) {
      return this.recordOrphan(request, "WRONG_MARKET", `this service serves ${this.config.eventId}`, at);
    }
    if (at < this.config.schedule.revealOpensAt) {
      return this.recordOrphan(request, "REVEAL_BEFORE_COMMIT_CLOSE", `the reveal window opens at ${this.config.schedule.revealOpensAt}`, at);
    }
    if (at >= this.config.schedule.revealClosesAt || this.sealed) {
      return this.recordOrphan(request, "REVEAL_WINDOW_CLOSED", `the reveal window closed at ${this.config.schedule.revealClosesAt}`, at);
    }

    const record = this.commits.get(request.commitment);
    if (!record) return this.recordOrphan(request, "NO_COMMIT_PAIR", "no commitment in this market has this id", at);
    if (record.identity !== request.identity) return this.recordOrphan(request, "IDENTITY_MISMATCH", "the reveal identity differs from the commit identity", at);
    if (record.reveal) return this.recordOrphan(request, "DUPLICATE", "this commitment was already revealed and accepted", at);

    // Recompute the commitment from the revealed payload: this is the hash check.
    if (createCommitment(record.eventId, record.identity, request.assertion, request.salt) !== record.commitment) {
      return this.recordOrphan(request, "COMMITMENT_MISMATCH", "the reveal does not reproduce the committed hash", at);
    }

    // Ordering: an earlier unadjudicated sequence holds this reveal back.
    const earlier = [...this.commits.values()].filter((entry) => entry.sequence < record.sequence && !this.isSettled(entry));
    if (earlier.length > 0) {
      record.pendingAt = at;
      const queued: RevealReceipt = this.receiptFor(
        record,
        "QUEUED",
        "QUEUED_OUT_OF_ORDER",
        `held behind ${earlier.length} earlier commit(s); order follows the receive log`,
        at,
      );
      this.queue.push(record.commitment);
      this.revealReceipts.push(queued);
      return queued;
    }
    return this.adjudicate(record, request.assertion, at);
  }

  /** Process queued reveals in frozen sequence order. */
  flushReveals(): RevealReceipt[] {
    const processed: RevealReceipt[] = [];
    this.queue.sort((left, right) => (this.commits.get(left)?.sequence ?? 0) - (this.commits.get(right)?.sequence ?? 0));
    while (this.queue.length > 0) {
      const commitment = this.queue.shift();
      if (!commitment) break;
      const record = this.commits.get(commitment);
      if (!record || record.reveal || record.rejections.length > 0) continue;
      const at = record.pendingAt ?? this.nowValue;
      processed.push(this.adjudicate(record, record.assertion, at));
    }
    return processed;
  }

  private isSettled(record: CommitRecord): boolean {
    return record.reveal !== null || record.rejections.length > 0;
  }

  private adjudicate(record: CommitRecord, assertion: EvidenceAssertion, at: number): RevealReceipt {
    const source = this.registry.check(assertion);
    const receipt = source.ok
      ? this.adjudicateAtLedger(record, assertion, at)
      : this.receiptFor(record, "REJECTED", source.reason ?? "SOURCE_NOT_IN_CONFIG", source.message, at);
    if (receipt.status === "ACCEPTED") record.reveal = receipt;
    else record.rejections.push(receipt);
    this.revealReceipts.push(receipt);
    this.adjudications.push({ sequence: record.sequence, record, receipt });
    return receipt;
  }

  private adjudicateAtLedger(record: CommitRecord, assertion: EvidenceAssertion, at: number): RevealReceipt {
    this.nowValue = at;
    const result = this.ledger.reveal({ commitment: record.commitment, wallet: record.identity, assertion, salt: record.salt }, at);
    if (!result.ok) {
      const reason = (result.rejection?.reason ?? "UNKNOWN_COMMITMENT") as RejectionReason;
      return this.receiptFor(record, "REJECTED", reason, result.rejection?.message ?? "the ledger rejected the reveal", at);
    }
    return this.receiptFor(
      record,
      "ACCEPTED",
      "ACCEPTED",
      result.supersedes ? `correction accepted; supersedes ${result.supersedes}` : "fact accepted",
      at,
      result.accepted?.versionId ?? null,
      result.supersedes ?? null,
    );
  }

  /** Step 4: the ledger seals. Sealing earlier than the reveal deadline throws. */
  finalize(at: number): AwardManifest {
    if (this.queue.length > 0) throw new Error(`${this.queue.length} reveal(s) are still queued; flush them before sealing`);
    this.nowValue = at;
    const manifest = this.ledger.finalize(at);
    this.ledgerManifest = manifest;
    this.sealedAt = at;
    this.sealed = true;
    return manifest;
  }

  getManifest(): AwardManifest | null {
    return this.ledgerManifest;
  }

  isSealed(): boolean {
    return this.sealed;
  }

  snapshotDigest(): string {
    return digestOf(this.ledger.snapshot());
  }

  /**
   * The frozen service log, in the exact order the ledger consumed it. Only
   * reveals that reached the ledger appear: adapter-level guards (window,
   * pairing, identity, source admissibility) never touch ledger state, so a
   * replay without them reproduces the same manifest.
   */
  log(): ServiceLogEntry[] {
    const entries: ServiceLogEntry[] = [];
    for (const record of this.commitRecords()) {
      entries.push({
        sequence: record.sequence,
        kind: "commit",
        identity: record.identity,
        eventId: record.eventId,
        assertion: record.assertion,
        salt: record.salt,
        commitment: record.commitment,
        at: record.committedAt,
      });
    }
    for (const adjudication of this.adjudications) {
      entries.push({
        sequence: adjudication.sequence,
        kind: "reveal",
        identity: adjudication.record.identity,
        eventId: adjudication.record.eventId,
        assertion: adjudication.record.assertion,
        salt: adjudication.record.salt,
        commitment: adjudication.record.commitment,
        at: adjudication.receipt.revealedAt,
      });
    }
    return entries;
  }

  /** Replay the log against a fresh ledger; `excludeCorrections` powers the comparator. */
  replay(options: { excludeCorrections?: boolean } = {}): ReplayResult {
    const excluded = new Set<number>();
    if (options.excludeCorrections) {
      for (const record of this.commitRecords()) if (this.isCorrection(record)) excluded.add(record.sequence);
    }
    const entries = this.log().filter((entry) => !excluded.has(entry.sequence));
    return replayLog(this.config, entries, excluded, this.sealedAt ?? this.config.schedule.finalizeAt);
  }

  isCorrection(record: { assertion: EvidenceAssertion }): boolean {
    return this.config.sources.some(
      (source) =>
        source.publisher === record.assertion.publisher &&
        source.record === record.assertion.record &&
        Boolean(source.supersedes),
    );
  }

  commitRecords(): CommitRecord[] {
    return [...this.commits.values()].sort((left, right) => left.sequence - right.sequence);
  }

  getCommitReceipts(): readonly CommitReceipt[] {
    return this.commitReceipts;
  }

  getRevealReceipts(): readonly RevealReceipt[] {
    return this.revealReceipts;
  }

  getPostSealRejections() {
    return this.ledger.getPostSealRejections();
  }

  /** Per-submission outcomes in sequence order, with the payout each earns. */
  submissionOutcomes(manifest: AwardManifest): SubmissionOutcome[] {
    const awardByVersion = new Map<string, number>();
    for (const award of manifest.awards) awardByVersion.set(award.versionId, award.amount);
    return this.commitRecords().map((record) => {
      const final = record.reveal ?? record.rejections[record.rejections.length - 1] ?? null;
      const accepted = record.reveal !== null;
      const versionId = record.reveal?.versionId ?? null;
      return {
        sequence: record.sequence,
        identity: record.identity,
        field: record.assertion.field,
        commitment: record.commitment,
        status: accepted ? "ACCEPTED" : final ? "REJECTED" : "QUEUED",
        reason: (final?.reason ?? "UNCOMMITTED") as RevealOutcome,
        message: final?.message ?? "committed but never revealed",
        versionId,
        supersedes: record.reveal?.supersedes ?? null,
        payoutBaseUnits: versionId ? awardByVersion.get(versionId) ?? 0 : 0,
      };
    });
  }

  /** Active facts plus the supersession history the ledger itself does not retain. */
  activeFacts(): ActiveFactEntry[] {
    const ledgerFacts: readonly AcceptedFact[] = this.ledger.getAcceptedFacts();
    const entries: ActiveFactEntry[] = [];
    for (const fact of ledgerFacts) {
      const versions = this.commitRecords()
        .map((record) => record.reveal)
        .filter((reveal): reveal is RevealReceipt => Boolean(reveal && reveal.status === "ACCEPTED" && reveal.field === fact.field));
      const correctedBy = new Map<string, string>();
      for (const reveal of versions) if (reveal.supersedes) correctedBy.set(reveal.supersedes, reveal.versionId ?? "");
      const source = this.config.sources.find((record) => record.publisher === fact.publisher && record.record === fact.record);
      entries.push({
        slot: fact.field,
        value: fact.value,
        versionId: fact.versionId,
        identity: fact.wallet,
        source: {
          publisher: fact.publisher,
          record: fact.record,
          publishedAt: source?.publishedAt ?? 0,
          location: source?.location ?? "unpublished",
        },
        excerpt: fact.excerpt,
        history: versions.map((reveal) => ({
          versionId: reveal.versionId ?? "",
          identity: reveal.identity,
          value: this.valueOf(reveal),
          supersededBy: correctedBy.get(reveal.versionId ?? "") ?? null,
        })),
      });
    }
    return entries;
  }

  private valueOf(reveal: RevealReceipt): string | boolean | number {
    const record = this.commitRecords().find((entry) => entry.commitment === reveal.commitment);
    return record?.assertion.value ?? "";
  }

  outcome(): { outcome: Outcome; reason: string } {
    return deriveOutcome(this.config, this.ledger.getAcceptedFacts(), this.registry.conflicts());
  }

  private recordOrphan(request: RevealRequest, reason: AnyRejection, message: string, at: number): RevealReceipt {
    const receipt: RevealReceipt = {
      receiptId: digestOf({ kind: "scoop/reveal-receipt", commitment: request.commitment, reason, at, identity: request.identity }),
      eventId: request.eventId,
      identity: request.identity,
      field: request.assertion.field,
      commitment: request.commitment,
      sequence: this.commits.get(request.commitment)?.sequence ?? -1,
      revealedAt: at,
      status: "REJECTED",
      reason,
      message,
      supersedes: null,
      isCorrection: this.isCorrection(request),
      source: { publisher: request.assertion.publisher, record: request.assertion.record, publishedAt: 0 },
    };
    this.revealReceipts.push(receipt);
    return receipt;
  }

  private receiptFor(
    record: CommitRecord,
    status: RevealReceipt["status"],
    reason: RevealOutcome,
    message: string,
    at: number,
    versionId: string | null = null,
    supersedes: string | null = null,
  ): RevealReceipt {
    return {
      receiptId: digestOf({ kind: "scoop/reveal-receipt", commitment: record.commitment, status, reason, at, versionId }),
      eventId: record.eventId,
      identity: record.identity,
      field: record.assertion.field,
      commitment: record.commitment,
      sequence: record.sequence,
      revealedAt: at,
      status,
      reason,
      message,
      versionId: versionId ?? undefined,
      supersedes,
      isCorrection: this.isCorrection(record),
      source: {
        publisher: record.assertion.publisher,
        record: record.assertion.record,
        publishedAt: this.registry.find(record.assertion.publisher, record.assertion.record)?.publishedAt ?? 0,
      },
    };
  }
}

/** Deterministic replay of a frozen log against a fresh ledger. */
export function replayLog(
  config: ListingConfig,
  entries: readonly ServiceLogEntry[],
  excludedSequences: Iterable<number> = [],
  finalizeAt: number = config.schedule.finalizeAt,
): ReplayResult {
  const registry = new SourceRegistry(config);
  let clock = config.schedule.listedAt;
  const ledger = new EvidenceLedger(toLedgerListing(config), (assertion) => registry.verifies(assertion), () => clock);
  for (const entry of entries) {
    if (entry.kind !== "commit") continue;
    const committed = ledger.commit(entry.eventId, entry.identity, entry.assertion, entry.salt, entry.at);
    if (!committed.ok) throw new Error(`replay: commit at sequence ${entry.sequence} refused: ${committed.reason}`);
  }
  for (const entry of entries) {
    if (entry.kind !== "reveal") continue;
    clock = entry.at;
    ledger.reveal({ commitment: entry.commitment, wallet: entry.identity, assertion: entry.assertion, salt: entry.salt }, entry.at);
  }
  clock = finalizeAt;
  const manifest = ledger.finalize(finalizeAt);
  return {
    manifest,
    manifestDigest: digestOf(manifest),
    outcome: deriveOutcome(config, ledger.getAcceptedFacts(), registry.conflicts()).outcome,
    excludedSequences: [...excludedSequences].sort((left, right) => left - right),
  };
}

export const SERVICE_VERSION = INTEGRATION_VERSION;
export const SERVICE_RUBRIC = RUBRIC_VERSION;
export type { AdapterRejection, FactSlot };
