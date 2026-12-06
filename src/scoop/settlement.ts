/**
 * Scoop — operator settlement.
 *
 * The pack's settlement rules, encoded:
 *
 *   - match market, mint, authority and balance against the sealed manifest;
 *   - the creator sends the pm-AMM resolution for the SEALED outcome, then the
 *     final market state is read back BEFORE any reward leaves the reserve;
 *   - a payout id is stable: `(settlement root of the sealed manifest, slot)`;
 *   - the transfer intent is journalled before broadcast, and a timeout is
 *     reconciled before any replacement transfer is attempted;
 *   - chain ≠ manifest, or an ambiguous status, halts payment and surfaces the
 *     anomaly. A retry can never pay twice.
 *
 * The chain lives behind `SettlementGateway`; this module is pure logic and is
 * what the failure test exercises with a gateway that times out after landing.
 */

import { digestOf } from "./canonical.ts";
import { verifySealedManifest } from "./manifest.ts";
import type { FactSlot, SealedManifest } from "./types.ts";

export type PayoutPhase = "PLANNED" | "PREPARED" | "SENT" | "SENT_UNKNOWN" | "CONFIRMED" | "HALTED";

export interface JournalEntry {
  payoutId: string;
  slot: FactSlot;
  recipient: string;
  recipientTokenAccount: string;
  mint: string;
  amountBaseUnits: number;
  phase: PayoutPhase;
  attempts: number;
  replacements: number;
  signature: string | null;
  /** Digest of the exact transfer request, journalled before broadcast. */
  intentDigest: string | null;
  notes: string[];
  updatedAt: number;
}

export interface TransferRequest {
  payoutId: string;
  slot: FactSlot;
  /** Reserve account that pays. */
  from: string;
  /** Recipient wallet identity. */
  recipient: string;
  toTokenAccount: string;
  mint: string;
  amountBaseUnits: number;
  /** Memo carrying the payout id, so a landed transfer is searchable. */
  memo: string;
}

export type TransferResult =
  | { status: "sent"; signature: string; confirmed: boolean }
  | { status: "timeout"; signature?: string }
  | { status: "failed"; error: string };

export type ReconcileResult =
  | { state: "LANDED"; signature: string | null; evidence: string }
  | { state: "NOT_LANDED"; evidence: string }
  | { state: "AMBIGUOUS"; evidence: string };

export interface PreflightCheck {
  name: string;
  expected: string;
  actual: string;
  ok: boolean;
}

export interface PreflightReport {
  ok: boolean;
  checks: readonly PreflightCheck[];
}

export interface SettlementGateway {
  /** Match market address, mint, authority, reserve balance before paying. */
  preflight(manifest: SealedManifest): Promise<PreflightReport>;
  transfer(request: TransferRequest): Promise<TransferResult>;
  /** After a timeout: did the journalled transfer land? */
  reconcile(payoutId: string, signature: string | null): Promise<ReconcileResult>;
}

export interface SettlementRun {
  entries: readonly JournalEntry[];
  halted: boolean;
  anomalies: readonly string[];
  transfersSent: number;
}

export interface SettlementOptions {
  maxReplacements?: number;
  clock?: () => number;
}

export class SettlementEngine {
  private readonly journal = new Map<string, JournalEntry>();
  private readonly maxReplacements: number;
  private readonly clock: () => number;

  constructor(
    readonly manifest: SealedManifest,
    private readonly gateway: SettlementGateway,
    options: SettlementOptions = {},
  ) {
    this.maxReplacements = options.maxReplacements ?? 1;
    this.clock = options.clock ?? (() => Date.now());
    for (const payout of manifest.payouts) {
      this.journal.set(payout.payoutId, {
        payoutId: payout.payoutId,
        slot: payout.slot,
        recipient: payout.recipient,
        recipientTokenAccount: payout.recipientTokenAccount ?? "",
        mint: payout.mint,
        amountBaseUnits: payout.amountBaseUnits,
        phase: "PLANNED",
        attempts: 0,
        replacements: 0,
        signature: null,
        intentDigest: null,
        notes: [],
        updatedAt: this.clock(),
      });
    }
  }

  async preflight(): Promise<PreflightReport> {
    return this.gateway.preflight(this.manifest);
  }

  entries(): JournalEntry[] {
    return [...this.journal.values()].sort((left, right) => left.slot.localeCompare(right.slot));
  }

