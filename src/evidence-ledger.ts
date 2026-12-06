/**
 * FirstPrint evidence ledger — Rubric v0.
 *
 * A self-contained, in-memory evidence ledger for a prediction-market
 * resolution layer. It implements a frozen novelty rubric:
 *
 * - the market listing is frozen at creation;
 * - reports arrive as commit–reveal commitments;
 * - a revealed fact qualifies only when it supplies a required field the
 *   accepted set lacked, or corrects an accepted outcome/eligibility field
 *   with stronger official evidence;
 * - awards are paid once per qualifying fact, capped by the reward budget,
 *   with unused budget left undistributed;
 * - finalization is idempotent and corrections follow frozen precedence.
 *
 * The module has no runtime dependency beyond `node:crypto`. It never
 * moves funds: `finalize()` returns an award manifest for the host to pay.
 *
 * SOURCE: Qualia senior draft, workspace "FirstPrint evidence ledger"
 * (4 Dec 2026). Transcribed from the Qualia editor via the browser agent;
 * see TRANSCRIPTION-REPAIRS.md for any gaps repaired locally.
 *
 * CORRECTED (MANDATE4, SYS-2612-001.6): Qualia confirmed the eight defects
 * D1–D8 that ADOPTION.md flagged and specified a fix for each. Every fixed
 * site is marked `[Dn]` inline; CORRECTED.md carries the per-flag record,
 * the interpretation notes, and the test evidence.
 */

import { createHash, randomBytes } from "node:crypto";

export const RUBRIC_VERSION = "Rubric v0" as const;
export type RubricVersion = typeof RUBRIC_VERSION;

export type WalletId = string;
export type EventId = string;
export type FieldName = string;
export type EvidenceValue = string | boolean | number;

export interface SourceRef {
  publisher: string;
  record: string;
}

export interface FieldDomain {
  field: FieldName;
  kind: "string" | "boolean" | "integer";
  /** Allowed values for string fields. Omitted for boolean/integer fields. */
  values?: readonly string[];
}

export interface Listing {
  eventId: EventId;
  question: string;
  /** Frozen at listing time. */
  listedAt: number;
  revealOpensAt: number;
  cutoff: number;
  sourceAllowlist: readonly SourceRef[];
  requiredFields: readonly FieldDomain[];
  /** Fields an official correction may replace after acceptance. */
  correctableFields: readonly FieldName[];
  correctionPolicy: "official-overrides";
  /** Official sources, with the precedence used for corrections. */
  officialSources: readonly (SourceRef & { precedence: number })[];
  rewardBudget: number;
  rewardPerFact: number;
}

export interface EvidenceAssertion {
  field: FieldName;
  value: EvidenceValue;
  publisher: string;
  record: string;
  excerpt: string;
}

export type CommitmentInput = readonly [
  "FirstPrint/commit",
  EventId,
  WalletId,
  RubricVersion,
  [FieldName, EvidenceValue, string, string, string],
  string,
];

export interface Commitment {
  commitment: string;
  eventId: EventId;
  wallet: WalletId;
  assertion: EvidenceAssertion;
  salt: string;
  committedAt: number;
  revealedAt: number | null;
}

export interface CommitResult {
  ok: boolean;
  commitment?: Commitment;
  reason?: string;
}

export interface RevealInput {
  commitment: string;
  wallet: WalletId;
  assertion: EvidenceAssertion;
  salt: string;
}

export type RejectionReason =
  | "DUPLICATE"
  | "MIRROR_OR_PARAPHRASE"
  | "NON_MATERIAL_CORROBORATION"
  | "PLACEHOLDER"
  | "OUT_OF_WINDOW"
  | "INADMISSIBLE_SOURCE"
  | "CORRECTION_NOT_STRONGER"
  | "CORRECTION_NOT_ALLOWED"
  | "UNVERIFIED_EVIDENCE"
  | "UNKNOWN_COMMITMENT"
  | "COMMITMENT_MISMATCH"
  | "UNREVEALED"
  /** [D4] the supplied salt (or commitment id) is not 64 hex characters. */
  | "INVALID_SALT"
  /** [D2] the ledger is sealed; the reveal is receipted and changes nothing. */
  | "FINALIZED";

