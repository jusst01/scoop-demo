/**
 * Scoop — integration types (MANDATE5, spec INTEGRATION-PACK.md).
 *
 * The adopted evidence ledger (`src/evidence-ledger.ts`, Rubric v0) owns
 * eligibility, ordering, duplication, correction precedence and award
 * allocation. Nothing here re-implements those rules: the types below are the
 * adapter, publication, sealing, settlement and results surfaces around them.
 *
 * Naming follows the pack: a *fact slot* is one material fact that can move
 * resolution; a *listing config* is what gets published with a digest before
 * the commit window opens; the *sealed manifest* is what settlement pays
 * against; a *payout* is identified by `(manifest digest, fact slot)`.
 */

import type { EvidenceAssertion, RejectionReason, RubricVersion } from "../evidence-ledger.ts";

/** How the run advances time: the published schedule (logical) or wall clock. */
export type ClockLabel = "logical" | "wall";

/** The three states the listing rules define for a market outcome. */
export type Outcome = "YES" | "NO" | "HOLD";

export type FactSlot = string;

export interface FactSlotSpec {
  slot: FactSlot;
  /** Human-readable meaning of the slot ("combined status of trials A and B"). */
  description: string;
  kind: "string" | "boolean" | "integer";
  values?: readonly string[];
  /** Value that makes the slot pass the listing question. */
  passValue: string | boolean | number;
  /** Value that makes the slot fail the listing question. */
  failValue: string | boolean | number;
  correctable: boolean;
}

/**
 * A public record: one source document at one location, published at one time.
 * `asserts` is what the record says; the adapter's verifier is the only thing
 * that consults it, and the ledger itself never sees it (the ledger's contract
 * is that source classification stays with the operator).
 */
export interface SourceAssertion {
  field: FactSlot;
  value: string | boolean | number;
  excerpt: string;
}

export interface SourceRecordSignature {
  /** Hex ed25519 public key of the signing publisher. */
  signedBy: string;
  /** Hex ed25519 signature over `sha256(canonicalJson(signaturePayload))`. */
  signature: string;
  /** Digest of the exact payload that was signed (checked against the record). */
  payloadDigest: string;
}

export interface SourceRecord {
  publisher: string;
  record: string;
  /** Where the public can read it: devnet log ref, archive URL, or both. */
  location: string;
  /** Publication instant, epoch ms. After the source cutoff it cannot qualify. */
  publishedAt: number;
  official: boolean;
  /** Frozen correction precedence; 0 means "not a correcting source". */
  precedence: number;
  asserts: readonly SourceAssertion[];
  /** A correction must point at the report it replaces. */
  supersedes?: { publisher: string; record: string } | null;
  /** Present for signed corrections; absent for ordinary records. */
  signature?: SourceRecordSignature | null;
}

export interface ListingSchedule {
  /** Listing publication instant; also the ledger's `listedAt`. */
  listedAt: number;
  /** Commit window `[commitOpensAt, commitClosesAt)`. */
  commitOpensAt: number;
  commitClosesAt: number;
  /** Sources published after this instant cannot qualify, even on time. */
  sourceCutoffAt: number;
  /** Reveal window `[revealOpensAt, revealClosesAt)`; also the ledger's cutoff. */
  revealOpensAt: number;
  revealClosesAt: number;
  /** Earliest sealing instant; must be >= revealClosesAt. */
  finalizeAt: number;
}

export interface MarketBinding {
  chain: string;
  programId: string;
  /** pm-AMM market account address (base58). Empty until the market exists. */
  marketAddress: string;
  /** Market creator; also the pm-AMM resolution authority. */
  creator: string;
  /** Reward-custody operator. Must not equal the publisher identity. */
  operator: string;
}

export interface RewardConfig {
  /** Collateral mint (mock USDC on devnet). */
  mint: string;
  decimals: number;
  /** Total pool, base units. */
  budgetBaseUnits: number;
  /** Paid per surviving fact slot, base units. */
  perFactBaseUnits: number;
  /** Account the reward pool is held in — separate from any market balance. */
  reserveAccount: string;
}

