# Scoop — Operator Runbook

How a market operator runs one Scoop check end to end, as implemented and as
executed in Public Check #1 (4 Dec 2026) and Public Check #2 (5 Dec 2026) on
Solana devnet. Every step below is grounded in the shipped code (`src/scoop/`,
`src/evidence-ledger.ts`) and the two run records (`DEMO-DEVNET.md`,
`PMAMM-PROOF.md`, and the evidence bundle in this repo). Steps that today's
build does **not** support are flagged at the end, not smoothed over.

## Roles

| Role | In the config | What it holds / does |
| --- | --- | --- |
| **Publisher (issuer)** | `publisher.identity`, `publisher.publicKey` (ed25519) | Publishes the source records a check reads; signs corrections. In both public checks this was the check issuer (`scoop-public-check-issuer`). |
| **Market creator** | `market.creator` | Creates the pm-AMM market and deposits its liquidity. |
| **Market authority** | the creator wallet in our runs (`C77cDb93…cbSn` on devnet) | Submits the pm-AMM resolve transaction. This is the only key that can settle the market — see step 9. |
| **Payout operator** | `market.operator` | The identity the settlement engine sends award transfers **from** (the reserve side). Preflight matches it against the sealed manifest before any award moves. |
| **Reporters / sources** | the frozen `sources[]` list | Named publishers whose records the adapter ingests, in receive order. See the flag on self-service reporter commits below. |

## Step 0 — Prerequisites

- A funded devnet wallet for the creator/authority and payout-operator roles
  (one wallet held all three in our runs), plus the market's collateral mint
  (mock USDC `3WQ8hCqT…UMEWZ` on devnet).
- The Scoop module from this repo (`src/scoop/` + `src/evidence-ledger.ts`);
  Node ≥ 22.18 to run the verifier afterwards. No npm dependencies.

## Step 1 — Draft the listing; the config *is* the rubric

Write a `Scoop/listing-config` (the Public Check #2 preimage,
`evidence-bundle/pc2-listing.json`, is a complete worked example). Fields:

- `eventId`, `question` — the exact question the outcome answers.
- `publisher` — identity, ed25519 public key, `signatureScheme: "ed25519"`.
- `market` — `chain`, `creator`, `operator`, `programId` (the pm-AMM program),
  and `marketAddress` (see the flag below: at listing time this can only be a
  placeholder, because the market is created in step 4).
- `factSlots[]` — one entry per material fact: `slot` (name), `kind`,
  `values`, `passValue`, `failValue`, `correctable` (whether a signed
  correction may replace it), `description`.
- `procedure` — what is actually run or observed: `description`, `trials`
  (if any), `passCriteria`, `recordLocation`.
- `sources[]` — the frozen source list: `record`, `publisher`, `location`,
  `official` (bool), `precedence` (higher wins), `publishedAt`, and the
  `asserts[]` each record makes (`field` → `value`, with an `excerpt`).
- `rules` — `yesWhen`, `noWhen`, `holdWhen`, written out in words, plus a
  `scenarioDisclosure` if any part of the run is staged.
- `tieBreak` and `correctionPolicy` — PC2 used
  `correctionPolicy: "official-overrides"` and the tie-break "equal
  precedence with different values holds resolution; a correction needs
  strictly stronger official evidence."
- `rewards` — `budgetBaseUnits` (the hard cap for the whole check),
  `perFactBaseUnits` (the award per fact), `mint`, `decimals`,
  `reserveAccount`. PC2: cap 20 mUSDC, 5 mUSDC per fact.
- `schedule` — `listedAt`, `commitOpensAt`, `sourceCutoffAt`,
  `commitClosesAt`, `revealOpensAt`, `revealClosesAt`, `finalizeAt`.
  PC2 ran on a **logical clock** (`clock: "logical"`): the timestamps order
  the phases; no program enforces them (see "What is manual today").

## Step 2 — Freeze it: anchor the listing digest

Compute the config digest (`digestOf(config)` — canonical JSON, SHA-256) and
publish it in a devnet memo transaction. From this moment the rubric is
frozen: any later config change produces a different digest and is visible to
every reader.

> Enforcement note, from the config itself (`digestEnforcement`): "The
> listing digest binds the published configuration for readers. pm-AMM does
> not read or enforce it; the operator does." The freeze is a public
> commitment the operator is accountable to — not a program constraint.

