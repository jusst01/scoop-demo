# Scoop — Public Check #2 evidence bundle

Public Check #2 (5 Dec 2026, Solana **devnet**) ran the full Scoop loop and
settled a real PREDICT pm-AMM market from its outcome: listing anchored →
market created → evidence committed, revealed and sealed → both sides traded
→ outcome anchored → market resolved to the anchored side → winning
positions claimed. This bundle lets anyone re-derive the three digests that
were anchored on-chain and replay the evidence decision that produced the
outcome — no keys, no wallet file, nothing to trust but the code in this
repo and the public devnet RPC.

Full narrative record: [`../PMAMM-PROOF.md`](../PMAMM-PROOF.md).

## Files

| File | Digest-covered value | Anchored digest (SHA-256) |
| --- | --- | --- |
| `pc2-listing.json` | the frozen `ListingConfig` (`digestOf(config)`) | `89303560d12dac3df063bb2aa4e906c941595c8ea71300f1dfc5fe8908d60d3a` |
| `pc2-manifest.json` | the sealed-manifest body (everything except `digest`/`signature`) | `d8c231437912fe23cb36e41205f1f5e063897ac6cc5d1652e8e3ea841b4d6a8c` |
| `pc2-outcome.json` | the outcome object `{outcome, reason}` | `c64db3f5f4ce6118ee8d5809a76626a4304b0b1c04a3344cc89cad5a610dfc31` |

Each file contains **exactly** the canonical preimage bytes: the production
canonical JSON of the value (object keys sorted at every depth, `undefined`
omitted — `src/scoop/canonical.ts`), with **no trailing newline**. Plain
`sha256sum pc2-*.json` therefore reproduces the anchored digests directly.
Do not reformat or pretty-print the files; that changes the bytes.

The digests were anchored in devnet memo transactions:

- listing digest — tx `5dLjoHQB6mPkEaVdA4offJJj6dK1uvANxs6ik7SB5vTLGXT5NXteMpRv8CFbxS6BYgH3x348a2jknJeLQjdTSYxv`, slot 529651129
- manifest digest — tx `2msKogTHsRJBK575unfjVfR3D5JZDYvGMvnoxaFqactgofVanSWx3f9iMCmcAYCJMQo8iUG1yNkapi8YxfpraksB`, slot 529651141
- outcome digest — tx `33ZsKQgPbxHeUpKfW4UsDUid48nkRTcSoxaJCsYu1Bf7vWrhiNB99u68468nvyiYfiodQcFkiW21Q3inTWvHctqd`, slot 529651172

## Run the verifier

This repository is **self-contained**: the verifier, the production module
it imports (`src/scoop/`, plus `src/evidence-ledger.ts`), and the runner
(`scripts/with-node.sh`) all live here. There are **no npm dependencies** —
`package-lock.json` pins an empty dependency tree, so there is nothing to
install.

