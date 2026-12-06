/**
 * Scoop — outcome derivation from the sealed facts.
 *
 * The listing question is a conjunction: every fact slot must pass for YES,
 * one failing slot makes it NO, and an incomplete or contradictory source is
 * HOLD. The pack is explicit that pm-AMM has no void/refund path to assume, so
 * HOLD is a *recommendation to withhold*, not a market instruction: the runner
 * refuses to resolve while the recommendation is HOLD.
 */

import type { AcceptedFact } from "../evidence-ledger.ts";
import type { SourceConflict } from "./sources.ts";
import type { FactSlotSpec, ListingConfig, Outcome } from "./types.ts";

export interface OutcomeResult {
  outcome: Outcome;
  reason: string;
}

export function deriveOutcome(
  config: ListingConfig,
  facts: readonly AcceptedFact[],
  conflicts: readonly SourceConflict[] = [],
): OutcomeResult {
  if (conflicts.length > 0) {
    const detail = conflicts
      .map((conflict) => `${conflict.slot} has ${conflict.values.map((value) => String(value)).join(" vs ")} at precedence ${conflict.precedence}`)
      .join("; ");
    return {
      outcome: "HOLD",
      reason: `two records that both look valid disagree (${detail}) — resolution withheld, not assumed void`,
    };
  }

  const missing = config.factSlots.filter((slot) => !facts.some((fact) => fact.field === slot.slot));
  if (missing.length > 0) {
    return {
      outcome: "HOLD",
      reason: `the source is incomplete: no accepted fact for ${missing.map((slot) => slot.slot).join(", ")}`,
    };
  }

  const failing: string[] = [];
  const unexpected: string[] = [];
  for (const slot of config.factSlots) {
    const fact = facts.find((entry) => entry.field === slot.slot);
    if (!fact) continue;
    if (fact.value === slot.passValue) continue;
    if (fact.value === slot.failValue) {
      failing.push(`${slot.slot}=${String(fact.value)}`);
      continue;
    }
    unexpected.push(`${slot.slot}=${String(fact.value)}`);
  }
  if (unexpected.length > 0) {
    return { outcome: "HOLD", reason: `a sealed fact has no defined effect on the question: ${unexpected.join(", ")}` };
  }
  if (failing.length > 0) {
    return { outcome: "NO", reason: `at least one fact fails the listing question: ${failing.join(", ")}` };
  }
  return { outcome: "YES", reason: "every fact slot passes the listing question" };
}

/** True when every configured slot can still be verified from sealed facts. */
export function factsCoverSlots(config: ListingConfig, facts: readonly AcceptedFact[]): boolean {
  return config.factSlots.every((slot: FactSlotSpec) => facts.some((fact) => fact.field === slot.slot));
}