export interface RejectionReceipt {
  commitment: string;
  wallet: WalletId;
  field: FieldName;
  reason: RejectionReason;
  message: string;
  /** The accepted version this rejection is linked to, when one exists. */
  linkedVersionId: string | null;
  at: number;
}

export interface AcceptedFact {
  field: FieldName;
  value: EvidenceValue;
  publisher: string;
  record: string;
  excerpt: string;
  wallet: WalletId;
  versionId: string;
}

export interface AcceptedVersion {
  fact: EvidenceAssertion;
  versionId: string;
  wallet: WalletId;
  commitment: string;
  revealedAt: number;
  precedence: number;
  supersededBy: string | null;
}

export interface RevealResult {
  ok: boolean;
  accepted?: AcceptedVersion;
  supersedes?: string;
  rejection?: RejectionReceipt;
}

export interface Award {
  awardId: string;
  wallet: WalletId;
  field: FieldName;
  versionId: string;
  amount: number;
}

export interface AwardManifest {
  eventId: EventId;
  rubricVersion: RubricVersion;
  /** [D6] SHA-256 over the canonical JSON of the listing that produced this manifest. */
  templateHash: string;
  awards: readonly Award[];
  acceptedFacts: readonly AcceptedFact[];
  rejections: readonly RejectionReceipt[];
  totalAwarded: number;
  undistributedBudget: number;
  finalizedAt: number;
}

/** [D6] Serializable ledger state, as written by `snapshot()` and read by `load()`. */
export interface LedgerState {
  schema: "FirstPrint/ledger-state";
  schemaVersion: 1;
  templateHash: string;
  listing: Listing;
  commitments: Commitment[];
  accepted: AcceptedVersion[];
  rejections: RejectionReceipt[];
  postSealRejections: RejectionReceipt[];
  nextVersion: number;
  manifest: AwardManifest | null;
}

export type Verifier = (assertion: EvidenceAssertion) => boolean;

/** [D3] [D6] Protocol violations that are thrown rather than receipted. */
export class LedgerError extends Error {
  readonly code: "FINALIZE_BEFORE_CUTOFF" | "TEMPLATE_MISMATCH" | "STATE_INVALID";

  constructor(code: "FINALIZE_BEFORE_CUTOFF" | "TEMPLATE_MISMATCH" | "STATE_INVALID", message: string) {
    super(`${code}: ${message}`);
    this.name = "LedgerError";
    this.code = code;
  }
}

const PLACEHOLDER_VALUES = new Set([
  "",
  "tbd",
  "tba",
  "to be determined",
  "n/a",
  "na",
  "none",
  "pending",
  "todo",
  "fixme",
  "contoh",
  "example",
  "null",
  "undefined",
]);

/**
 * [D8] Placeholder shapes, applied to every excerpt and to every string value
 * regardless of the value's type. Covers the draft's named cases (TBD, TODO,
 * "[...]", "contoh") plus the ellipsis/placeholder-stub family.
 */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^(tbd|tba|todo|fixme|pending|contoh|example)\b/i,
  /^\[?\s*(?:\.{2,}|…|x{3,}|\?{2,})\s*\]?$/i,
  /^\{\{.*\}\}$/,
  /^<[^>]*>$/,
];

const HEX64 = /^[0-9a-fA-F]{64}$/;