PC2: listing digest `89303560…`, anchor tx `5dLjoHQB…`, slot 529651129.

## Step 3 — Fund the evidence budget

Deposit at least `rewards.budgetBaseUnits` of the reward mint into the
`reserveAccount`. The cap is enforced at seal time, not by trust: the
settlement engine refuses a sealed manifest whose payouts exceed the budget
(`validation.withinBudget`), double-pay a slot
(`validation.noDuplicateSlotPayout`), or fail to replay identically
(`validation.replayIdentical`) — any of these halts settlement before a
single transfer.

## Step 4 — Create the pm-AMM market (after the anchor, before the outcome)

Create the market on the pm-AMM program and deposit liquidity (PC2: market
`HtNoFR4k…vomf8H`, 100 mUSDC). Put the binding memo in the create
transaction, naming the check, the listing anchor tx, the listing digest,
and the market address:

```
scoop/pmamm-link check=SCOOP-PUBLIC-CHECK-2 listingTx=… listingDigest=… market=…
```

Ordering matters and is part of the claim: listing anchored → market
created → outcome sealed. The market must exist and be open while the
outcome is still undetermined.

## Step 5 — Commit window (commitOpensAt → commitClosesAt)

Evidence enters as records from the publishers named in `sources[]`. Each
record is committed as a sealed hash first, so its content is hidden until
reveal; the adapter logs receipts in receive sequence, and the ledger's
**first-accepted-wins** rule decides between competing facts for the same
slot. Source records must be published by `sourceCutoffAt` to count.

## Step 6 — Reveal window (revealOpensAt → revealClosesAt)

