/**
 * Scoop integration — public entry point.
 *
 * The adopted evidence ledger stays at `src/evidence-ledger.ts` and is not
 * modified; this folder is the adapter, publication, sealing, settlement and
 * results layer around it (INTEGRATION-PACK.md, MANDATE5).
 */

export * from "./canonical.ts";
export * from "./config.ts";
export * from "./sources.ts";
export * from "./outcome.ts";
export * from "./adapter.ts";
export * from "./public-check.ts";
export * from "./manifest.ts";
export * from "./settlement.ts";
export * from "./results.ts";
export type * from "./types.ts";