export interface PublisherIdentity {
  /** Display identity of the issuing body. */
  identity: string;
  /** Hex ed25519 public key; distinct from the market creator. */
  publicKey: string;
  signatureScheme: "ed25519";
}

export interface ListingConfig {
  schema: "Scoop/listing-config";
  version: 1;
  eventId: string;
  question: string;
  rules: {
    yesWhen: string;
    noWhen: string;
    holdWhen: string;
    /** Announced plainly: the demo scenario is controlled, not spontaneous. */
    scenarioDisclosure: string;
  };
  factSlots: readonly FactSlotSpec[];
  procedure: {
    description: string;
    passCriteria: string;
    recordLocation: string;
    /** Fixed trial ids for a Public Check. */
    trials: readonly string[];
  };
  schedule: ListingSchedule;
  sources: readonly SourceRecord[];
  publisher: PublisherIdentity;
  market: MarketBinding;
  rewards: RewardConfig;
  ordering: {
    rule: string;
    /** Frozen: receipts order by adapter receive time, never operator clicks. */
    source: "adapter-receive-log";
  };
  tieBreak: string;
  correctionPolicy: "official-overrides";
  /** Honest note about what the digest does and does not enforce. */
  digestEnforcement: string;
  clock: ClockLabel;
}

export interface ListingPublication {
  eventId: string;
  configDigest: string;
  publishedAt: number;
  clock: ClockLabel;
  /** Chain anchor for the publication, filled by the runner when available. */
  anchor?: ChainAnchor;
}

/** Adapter-level rejections. Ledger rejections stay as `RejectionReason`. */
export type AdapterRejection =
  | "WRONG_MARKET"
  | "COMMIT_NOT_OPEN"
  | "COMMIT_WINDOW_CLOSED"
  | "REVEAL_BEFORE_COMMIT_CLOSE"
  | "REVEAL_WINDOW_CLOSED"
  | "NO_COMMIT_PAIR"
  | "IDENTITY_MISMATCH"
  | "COMMITMENT_MISMATCH"
  | "SALT_INVALID"
  | "SALT_REUSE"
  | "DUPLICATE"
  | "SOURCE_NOT_IN_CONFIG"
  | "SOURCE_PUBLISHED_AFTER_CUTOFF"
  | "RECORD_DOES_NOT_ASSERT_VALUE"
  | "UNSIGNED_CORRECTION"
  | "CORRECTION_SIGNATURE_INVALID"
  | "CORRECTION_TARGET_UNKNOWN"
  | "QUEUED_OUT_OF_ORDER"
  | "UNCOMMITTED";

export type AnyRejection = RejectionReason | AdapterRejection;

/** What a reveal receipt records: an acceptance marker or a rejection reason. */
export type RevealOutcome = AnyRejection | "ACCEPTED";

export interface CommitRequest {
  eventId: string;
  identity: string;
  assertion: EvidenceAssertion;
  salt: string;
  at: number;
}

export interface RevealRequest {
  eventId: string;
  identity: string;
  /** The commitment id published in the commit receipt. */
  commitment: string;
  assertion: EvidenceAssertion;
  salt: string;
  at: number;
}

/** Receipt for a commit: id, identity, hash, receive time/order, frozen order source. */
export interface CommitReceipt {
  receiptId: string;
  eventId: string;
  identity: string;
  field: FactSlot;
  commitment: string;
  receivedAt: number;
  sequence: number;
  orderingSource: "adapter-receive-log";
  status: "RECEIVED" | "REJECTED";
  reason?: AnyRejection;
  message?: string;
}

export interface RevealReceipt {
  receiptId: string;
  eventId: string;
  identity: string;
  field: FactSlot;
  commitment: string;
  sequence: number;
  revealedAt: number;
  status: "ACCEPTED" | "REJECTED" | "QUEUED";
  reason?: RevealOutcome;
  message?: string;
  versionId?: string;
  supersedes?: string | null;
  /** True when this reveal carries a correction that replaced an accepted fact. */
  isCorrection: boolean;
  /** The source record consulted, for audit. */
  source: { publisher: string; record: string; publishedAt: number };
}