Reveals are scored against the frozen rubric. The verdicts the engine
produces (Public Check #1's six, verbatim): `ACCEPTED`, `DUPLICATE`,
`MIRROR_OR_PARAPHRASE`, `NON_MATERIAL_CORROBORATION`, and acceptance of a
superseding correction. Only the first qualifying record per fact slot
earns that slot's award; mirrors, duplicates, and non-material
corroboration earn zero.

**Corrections.** A slot marked `correctable` can be replaced by a signed
record from the same publisher carrying strictly stronger official evidence
(higher `precedence`, `official: true`, with a signature and a `supersedes`
pointer to the record it replaces). Equal-precedence disagreement between
two plausible records is not decided by the operator — it forces HOLD
(step 8). PC2's decisive correction: record `PC2-I-CORR-2026-12-05`,
precedence 2, superseding the issuer's initial trial-I report.

## Step 7 — Seal the manifest; anchor it

When the reveal window closes, the engine seals the manifest: the accepted
facts (with their full version history, including superseded versions), the
comparator manifest (the same facts with corrections excluded), and the
payout list — one award per accepted fact slot, drawn from the budget.
Anchor the manifest digest in a memo transaction.

PC2: manifest digest `d8c23143…`, anchor tx `2msKogTH…`, slot 529651141.
Reveal reasons: ACCEPTED, NON_MATERIAL_CORROBORATION, ACCEPTED, ACCEPTED —
the fourth being the correction that replaced Trial I's report. Awards:
2 × 5 mUSDC.

## Step 8 — Derive the outcome; anchor it

The outcome rule is a conjunction over the fact slots (`src/scoop/outcome.ts`):

- every slot passes → **YES**
- at least one slot fails → **NO**
- a slot has no accepted fact, or two equal-precedence records conflict →
  **HOLD**

HOLD is a recommendation to withhold, not a market instruction: the runner
refuses to resolve while the outcome is HOLD, because the pack assumes no
void/refund path exists on the market. Anchor the outcome object
(`{outcome, reason}`) digest in a memo transaction.

PC2: outcome **NO** ("at least one fact fails the listing question:
iStatus=FAIL"), digest `c64db3f5…`, anchor tx `33ZsKQgP…`, slot 529651172.
The comparator — the same evidence with the correction excluded — was YES.

## Step 9 — Apply the outcome: the authority resolves the market

The market authority submits the pm-AMM resolve transaction for the sealed
outcome's side, carrying the binding memo:

```
scoop/resolution market=… outcomeTx=… outcomeDigest=… outcome=NO side=no
```

> **Read this before trusting the design:** the authority *applies* the
> off-chain outcome. The signed memo binds the resolution to the Scoop
> outcome record — anyone can check that the side resolved matches the
> anchored outcome digest — but it does not *enforce* it. The pm-AMM
> program does not read or verify Scoop, and nothing on-chain stops an
> authority from resolving against the anchored outcome. The honest claim
> is the one the materials make: **authority settlement linked to a signed
> Scoop outcome.**

PC2: resolve tx `2E3jsQXf…`, slot 529653655; market state read back
`resolved: true`.

## Step 10 — Pay the awards (settlement engine)

Awards are paid by the `SettlementEngine` (`src/scoop/settlement.ts`),
in this order:

1. **Preflight.** The gateway matches market address, mint, authority, and
   reserve balance against the sealed manifest. Any mismatch halts
   everything.
2. **Resolution first.** The creator sends the pm-AMM resolution for the
   sealed outcome, and the final market state is read back **before** any
   reward leaves the reserve.
3. **Journalled transfers.** Each payout has a stable id — (settlement root
   of the sealed manifest, slot) — and its transfer intent is journalled
   (with an intent digest) *before* broadcast. The transfer carries the
   memo `scoop:payout:<payoutId>`, so a landed transfer is searchable.
4. **Timeouts are reconciled, never blindly retried.** An unknown status is
   checked against the chain first; a replacement is allowed once, only if
   the original provably did not land; an ambiguous status halts that
   payout for operator attention. A retry can never pay twice.

Public Check #1's two award transfers (5 mUSDC each) both reached
`CONFIRMED`; signatures are in `DEMO-DEVNET.md`.

## Step 11 — Winners claim from the market

Claiming is the position holders' own action against the pm-AMM program,
not the operator's. PC2's NO holders claimed 20.173901 mUSDC
(tx `4Ut7EXmJ…`) and 9.615646 mUSDC (tx `24Sq5Lux…`) — 29.789547 mUSDC
in total.

## Step 12 — Leave the bundle behind

Publish the three preimages (listing, manifest, outcome) and the verifier,
as in `evidence-bundle/` in this repo. Anyone can then re-derive the
digests and replay the decision from a clean clone — 28 checks, no keys,
no wallet; parts A and B run fully offline, part C reads the public devnet
RPC.

## What is on-chain vs manual today

| On-chain (Solana devnet) | Off-chain / manual today |
| --- | --- |
| Listing, manifest, and outcome digests (memo anchors) | Drafting the config and running the procedure the check observes |
| pm-AMM market creation, liquidity deposit, trades | The adapter's receive log and the reveal scoring (local module, deterministic and replayable via the verifier) |
| The resolve transaction and its binding memo | Outcome derivation (local; the same code the verifier replays) |
| Award transfers from the reserve (SPL, journalled) | The decision to submit the resolve — the authority's discretion; the HOLD refusal is a runner rule, not program-enforced |
| Winner claims against the pm-AMM program | Cutoff discipline: the schedule lives in the config; **no program enforces the timing** (PC2 used a logical clock) |

## Flagged — not supported by today's build

- **Self-service reporter commits.** Filing is permissionless *within the
  frozen `sources[]` list*: the adapter ingests records from the publishers
  the listing names. There is no public submission endpoint and no on-chain
  commit instruction in the shipped build, and the browser demo's commit
  step is a simulation (the hash is computed locally, nothing is
  submitted). Opening a check to arbitrary reporters is product-model
  intent, not a step this runbook can point at in the code.
- **The `marketAddress` inside the frozen config.** In PC2 the listing was
  anchored before the market existed, so the config's `marketAddress`
  field holds a placeholder (`PmammLinkCreatedInSameRun111…`). The real
  binding between listing and market is made by the create-tx and
  resolve-tx memos, not by the digest-covered config. A future config
  version should close this; today it is a known gap, disclosed here.
- **PC2 award transfer signatures.** PC2's sealed manifest records the two
  5 mUSDC awards, but `PMAMM-PROOF.md` does not list their individual
  transfer signatures (PC1's are listed in `DEMO-DEVNET.md`). The manifest
  digest anchoring those payouts is on-chain; the per-transfer receipts
  for PC2 are not in the proof record.