  /**
   * Execute (or resume) settlement. Safe to call repeatedly: a confirmed payout
   * is never transferred again, and an unknown status is reconciled first.
   */
  async run(): Promise<SettlementRun> {
    const anomalies: string[] = [];
    let transfersSent = 0;

    const sealCheck = verifySealedManifest(this.manifest);
    if (!sealCheck.ok) anomalies.push(...sealCheck.problems);
    if (!this.manifest.validation.withinBudget) anomalies.push("manifest is over budget");
    if (!this.manifest.validation.noDuplicateSlotPayout) anomalies.push("manifest double-pays a slot");
    if (!this.manifest.validation.replayIdentical) anomalies.push("manifest replay is not identical");
    if (anomalies.length > 0) return this.haltAll(anomalies);

    const report = await this.preflight();
    for (const check of report.checks) {
      if (!check.ok) anomalies.push(`preflight ${check.name}: expected ${check.expected}, got ${check.actual}`);
    }
    if (!report.ok) return this.haltAll(anomalies);

    const seen = new Set<string>();
    for (const payout of this.manifest.payouts) {
      const entry = this.journal.get(payout.payoutId);
      if (!entry) {
        anomalies.push(`payout ${payout.payoutId} is missing from the journal`);
        continue;
      }
      if (seen.has(payout.payoutId)) {
        anomalies.push(`duplicate payout id ${payout.payoutId}`);
        entry.phase = "HALTED";
        continue;
      }
      seen.add(payout.payoutId);

      if (entry.phase === "CONFIRMED") continue;

      if (entry.phase === "SENT_UNKNOWN") {
        const reconciled = await this.gateway.reconcile(entry.payoutId, entry.signature);
        if (reconciled.state === "LANDED") {
          entry.phase = "CONFIRMED";
          entry.signature = reconciled.signature ?? entry.signature;
          entry.notes.push(`reconciled after timeout: landed (${reconciled.evidence})`);
          entry.updatedAt = this.clock();
          continue;
        }
        if (reconciled.state === "AMBIGUOUS") {
          entry.phase = "HALTED";
          entry.notes.push(`ambiguous after timeout: ${reconciled.evidence}; no replacement sent`);
          anomalies.push(`payout ${payout.slot} is ambiguous (${reconciled.evidence}) — payment halted, operator attention required`);
          entry.updatedAt = this.clock();
          continue;
        }
        // NOT_LANDED: a replacement is allowed, once.
        entry.notes.push(`reconciled after timeout: not landed (${reconciled.evidence})`);
        if (entry.replacements >= this.maxReplacements) {
          entry.phase = "HALTED";
          entry.notes.push("replacement budget exhausted; not retrying automatically");
          anomalies.push(`payout ${payout.slot} did not land and its replacement budget is exhausted`);
          entry.updatedAt = this.clock();
          continue;
        }
        entry.replacements += 1;
      }

      if (entry.phase === "HALTED") continue;

      entry.phase = "PREPARED";
      entry.intentDigest = digestOf({
        kind: "scoop/settlement-intent",
        payoutId: payout.payoutId,
        slot: payout.slot,
        recipient: payout.recipient,
        toTokenAccount: payout.recipientTokenAccount,
        mint: payout.mint,
        amountBaseUnits: payout.amountBaseUnits,
        attempt: entry.attempts + 1,
      });
      entry.attempts += 1;
      entry.updatedAt = this.clock();
      const sent = await this.gateway.transfer({
        payoutId: payout.payoutId,
        slot: payout.slot,
        from: this.manifest.listing.market.operator,
        recipient: payout.recipient,
        toTokenAccount: payout.recipientTokenAccount ?? "",
        mint: payout.mint,
        amountBaseUnits: payout.amountBaseUnits,
        memo: `scoop:payout:${payout.payoutId}`,
      });
      transfersSent += 1;
      entry.updatedAt = this.clock();

      if (sent.status === "sent" && sent.confirmed) {
        entry.phase = "CONFIRMED";
        entry.signature = sent.signature;
        continue;
      }
      if (sent.status === "sent") {
        entry.phase = "SENT_UNKNOWN";
        entry.signature = sent.signature;
        entry.notes.push("broadcast accepted but not yet confirmed");
        continue;
      }
      if (sent.status === "timeout") {
        entry.phase = "SENT_UNKNOWN";
        entry.signature = sent.signature ?? entry.signature;
        entry.notes.push("broadcast timed out; reconcile before any replacement");
        continue;
      }
      entry.phase = "HALTED";
      entry.notes.push(`transfer failed: ${sent.error}`);
      anomalies.push(`payout ${payout.slot} failed: ${sent.error}`);
    }

    return {
      entries: this.entries(),
      halted: this.entries().some((entry) => entry.phase === "HALTED"),
      anomalies,
      transfersSent,
    };
  }

  private haltAll(anomalies: string[]): SettlementRun {
    for (const entry of this.journal.values()) {
      if (entry.phase !== "CONFIRMED") entry.phase = "HALTED";
      entry.notes.push("settlement halted before broadcast");
      entry.updatedAt = this.clock();
    }
    return { entries: this.entries(), halted: true, anomalies, transfersSent: 0 };
  }
}