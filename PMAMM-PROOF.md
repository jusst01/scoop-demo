# Scoop × PREDICT pm-AMM — devnet proof (Public Check #2), 5 Dec 2026

Full loop executed on Solana devnet. Ordering per the Qualia linkage pack: the pm-AMM
market was created AFTER the Scoop listing anchor and BEFORE the Scoop outcome was
sealed, so the market was genuinely open while the outcome was undetermined.
Framing (Qualia-approved): authority settlement linked to a signed Scoop outcome —
the pm-AMM program does not read or verify Scoop; the resolve tx carries a signed
memo binding the market to the Scoop outcome record.

## The chain (judge verification order)

1. **Scoop listing anchor** — tx `5dLjoHQB6mPkEaVdA4offJJj6dK1uvANxs6ik7SB5vTLGXT5NXteMpRv8CFbxS6BYgH3x348a2jknJeLQjdTSYxv`, slot 529651129, listing digest `89303560d12dac3df063bb2aa4e906c941595c8ea71300f1dfc5fe8908d60d3a` (frozen rubric, trials G/H/I).
2. **pm-AMM market created** — market `HtNoFR4kgFRKa8PznaLL3bEGQYGg1mn76bGkujvomf8H`, create tx `582xskyGhCMPoi6DGn3FrUVhLDqk5zPv3hXEhezugsQzNoVkrGPh51pHnf9ddpwa8tvo4szBwtiQt9JY7wT8TwhX`, slot 529651134. Program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, collateral mock USDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`, authority `C77cDb93Rr1EgccGkxQpEJXVSXUCrXuMpi4MsVZcbSn`, name "Scoop Check #2: final anchored outcome YES?", liquidity deposit 100 mUSDC. Create-tx memo: `scoop/pmamm-link check=SCOOP-PUBLIC-CHECK-2 listingTx=5dLjoHQB… listingDigest=89303560… market=HtNoFR4k…`.
3. **Scoop manifest sealed** — tx `2msKogTHsRJBK575unfjVfR3D5JZDYvGMvnoxaFqactgofVanSWx3f9iMCmcAYCJMQo8iUG1yNkapi8YxfpraksB`, slot 529651141, manifest digest `d8c231437912fe23cb36e41205f1f5e063897ac6cc5d1652e8e3ea841b4d6a8c`. Reveal reasons: ACCEPTED, NON_MATERIAL_CORROBORATION, ACCEPTED, ACCEPTED (issuer I's signed correction replaced its initial report). Scoop awards: 2 × 5 mUSDC.
4. **Trades (both sides, two wallets)** — YES 10 mUSDC by operator, tx `5hp4iiYHZqpiBiJ6n3CMGfbnx8GKfP92hTozuMXvP9y45ijmSCgCY2Mk5w9J5nEEEbokYW4A3U2FAwwVd6HWrF2R`, slot 529651148; NO 10 mUSDC by trader2 `Eu78qJHobeCkTGtfhr1Fe3ZLa9a7aitLT74qUxV6yFmP`, tx `23A4oWeGd3Pu9fhBXV5uMtTAEjgc8c7kFSgdUWwXVa8CvWfXBGaoKGA8AavK3CJPzq9P8GXzWsP4MBkEWBmvqLPP`, slot 529651156; NO 5 mUSDC by operator, tx `48dCezDxU52G3PAZVHqdiX5NM79tpRzqQqZWUXgLkuC6WoodJSd6vhUdRW3QGGFmo9nvmQ96zA4wNNg3bgSLt1Bx`, slot 529651164. Positions after trades: operator YES 19,022,895 / NO 9,615,646; trader2 NO 20,173,901 (base units).
   Execution prices (YES-equivalent, derived as paid ÷ received): initial price at market creation 0.5000; YES buy (operator, 10 mUSDC) 10 / 19.022895 = 0.5257; NO buy (trader2, 10 mUSDC) 1 − 10 / 20.173901 = 0.5043; NO buy (operator, 5 mUSDC) 1 − 5 / 9.615646 = 0.4800. These are the points plotted in the demo page’s "Recorded PC2 devnet fills" panel.
5. **Scoop outcome anchor** — tx `33ZsKQgPbxHeUpKfW4UsDUid48nkRTcSoxaJCsYu1Bf7vWrhiNB99u68468nvyiYfiodQcFkiW21Q3inTWvHctqd`, slot 529651172, outcome **NO** (comparator without the correction: YES), outcome digest `c64db3f5f4ce6118ee8d5809a76626a4304b0b1c04a3344cc89cad5a610dfc31`.
6. **pm-AMM resolve** — tx `2E3jsQXfNVsp94b7NPqdzSjFDiuz3y38KMgERE6hCACLmnjDV6RfRQZK977qpWFP6wqDEsP5aRF9ufwzMfmAAMdR`, slot 529653655, winning side NO, market state read back `resolved: true`. Resolve-tx memo: `scoop/resolution market=HtNoFR4k… outcomeTx=33ZsKQgP… outcomeDigest=c64db3f5… outcome=NO side=no`.
7. **Claims** — trader2 tx `4Ut7EXmJUHJGrZKscPh5P8CqLS43sLzUJTVeaY2fMjnpF4wrmovsW4hKpiJpM7LMoApL4iRQ7LEmUncDSktYs3Dg`, payout 20.173901 mUSDC; operator tx `24Sq5LuxBgymSYkQyzYnHXyRmmmyMsP8CVkV45izsCYZi4yViLhBbEMpJ6oczD6oYoDtsMAUWsvKrRkzH2FX3TF3`, payout 9.615646 mUSDC. Total paid to NO holders: 29.789547 mUSDC.

## Award settlement — executed 7 Dec 2026

The two 5 mUSDC Scoop awards recorded in the sealed manifest (step 3) were settled on devnet on 7 Dec 2026. Recipients are the deterministic demo wallets derived from the winning reporter identities exactly as the PC2 run derived them (seed = sha256 of `scoop-pc2-recipient/<identity>`); the derived ATAs match the recipient token accounts recorded in the sealed manifest. Each transfer tx carries a memo binding check id + slot + awardId.

- award ghStatus (awardId `7f201ceff66d961d3715455a13d42437814aed9d5e31d045920eefa34338388b`): 5,000,000 base units to demo wallet `4gNtkWVkqBfUu4eKcfC7YBLnPpx8k1Eoqx5xQ44cebFV` (ATA `8mZ8mDQcdmPCpEwGaDHbok142Fusk549JSgUDK49b2Fb`, created in tx `BXN5ckGcPM2o2P2ompsnhQzA3sMZzh8svP65dnssgJTwMet6fEUN4Kys6b1K5N3ajVU6GheCkW6YfEudMP6Fk4H`); transfer tx `2LiShkfpk6w9RYxJiNmoRPjJd6XhrK1TErCGaAUkuX8vn8bE5RekRbX5gZdxA7R1Lx5JGyVYApgvU6mMdbvy7Yxn`, slot 530482200, finalized; ATA balance after settlement: 5000000.
- award iStatus (awardId `21068334cc1df900e8e68a9c7ca0610a11f23431d1c73aa383d9056d5b82ae74`): 5,000,000 base units to demo wallet `CQ5J5fRrNfb8nSva6YyVojSQzyLa5GBeiEiiXuPXoy7E` (ATA `42eb9BHhvdCxYdmpPWtycBqJww6YStv6hAPxZmbwmib1`, created in tx `5qPrQhUuX3pu3t181NKDukC7sVemYmANZ7NjWN9tNKVj7vBeBhxAgZzwUNSjXa7B8pKjyv5B8HGdnyzhuzscnvXP`); transfer tx `vVGkutUzAtB5vnuiBzJyybSNdmwmaQXX1TfLSQ4dQ6A81XSCudSypaPc1kteDWupfUZguxDh1AQdTnTKtsQb8Uo`, slot 530482208, finalized; ATA balance after settlement: 5000000.

Explorer: https://explorer.solana.com/address/HtNoFR4kgFRKa8PznaLL3bEGQYGg1mn76bGkujvomf8H?cluster=devnet (append each signature as /tx/<sig>?cluster=devnet).

## Notes
- A first attempt (script pmamm-proof.ts, market `4yDmivNneMmykDFvvTX12D9SbmmULU1L4Cc6B8aMvGwB`) ran the Scoop check before market creation (retrospective ordering) and was superseded by this run; it is not part of the submission proof.
- The execution process died during the market-expiry wait; resolve + claim were completed by a finisher script (scripts/pmamm-finish.ts) reading the checkpointed state — all signatures above are from the chain, verified via HTTP status polling and market-state read-back.
- Trades are team wallets on devnet with mock funds: sponsor-program execution is real; external-user traction is not claimed.