export interface SubmissionOutcome {
  sequence: number;
  identity: string;
  field: FactSlot;
  commitment: string;
  status: "ACCEPTED" | "REJECTED" | "QUEUED";
  reason: RevealOutcome;
  message: string;
  versionId: string | null;
  supersedes: string | null;
  payoutBaseUnits: number;
}

export interface ActiveFactEntry {
  slot: FactSlot;
  value: string | boolean | number;
  versionId: string;
  identity: string;
  source: { publisher: string; record: string; publishedAt: number; location: string };
  excerpt: string;
  /** Supersession history for this slot, oldest first. */
  history: readonly { versionId: string; identity: string; value: string | boolean | number; supersededBy: string | null }[];
}

export interface PayoutLine {
  /** Stable payout id: `sha256(["Scoop/payout", manifestDigest, slot])`. */
  payoutId: string;
  slot: FactSlot;
  recipient: string;
  recipientTokenAccount: string | null;
  mint: string;
  amountBaseUnits: number;
  versionId: string;
  awardId: string;
}

export interface SealedManifest {
  schema: "Scoop/sealed-manifest";
  version: 1;
  eventId: string;
  listing: {
    configDigest: string;
    question: string;
    market: MarketBinding;
    schedule: ListingSchedule;
    publisher: PublisherIdentity;
    clock: ClockLabel;
  };
  code: {
    rubricVersion: RubricVersion;
    ledgerModuleDigest: string;
    integrationVersion: string;
  };
  ledger: {
    templateHash: string;
    ledgerManifestDigest: string;
    replayDigest: string;
    snapshotDigest: string;
  };
  submissions: readonly SubmissionOutcome[];
  activeFacts: readonly ActiveFactEntry[];
  recommendedOutcome: { outcome: Outcome; reason: string };
  comparator: {
    outcome: Outcome;
    reason: string;
    excludedSequences: readonly number[];
    note: string;
  };
  payouts: readonly PayoutLine[];
  totals: {
    budgetBaseUnits: number;
    totalBaseUnits: number;
    undistributedBaseUnits: number;
    slotsPaid: number;
  };
  validation: {
    withinBudget: boolean;
    noDuplicateSlotPayout: boolean;
    replayIdentical: boolean;
    anomalies: readonly string[];
  };
  /**
   * Digest of the manifest body before payout ids are attached. Payout ids are
   * `sha256(["Scoop/payout", settlementRoot, slot])`, which keeps them stable
   * without making the manifest digest depend on itself.
   */
  settlementRoot: string;
  sealedAt: number;
  digest: string;
  signature: {
    signer: string;
    algorithm: "ed25519";
    payloadDigest: string;
    signature: string;
  };
}

/** One chain anchor: a memo transaction recording a step of the run. */
export interface ChainAnchor {
  step: string;
  signature: string;
  slot: number | null;
  cluster: string;
  memoDigest: string;
}

export interface ChainMarketState {
  marketAddress: string;
  resolved: boolean;
  winningSide: number;
  winningSideLabel: "none" | "YES" | "NO";
  endTs: number;
  authority: string;
  readAtSlot: number | null;
}

export interface SettlementTransferRecord {
  payoutId: string;
  slot: FactSlot;
  recipient: string;
  recipientTokenAccount: string;
  amountBaseUnits: number;
  signature: string | null;
  status: "CONFIRMED" | "SENT_UNKNOWN" | "NOT_SENT" | "HALTED";
  note: string;
}

export interface ChainEvidence {
  cluster: { label: "devnet" | "local-fork" | "none"; url: string; genesis: string };
  /** Precisely which steps are local-only, and why — required by the mandate. */
  localOnly: readonly string[];
  anchors: readonly ChainAnchor[];
  market: ChainMarketState | null;
  resolveSignature: string | null;
  transfers: readonly SettlementTransferRecord[];
  rewardReserve: { account: string; beforeBaseUnits: number; afterBaseUnits: number } | null;
}

export interface ResultsView {
  markdown: string;
  html: string;
}