Requirements: Node.js ≥ 22.18 (`node --version`; a current LTS works), and
— for part C only — network access to `https://api.devnet.solana.com`.
Parts A and B are fully offline (see
[Verify the evidence offline](#verify-the-evidence-offline)).

From the root of a fresh clone:

```bash
bash scripts/with-node.sh --experimental-transform-types evidence-bundle/verify-pc2.ts
```

(Equivalently: `npm run verify`.)

A passing run ends with:

```
28 checks: 28 passed, 0 failed
VERDICT: PASS
```

and exits 0. The verifier exits non-zero on any failure.

It checks:

- **A. Digests (6 checks).** Each file's raw bytes hash to the anchored
  digest, and each file is byte-identical to `canonicalJson` of its parsed
  value.
- **B. Decision replay (11 checks).** Publishing the listing from
  `pc2-listing.json` and replaying the four filings through the production
  `CommitRevealService` reproduces the reveal reasons (`ACCEPTED`,
  `NON_MATERIAL_CORROBORATION`, `ACCEPTED`, `ACCEPTED` — issuer I's signed
  correction supersedes its initial report), outcome **NO**, comparator
  (correction excluded) **YES**, the outcome digest, and the ledger
  digests recorded inside the manifest.
- **C. Chain receipts (11 checks).** All ten transactions of the run
  succeeded (`meta.err == null`) at finalized commitment, and the market
  account `HtNoFR4kgFRKa8PznaLL3bEGQYGg1mn76bGkujvomf8H` is owned by the
  PREDICT pm-AMM program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`.

The ten transactions: listing anchor (above), market create
`582xskyGhCMPoi6DGn3FrUVhLDqk5zPv3hXEhezugsQzNoVkrGPh51pHnf9ddpwa8tvo4szBwtiQt9JY7wT8TwhX`,
manifest anchor (above), YES swap `5hp4iiYHZqpiBiJ6n3CMGfbnx8GKfP92hTozuMXvP9y45ijmSCgCY2Mk5w9J5nEEEbokYW4A3U2FAwwVd6HWrF2R`,
NO swaps `23A4oWeGd3Pu9fhBXV5uMtTAEjgc8c7kFSgdUWwXVa8CvWfXBGaoKGA8AavK3CJPzq9P8GXzWsP4MBkEWBmvqLPP`
and `48dCezDxU52G3PAZVHqdiX5NM79tpRzqQqZWUXgLkuC6WoodJSd6vhUdRW3QGGFmo9nvmQ96zA4wNNg3bgSLt1Bx`,
outcome anchor (above), resolve `2E3jsQXfNVsp94b7NPqdzSjFDiuz3y38KMgERE6hCACLmnjDV6RfRQZK977qpWFP6wqDEsP5aRF9ufwzMfmAAMdR`,
claims `4Ut7EXmJUHJGrZKscPh5P8CqLS43sLzUJTVeaY2fMjnpF4wrmovsW4hKpiJpM7LMoApL4iRQ7LEmUncDSktYs3Dg`
and `24Sq5LuxBgymSYkQyzYnHXyRmmmyMsP8CVkV45izsCYZi4yViLhBbEMpJ6oczD6oYoDtsMAUWsvKrRkzH2FX3TF3`.

## Verify the evidence offline

17 of the 28 checks — all of part A (digests) and part B (decision replay)
— run **entirely offline** against the files in this repo. They are the
checks that prove the published preimages hash to the anchored digests and
that the production code, fed the published listing and filings,
deterministically produces the sealed manifest and the NO outcome. No
network, no RPC, no keys.

Only part C (11 checks) talks to the network: it reads the ten run
transactions and the market account from the public devnet RPC
(`https://api.devnet.solana.com`) at finalized commitment. On a machine
with no network access, expect the 17 A/B checks to pass and the 11 C
checks to fail with connection errors — that split is the expected
signature of an offline run, and the C checks pass as soon as the same
command is re-run with network access.

## Honesty limits — read before citing this bundle

- **Authority settlement.** The pm-AMM market is resolved by its authority
  (the operator key). The resolve transaction carries a signed memo
  binding the market to the Scoop outcome record, but **pm-AMM does not
  read or verify Scoop, its evidence, or its digests** — the listing says
  so itself (`digestEnforcement`). The accurate framing is: *authority
  settlement linked to a signed Scoop outcome.*
- **Scoop is operator-run off-chain code.** This bundle proves the
  published inputs deterministically produce the anchored digests and the
  NO outcome under the production code. It does not prove the operator ran
  that code at the time; it makes any deviation detectable by re-running
  it, which is the point of publishing the preimages.
- **Frozen-config placeholder.** The listing was published before the
  market existed, so `market.marketAddress` inside `pc2-listing.json` is
  the run's placeholder string. The real market (above) was created later
  in the same run and is bound to the listing by the create transaction's
  memo, which names the listing transaction and digest.
- **Controlled scenario.** Public Check #2 is an announced demo: issuer
  I's initial report and its signed correction are part of the scenario
  (the listing's `rules.scenarioDisclosure` says so), not a spontaneous
  external event.
- **Devnet, mock funds, team wallets.** All amounts are mock USDC on
  Solana devnet; both trading wallets are team wallets. Sponsor-program
  execution is real; external-user traction is not claimed.