function isHex64(value: unknown): value is string {
  return typeof value === "string" && HEX64.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeExcerpt(value: string): string {
  return canonicalizeText(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** [D8] True for empty, whitespace-only, punctuation-only and placeholder text. */
function isPlaceholderText(value: string): boolean {
  const canonical = canonicalizeText(value);
  if (canonical.length === 0) return true;
  if (normalizeExcerpt(value).length === 0) return true;
  if (PLACEHOLDER_VALUES.has(canonical)) return true;
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(canonical));
}

function canonicalPayloadKey(assertion: EvidenceAssertion): string {
  return JSON.stringify([assertion.field, assertion.value, assertion.publisher, assertion.record, assertion.excerpt]);
}

function isSafeEvidenceValue(value: unknown): value is EvidenceValue {
  return typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isSafeInteger(value));
}

function sourceKey(publisher: string, record: string): string {
  return `${publisher} ${record}`;
}

/** [D6] Deterministic JSON: object keys sorted at every depth, undefined omitted. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

/** [D5] [D7] Copy a JSON-shaped value; nothing survives that could alias the source. */
function deepCopyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** [D5] [D7] Freeze a value and every object/array it contains. */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

export function computeCommitment(input: CommitmentInput): string {
  return createHash("sha256").update(JSON.stringify(input), "utf8").digest("hex");
}

export function createCommitment(eventId: EventId, wallet: WalletId, assertion: EvidenceAssertion, salt: string = randomBytes(32).toString("hex")): string {
  const input: CommitmentInput = [
    "FirstPrint/commit",
    eventId,
    wallet,
    RUBRIC_VERSION,
    [assertion.field, assertion.value, assertion.publisher, assertion.record, assertion.excerpt],
    salt,
  ];
  return computeCommitment(input);
}

export function computeAwardId(eventId: EventId, field: FieldName): string {
  return createHash("sha256")
    .update(JSON.stringify(["FirstPrint/award", eventId, RUBRIC_VERSION, field]), "utf8")
    .digest("hex");
}

/** [D6] SHA-256 over the canonical JSON of the whole listing. */
export function computeTemplateHash(listing: Listing): string {
  return createHash("sha256").update(canonicalJson(listing), "utf8").digest("hex");
}

/**
 * [D5] Deep-copy the whole config JSON and recursively freeze the copy —
 * including FieldDomain objects, their `values` arrays, and any nested extra
 * config the listing carries. Nothing the caller still holds can reach the
 * ledger's copy, and nothing the ledger holds can be mutated by a holder.
 */
export function freezeMarketConfig(listing: Listing): Listing {
  return deepFreeze(deepCopyJson(listing));
}

/** [D6] Validate the Listing shape: required fields present, every values non-empty. */
function validateListing(listing: Listing): void {
  if (!listing.eventId || !listing.question) throw new Error("Listing requires an eventId and a question.");
  if (!(listing.listedAt <= listing.revealOpensAt && listing.revealOpensAt < listing.cutoff)) {
    throw new Error("Listing requires listedAt <= revealOpensAt < cutoff.");
  }
  if (listing.sourceAllowlist.length === 0) throw new Error("Listing requires a non-empty source allowlist.");
  if (new Set(listing.sourceAllowlist.map((s) => sourceKey(s.publisher, s.record))).size !== listing.sourceAllowlist.length) {
    throw new Error("Source allowlist entries must be unique.");
  }
  if (!Array.isArray(listing.requiredFields) || listing.requiredFields.length === 0) {
    throw new Error("Listing requires at least one required field.");
  }
  if (new Set(listing.requiredFields.map((f) => f.field)).size !== listing.requiredFields.length) {
    throw new Error("Required field names must be unique.");
  }
  for (const domain of listing.requiredFields) {
    if (!domain.field) throw new Error("Every required field needs a name.");
    if (domain.kind !== "string" && domain.kind !== "boolean" && domain.kind !== "integer") {
      throw new Error(`Required field ${domain.field} has an unknown kind.`);
    }
    // [D6] any declared values list must be non-empty; string fields need one.
    if (domain.kind === "string") {
      if (!Array.isArray(domain.values) || domain.values.length === 0) {
        throw new Error(`String field ${domain.field} requires an allowed-values list.`);
      }
    } else if (domain.values !== undefined && (!Array.isArray(domain.values) || domain.values.length === 0)) {
      throw new Error(`Field ${domain.field} declares an empty allowed-values list.`);
    }
  }
  if (!Number.isSafeInteger(listing.rewardBudget) || listing.rewardBudget < 0) {
    throw new Error("rewardBudget must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(listing.rewardPerFact) || listing.rewardPerFact <= 0) {
    throw new Error("rewardPerFact must be a positive safe integer.");
  }
}

export class EvidenceLedger {
  private readonly listing: Listing;
  private readonly templateHash: string;
  private readonly verifier: Verifier;
  private readonly commitments = new Map<string, Commitment>();
  private readonly accepted = new Map<FieldName, AcceptedVersion>();
  private readonly rejections: RejectionReceipt[] = [];
  /** [D7] post-seal receipts live here, never in the sealed manifest. */
  private readonly postSealRejections: RejectionReceipt[] = [];
  /** [D4] every salt already used, lowercased; survives a state restore. */
  private readonly usedSalts = new Set<string>();
  private finalizedManifest: AwardManifest | null = null;
  private nextVersion = 1;

  constructor(listing: Listing, verifier: Verifier, private readonly now: () => number = () => Date.now()) {
    validateListing(listing);
    this.listing = freezeMarketConfig(listing);
    this.templateHash = computeTemplateHash(this.listing);
    this.verifier = verifier;
  }

  commit(eventId: EventId, wallet: WalletId, assertion: EvidenceAssertion, salt: string, at: number = this.now()): CommitResult {
    if (eventId !== this.listing.eventId) return { ok: false, reason: "UNKNOWN_COMMITMENT" };
    if (!(at >= this.listing.listedAt && at < this.listing.revealOpensAt)) {
      return { ok: false, reason: "OUT_OF_WINDOW" };
    }
    if (!isSafeEvidenceValue(assertion.value)) return { ok: false, reason: "COMMITMENT_MISMATCH" };
    // [D4] a salt is 32 bytes of entropy, hex encoded: 64 characters, no more.
    if (!isHex64(salt)) return { ok: false, reason: "INVALID_SALT" };
    const commitment = computeCommitment([
      "FirstPrint/commit",
      eventId,
      wallet,
      RUBRIC_VERSION,
      [assertion.field, assertion.value, assertion.publisher, assertion.record, assertion.excerpt],
      salt,
    ]);
    // [D1] an existing commitment id is rejected, never overwritten: the reveal
    // marker on a consumed commitment cannot be reset by re-committing.
    if (this.commitments.has(commitment)) return { ok: false, reason: "DUPLICATE" };
    // [D4] salt reuse is refused across the whole ledger, case-insensitively.
    const saltKey = salt.toLowerCase();
    if (this.usedSalts.has(saltKey)) return { ok: false, reason: "SALT_REUSE" };
    const record: Commitment = { commitment, eventId, wallet, assertion: { ...assertion }, salt, committedAt: at, revealedAt: null };
    this.commitments.set(commitment, record);
    this.usedSalts.add(saltKey);
    return { ok: true, commitment: record };
  }

  reveal(input: RevealInput, at: number = this.now()): RevealResult {
    // [D2] the sealed status is checked first — before time, before validation,
    // before anything is read. A post-finalize reveal is receipted publicly and
    // changes no ledger state; the receipt lands in the separate post-seal log.
    if (this.finalizedManifest) {
      return this.rejectPostSeal(input, at);
    }
    const commitment = this.commitments.get(input.commitment);
    if (!commitment) {
      return {
        ok: false,
        rejection: {
          commitment: input.commitment,
          wallet: input.wallet,
          field: input.assertion.field,
          reason: "UNKNOWN_COMMITMENT",
          message: "No matching commitment was recorded for this market.",
          linkedVersionId: null,
          at: this.now(),
        },
      };
    }
    // [D1] a consumed commitment answers duplicate-reveal and mutates nothing:
    // no second adjudication, no second receipt, no second version.
    if (commitment.revealedAt !== null) {
      return {
        ok: false,
        rejection: this.receipt(commitment, "DUPLICATE", "This commitment was already revealed.", null, at),
      };
    }
    if (commitment.wallet !== input.wallet) {
      return this.reject(commitment, "COMMITMENT_MISMATCH", "The reveal wallet does not match the commitment wallet.", null);
    }
    // [D4] the revealed salt and the commitment id are both 64-hex strings.
    if (!isHex64(input.salt) || !isHex64(input.commitment)) {
      return this.reject(commitment, "INVALID_SALT", "The salt and the commitment id must be 64 hex characters.", null);
    }
    const expected = computeCommitment([
      "FirstPrint/commit",
      commitment.eventId,
      commitment.wallet,
      RUBRIC_VERSION,
      [input.assertion.field, input.assertion.value, input.assertion.publisher, input.assertion.record, input.assertion.excerpt],
      input.salt,
    ]);
    if (expected !== commitment.commitment) {
      return this.reject(commitment, "COMMITMENT_MISMATCH", "The reveal does not match the recorded commitment.", null);
    }
    if (!(at >= this.listing.revealOpensAt && at < this.listing.cutoff)) {
      return this.reject(commitment, "OUT_OF_WINDOW", "The reveal arrived outside the reveal window.", null);
    }
    const assertion = input.assertion;
    // Check order follows the fixture spec: required-field membership,
    // then source admissibility, then placeholder, then value domain,
    // then the caller's verifier.
    if (!this.listing.requiredFields.some((f) => f.field === assertion.field)) {
      return this.reject(commitment, "UNVERIFIED_EVIDENCE", "The asserted field is not in the required field set.", null);
    }
    if (!this.isAdmissibleSource(assertion)) {
      return this.reject(commitment, "INADMISSIBLE_SOURCE", "Source is not on the frozen allowlist.", null);
    }
    if (this.isPlaceholder(assertion)) {
      return this.reject(commitment, "PLACEHOLDER", "Evidence contains a placeholder value.", null);
    }
    if (!this.assertRequiredFieldValue(assertion)) {
      return this.reject(commitment, "UNVERIFIED_EVIDENCE", "The asserted value is outside the required field domain.", null);
    }
    if (!this.verifier(assertion)) {
      return this.reject(commitment, "UNVERIFIED_EVIDENCE", "The verifier does not confirm this assertion against its source record.", null);
    }
    // A source is authoritative enough to support a correction only when it
    // is marked official and its frozen precedence is positive.
    const isOfficial = this.listing.officialSources.some((entry) => entry.publisher === assertion.publisher && entry.record === assertion.record);
    const precedence = this.sourcePrecedence(assertion);
    const current = this.accepted.get(assertion.field);
    if (current) {
      if (canonicalPayloadKey(current.fact) === canonicalPayloadKey(assertion)) {
        return this.reject(commitment, "DUPLICATE", "The accepted set already contains these exact bytes.", current.versionId);
      }
      if (this.isMirrorOrParaphrase(assertion, current.fact)) {
        return this.reject(commitment, "MIRROR_OR_PARAPHRASE", "The fact restates or mirrors the accepted fact.", current.versionId);
      }
      const currentPrecedence = this.sourcePrecedence(current.fact);
      if (assertion.value !== current.fact.value) {
        if (this.listing.correctionPolicy !== "official-overrides" || !isOfficial || precedence <= currentPrecedence) {
          return this.reject(commitment, "CORRECTION_NOT_STRONGER", "A correction needs stronger official evidence than the accepted version.", current.versionId);
        }
        if (!this.listing.correctableFields.includes(assertion.field)) {
          return this.reject(commitment, "CORRECTION_NOT_ALLOWED", "This field cannot be corrected after acceptance.", current.versionId);
        }
        return this.acceptCorrection(commitment, assertion, current, precedence, at);
      }
      return this.reject(commitment, "NON_MATERIAL_CORROBORATION", "Same-value corroboration adds no new material fact.", current.versionId);
    }
    return this.acceptNewFact(commitment, assertion, at);
  }

  private acceptNewFact(commitment: Commitment, assertion: EvidenceAssertion, at: number): RevealResult {
    // [D1] the reveal consumes the commitment.
    commitment.revealedAt = at;
    const versionId = `v${this.nextVersion}`;
    this.nextVersion += 1;
    const accepted: AcceptedVersion = {
      fact: { ...assertion },
      versionId,
      wallet: commitment.wallet,
      commitment: commitment.commitment,
      revealedAt: at,
      precedence: this.sourcePrecedence(assertion),
      supersededBy: null,
    };
    this.accepted.set(assertion.field, accepted);
    return { ok: true, accepted };
  }

  private acceptCorrection(commitment: Commitment, assertion: EvidenceAssertion, current: AcceptedVersion, precedence: number, at: number): RevealResult {
    // [D1] the reveal consumes the commitment.
    commitment.revealedAt = at;
    const versionId = `v${this.nextVersion}`;
    this.nextVersion += 1;
    current.supersededBy = versionId;
    const accepted: AcceptedVersion = {
      fact: { ...assertion },
      versionId,
      wallet: commitment.wallet,
      commitment: commitment.commitment,
      revealedAt: at,
      precedence,
      supersededBy: null,
    };
    this.accepted.set(assertion.field, accepted);
    return { ok: true, accepted, supersedes: current.versionId };
  }

  /** Build a receipt without recording it (used by the no-mutation guards). */
  private receipt(commitment: Commitment, reason: RejectionReason, message: string, linkedVersionId: string | null, at: number): RejectionReceipt {
    return {
      commitment: commitment.commitment,
      wallet: commitment.wallet,
      field: commitment.assertion.field,
      reason,
      message,
      linkedVersionId,
      at,
    };
  }

  private reject(commitment: Commitment, reason: RejectionReason, message: string, linkedVersionId: string | null): RevealResult {
    const receipt = this.receipt(commitment, reason, message, linkedVersionId, this.now());
    this.rejections.push(receipt);
    return { ok: false, rejection: receipt };
  }

  /** [D2] [D7] a post-seal reveal: public receipt, separate log, no manifest change. */
  private rejectPostSeal(input: RevealInput, at: number): RevealResult {
    const receipt: RejectionReceipt = {
      commitment: input.commitment,
      wallet: input.wallet,
      field: input.assertion.field,
      reason: "FINALIZED",
      message: "The ledger is sealed; the reveal was received after finalization and changed nothing.",
      linkedVersionId: null,
      at,
    };
    this.postSealRejections.push(receipt);
    return { ok: false, rejection: receipt };
  }

  private assertRequiredFieldValue(assertion: EvidenceAssertion): boolean {
    const domain = this.listing.requiredFields.find((f) => f.field === assertion.field);
    if (!domain) return false;
    if (domain.kind === "string") return typeof assertion.value === "string" && (domain.values?.includes(assertion.value as string) ?? false);
    if (domain.kind === "boolean") return typeof assertion.value === "boolean";
    return typeof assertion.value === "number" && Number.isSafeInteger(assertion.value);
  }

  /** [D8] the placeholder gate applies to every value type. */
  private isPlaceholder(assertion: EvidenceAssertion): boolean {
    if (isPlaceholderText(assertion.excerpt)) return true;
    if (typeof assertion.value === "string" && isPlaceholderText(assertion.value)) return true;
    return false;
  }

  private isAdmissibleSource(assertion: EvidenceAssertion): boolean {
    return this.listing.sourceAllowlist.some((entry) => entry.publisher === assertion.publisher && entry.record === assertion.record);
  }

  private isMirrorOrParaphrase(assertion: EvidenceAssertion, acceptedFact: EvidenceAssertion): boolean {
    if (assertion.value !== acceptedFact.value) return false;
    if (assertion.publisher === acceptedFact.publisher && assertion.record === acceptedFact.record) return false;
    return normalizeExcerpt(assertion.excerpt) === normalizeExcerpt(acceptedFact.excerpt) || canonicalizeText(assertion.excerpt) === canonicalizeText(acceptedFact.excerpt);
  }

  private sourcePrecedence(assertion: EvidenceAssertion): number {
    const official = this.listing.officialSources.find((entry) => entry.publisher === assertion.publisher && entry.record === assertion.record);
    return official?.precedence ?? 0;
  }

  /** [D6] the hash of the listing this ledger was built from. */
  getTemplateHash(): string {
    return this.templateHash;
  }

  finalize(at: number = this.now()): AwardManifest {
    if (this.finalizedManifest) return this.finalizedManifest;
    // [D3] sealing before the reveal deadline is refused; exactly at the
    // deadline, and any later moment, is allowed.
    if (at < this.listing.cutoff) {
      throw new LedgerError("FINALIZE_BEFORE_CUTOFF", `finalize() was called at ${at}, before the reveal deadline ${this.listing.cutoff}.`);
    }
    const awards: Award[] = [];
    let remainingBudget = this.listing.rewardBudget;
    for (const accepted of this.accepted.values()) {
      if (accepted.supersededBy !== null) continue;
      if (remainingBudget < this.listing.rewardPerFact) continue;
      remainingBudget -= this.listing.rewardPerFact;
      const award: Award = {
        awardId: computeAwardId(this.listing.eventId, accepted.fact.field),
        wallet: accepted.wallet,
        field: accepted.fact.field,
        versionId: accepted.versionId,
        amount: this.listing.rewardPerFact,
      };
      awards.push(award);
    }
    const acceptedFacts: AcceptedFact[] = [...this.accepted.values()]
      .filter((accepted) => accepted.supersededBy === null)
      .map((accepted) => ({
        field: accepted.fact.field,
        value: accepted.fact.value,
        publisher: accepted.fact.publisher,
        record: accepted.fact.record,
        excerpt: accepted.fact.excerpt,
        wallet: accepted.wallet,
        versionId: accepted.versionId,
      }));
    // [D7] the manifest is built from frozen copies — both arrays, every entry,
    // every nested value — so later activity cannot reach the sealed snapshot.
    const manifest: AwardManifest = deepFreeze({
      eventId: this.listing.eventId,
      rubricVersion: RUBRIC_VERSION,
      templateHash: this.templateHash,
      awards: deepCopyJson(awards),
      acceptedFacts: deepCopyJson(acceptedFacts),
      rejections: deepCopyJson(this.rejections),
      totalAwarded: awards.reduce((sum, award) => sum + award.amount, 0),
      undistributedBudget: remainingBudget,
      finalizedAt: at,
    });
    this.finalizedManifest = manifest;
    return manifest;
  }

  getAcceptedFacts(): readonly AcceptedFact[] {
    return [...this.accepted.values()]
      .filter((accepted) => accepted.supersededBy === null)
      .map((accepted) => ({
        field: accepted.fact.field,
        value: accepted.fact.value,
        publisher: accepted.fact.publisher,
        record: accepted.fact.record,
        excerpt: accepted.fact.excerpt,
        wallet: accepted.wallet,
        versionId: accepted.versionId,
      }));
  }

  getManifest(): AwardManifest | null {
    return this.finalizedManifest;
  }

  /** [D2] [D7] receipts for reveals that arrived after the seal. */
  getPostSealRejections(): readonly RejectionReceipt[] {
    return this.postSealRejections;
  }

  /** [D6] export the full ledger state, template hash included. */
  snapshot(): LedgerState {
    return deepFreeze(
      deepCopyJson({
        schema: "FirstPrint/ledger-state" as const,
        schemaVersion: 1 as const,
        templateHash: this.templateHash,
        listing: this.listing,
        commitments: [...this.commitments.values()],
        accepted: [...this.accepted.values()],
        rejections: this.rejections,
        postSealRejections: this.postSealRejections,
        nextVersion: this.nextVersion,
        manifest: this.finalizedManifest,
      }),
    );
  }

  /**
   * [D4] [D6] restore a ledger from `snapshot()` state. The listing is
   * re-validated and its template hash recomputed; a missing or mismatched
   * hash rejects the state. Salt reuse is rebuilt from the restored
   * commitments, so a restored ledger refuses a reused salt too.
   */
  static load(state: unknown, verifier: Verifier, now: () => number = () => Date.now()): EvidenceLedger {
    if (!isRecord(state)) throw new LedgerError("STATE_INVALID", "ledger state must be an object.");
    if (state.schema !== "FirstPrint/ledger-state" || state.schemaVersion !== 1) {
      throw new LedgerError("STATE_INVALID", "unrecognised ledger state schema.");
    }
    const templateHash = state.templateHash;
    if (!isHex64(templateHash)) {
      throw new LedgerError("TEMPLATE_MISMATCH", "state carries no valid templateHash.");
    }
    if (!isRecord(state.listing)) {
      throw new LedgerError("TEMPLATE_MISMATCH", "state carries no listing.");
    }
    // The constructor validates the listing shape and recomputes the hash.
    const ledger = new EvidenceLedger(state.listing as unknown as Listing, verifier, now);
    if (ledger.templateHash !== templateHash.toLowerCase()) {
      throw new LedgerError("TEMPLATE_MISMATCH", "state templateHash does not match its listing.");
    }
    for (const record of asArray<Commitment>(state.commitments, "commitments")) {
      if (!isHex64(record.commitment)) throw new LedgerError("STATE_INVALID", "restored commitment id is not 64 hex characters.");
      if (!isHex64(record.salt)) throw new LedgerError("STATE_INVALID", "restored commitment salt is not 64 hex characters.");
      if (ledger.commitments.has(record.commitment)) throw new LedgerError("STATE_INVALID", "state repeats a commitment id.");
      const saltKey = record.salt.toLowerCase();
      if (ledger.usedSalts.has(saltKey)) throw new LedgerError("STATE_INVALID", "state reuses a salt.");
      ledger.usedSalts.add(saltKey);
      ledger.commitments.set(record.commitment, { ...record, assertion: { ...record.assertion } });
    }
    for (const version of asArray<AcceptedVersion>(state.accepted, "accepted")) {
      ledger.accepted.set(version.fact.field, { ...version, fact: { ...version.fact } });
    }
    ledger.rejections.push(...asArray<RejectionReceipt>(state.rejections, "rejections"));
    ledger.postSealRejections.push(...asArray<RejectionReceipt>(state.postSealRejections, "postSealRejections"));
    if (!Number.isSafeInteger(state.nextVersion) || (state.nextVersion as number) < 1) {
      throw new LedgerError("STATE_INVALID", "state.nextVersion must be a positive safe integer.");
    }
    ledger.nextVersion = state.nextVersion as number;
    if (state.manifest !== null && state.manifest !== undefined) {
      if (!isRecord(state.manifest)) throw new LedgerError("STATE_INVALID", "state.manifest must be an object or null.");
      const manifest = state.manifest as unknown as AwardManifest;
      if (manifest.templateHash !== ledger.templateHash) {
        throw new LedgerError("TEMPLATE_MISMATCH", "sealed manifest does not belong to this listing.");
      }
      ledger.finalizedManifest = deepFreeze(deepCopyJson(manifest));
    }
    return ledger;
  }
}

function asArray<T>(value: unknown, label: string): T[] {
  if (!Array.isArray(value)) throw new LedgerError("STATE_INVALID", `state.${label} must be an array.`);
  return value as T[];
}
