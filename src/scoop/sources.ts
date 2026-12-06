/**
 * Scoop — the source registry.
 *
 * The ledger never inspects record contents: source classification stays with
 * the operator (INTEGRATION-PACK.md §"Batas jaminan"). This module is that
 * operator-side check, and it is the only place that knows what a public record
 * says. It enforces three things the ledger's `Listing` cannot express:
 *
 *   1. the record must be in the frozen configuration;
 *   2. it must have been published at or before the source cutoff — a source
 *      published after the cutoff cannot qualify, even when the reveal is
 *      perfectly on time;
 *   3. a correction must be signed by the listing publisher and must name the
 *      report it replaces.
 *
 * It also detects the "two records that both look valid" case the listing rules
 * require us to hold on, rather than silently picking one.
 */

import { digestOf, verifyCanonical } from "./canonical.ts";
import { hexToBytes, sourceRecordPayload } from "./config.ts";
import type { AdapterRejection, FactSlot, ListingConfig, SourceRecord } from "./types.ts";
import type { EvidenceAssertion } from "../evidence-ledger.ts";

export interface SourceCheck {
  ok: boolean;
  record: SourceRecord | null;
  reason: AdapterRejection | null;
  message: string;
}

export interface SourceConflict {
  slot: FactSlot;
  precedence: number;
  values: readonly (string | boolean | number)[];
  records: readonly { publisher: string; record: string; value: string | boolean | number }[];
}

export class SourceRegistry {
  private readonly byKey = new Map<string, SourceRecord>();
  private readonly publisherKey: Uint8Array;

  constructor(private readonly config: ListingConfig) {
    for (const record of config.sources) this.byKey.set(keyOf(record.publisher, record.record), record);
    this.publisherKey = hexToBytes(config.publisher.publicKey);
  }

  get records(): readonly SourceRecord[] {
    return this.config.sources;
  }

  find(publisher: string, record: string): SourceRecord | null {
    return this.byKey.get(keyOf(publisher, record)) ?? null;
  }

  /** Full admissibility check for one assertion, with the reason when it fails. */
  check(assertion: EvidenceAssertion): SourceCheck {
    const record = this.find(assertion.publisher, assertion.record);
    if (!record) {
      return {
        ok: false,
        record: null,
        reason: "SOURCE_NOT_IN_CONFIG",
        message: `${assertion.publisher}/${assertion.record} is not a record in the frozen listing configuration.`,
      };
    }
    if (record.publishedAt > this.config.schedule.sourceCutoffAt) {
      return {
        ok: false,
        record,
        reason: "SOURCE_PUBLISHED_AFTER_CUTOFF",
        message: `${record.publisher}/${record.record} was published at ${record.publishedAt}, after the source cutoff ${this.config.schedule.sourceCutoffAt}.`,
      };
    }
    const asserted = record.asserts.find((entry) => entry.field === assertion.field && entry.value === assertion.value);
    if (!asserted) {
      return {
        ok: false,
        record,
        reason: "RECORD_DOES_NOT_ASSERT_VALUE",
        message: `${record.publisher}/${record.record} does not assert ${assertion.field}=${String(assertion.value)}.`,
      };
    }
    if (record.supersedes) {
      if (!record.signature) {
        return {
          ok: false,
          record,
          reason: "UNSIGNED_CORRECTION",
          message: `correction ${record.publisher}/${record.record} replaces another report but carries no signature.`,
        };
      }
      const payload = sourceRecordPayload(record);
      if (record.signature.payloadDigest !== digestOf(payload)) {
        return {
          ok: false,
          record,
          reason: "CORRECTION_SIGNATURE_INVALID",
          message: `correction ${record.publisher}/${record.record}: the signed payload digest does not match the record.`,
        };
      }
      if (record.signature.signedBy !== this.config.publisher.publicKey) {
        return {
          ok: false,
          record,
          reason: "CORRECTION_SIGNATURE_INVALID",
          message: `correction ${record.publisher}/${record.record} was signed by ${record.signature.signedBy}, not by the listing publisher.`,
        };
      }
      if (!verifyCanonical(payload, record.signature.signature, this.publisherKey)) {
        return {
          ok: false,
          record,
          reason: "CORRECTION_SIGNATURE_INVALID",
          message: `correction ${record.publisher}/${record.record}: the ed25519 signature does not verify.`,
        };
      }
      if (!this.find(record.supersedes.publisher, record.supersedes.record)) {
        return {
          ok: false,
          record,
          reason: "CORRECTION_TARGET_UNKNOWN",
          message: `correction ${record.publisher}/${record.record} names ${record.supersedes.publisher}/${record.supersedes.record}, which is not in the configuration.`,
        };
      }
    }
    return { ok: true, record, reason: null, message: "record admissible" };
  }

  /** The boolean the ledger's verifier hook consumes. */
  verifies(assertion: EvidenceAssertion): boolean {
    return this.check(assertion).ok;
  }

  /**
   * Records that both look valid for the same slot at the same precedence but
   * disagree on the value. The listing rules say: hold resolution and show the
   * reason — never pick one at random.
   */
  conflicts(): SourceConflict[] {
    const cutoff = this.config.schedule.sourceCutoffAt;
    const groups = new Map<string, SourceRecord[]>();
    for (const record of this.config.sources) {
      if (!record.official || record.precedence <= 0) continue;
      if (record.publishedAt > cutoff) continue;
      for (const assertion of record.asserts) {
        const groupKey = `${assertion.field}@${record.precedence}`;
        const bucket = groups.get(groupKey) ?? [];
        bucket.push(record);
        groups.set(groupKey, bucket);
      }
    }
    const conflicts: SourceConflict[] = [];
    for (const [groupKey, records] of groups) {
      const slot = groupKey.slice(0, groupKey.lastIndexOf("@"));
      const precedence = Number(groupKey.slice(groupKey.lastIndexOf("@") + 1));
      const values: Array<string | boolean | number> = [];
      const entries: Array<{ publisher: string; record: string; value: string | boolean | number }> = [];
      for (const record of records) {
        const assertion = record.asserts.find((entry) => entry.field === slot);
        if (!assertion) continue;
        if (!values.includes(assertion.value)) values.push(assertion.value);
        entries.push({ publisher: record.publisher, record: record.record, value: assertion.value });
      }
      if (values.length > 1) conflicts.push({ slot, precedence, values, records: entries });
    }
    return conflicts;
  }
}

function keyOf(publisher: string, record: string): string {
  return `${publisher} ${record}`;
}
