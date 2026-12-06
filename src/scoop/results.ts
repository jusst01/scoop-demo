/**
 * Scoop — the results view.
 *
 * A static report (Markdown + a self-contained HTML file) built from the sealed
 * manifest and the chain evidence. It shows, separately and never conflated:
 *
 *   - the listing rules and deadlines that were frozen;
 *   - the commit/reveal log with every reason;
 *   - the recommended outcome from the sealed log;
 *   - the final on-chain pm-AMM state;
 *   - the comparator replay (no correction → YES) next to the full log (→ NO);
 *   - the payout table with the transfer that settled each award.
 *
 * Nothing here computes eligibility: it renders what the ledger and the chain
 * already decided.
 */

import type {
  ActiveFactEntry,
  ChainEvidence,
  CommitReceipt,
  ListingConfig,
  RevealReceipt,
  ResultsView,
  SealedManifest,
} from "./types.ts";
import type { JournalEntry } from "./settlement.ts";

export interface ResultsInput {
  manifest: SealedManifest;
  config: ListingConfig;
  commits: readonly CommitReceipt[];
  reveals: readonly RevealReceipt[];
  chain: ChainEvidence;
  settlement: readonly JournalEntry[];
  generatedAt: number;
  extraSections?: readonly { title: string; lines: readonly string[] }[];
}

type Block =
  | { kind: "h1"; text: string }
  | { kind: "h2"; text: string }
  | { kind: "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "table"; head: readonly string[]; rows: readonly (readonly string[])[] }
  | { kind: "list"; items: readonly string[] }
  | { kind: "code"; text: string };

export function buildResultsView(input: ResultsInput): ResultsView {
  const blocks = buildBlocks(input);
  return { markdown: renderMarkdown(blocks), html: renderHtml(blocks, input.manifest) };
}

// --------------------------------------------------------------------- blocks

function buildBlocks(input: ResultsInput): Block[] {
  const { manifest, config, chain, settlement } = input;
  const s = config.schedule;
  const blocks: Block[] = [];

  blocks.push({ kind: "h1", text: `Scoop — ${config.eventId}` });
  blocks.push({ kind: "p", text: config.question });
  blocks.push({ kind: "p", text: config.rules.scenarioDisclosure });

  // 1. Listing rules and deadlines.
  blocks.push({ kind: "h2", text: "1. Listing rules and deadlines (frozen)" });
  blocks.push({
    kind: "table",
    head: ["item", "value"],
    rows: [
      ["YES when", config.rules.yesWhen],
      ["NO when", config.rules.noWhen],
      ["HOLD when", config.rules.holdWhen],
      ["ordering rule", config.ordering.rule],
      ["tie-break", config.tieBreak],
      ["correction policy", config.correctionPolicy],
      ["rubric", manifest.code.rubricVersion],
      ["listing digest", manifest.listing.configDigest],
      ["digest enforcement", config.digestEnforcement],
    ],
  });
  blocks.push({
    kind: "table",
    head: ["deadline", "WIB (UTC+7)", "UTC"],
    rows: [
      ["listing published", wib(s.listedAt), utc(s.listedAt)],
      ["commit opens", wib(s.commitOpensAt), utc(s.commitOpensAt)],
      ["source cutoff", wib(s.sourceCutoffAt), utc(s.sourceCutoffAt)],
      ["commit closes / reveal opens", wib(s.commitClosesAt), utc(s.commitClosesAt)],
      ["reveal closes", wib(s.revealClosesAt), utc(s.revealClosesAt)],
      ["finalize", wib(s.finalizeAt), utc(s.finalizeAt)],
    ],
  });

  // 2. Sources.
  blocks.push({ kind: "h2", text: "2. Sources in the frozen configuration" });
  blocks.push({
    kind: "table",
    head: ["publisher / record", "published (WIB)", "official", "precedence", "asserts", "location"],
    rows: config.sources.map((record) => [
      `${record.publisher}/${record.record}`,
      wib(record.publishedAt),
      record.official ? "yes" : "no",
      String(record.precedence),
      record.asserts.map((assertion) => `${assertion.field}=${String(assertion.value)}`).join("; "),
      record.location,
    ]),
  });

  // 3. Commit/reveal log.
  blocks.push({ kind: "h2", text: "3. Commit / reveal log" });
  blocks.push({
    kind: "table",
    head: ["seq", "identity", "slot", "commit receipt", "commitment", "reveal status", "reason", "version", "supersedes"],
    rows: input.reveals.map((reveal) => [
      String(reveal.sequence),
      short(reveal.identity),
      reveal.field,
      receiptFor(input.commits, reveal.sequence),
      short(reveal.commitment),
      reveal.status,
      String(reveal.reason),
      reveal.versionId ?? "—",
      reveal.supersedes ?? "—",
    ]),
  });
  const committed = input.commits.filter((receipt) => receipt.status === "RECEIVED").length;
  blocks.push({
    kind: "p",
    text: `Commits received: ${committed}. Reveals received: ${input.reveals.length}. Ordering source: ${config.ordering.source} (never operator click order).`,
  });

  // 4. Evidence table.
  blocks.push({ kind: "h2", text: "4. Evidence and payout status" });
  blocks.push({
    kind: "table",
    head: ["slot", "active value", "version", "identity", "source", "payout", "transfer"],
    rows: manifest.activeFacts.map((fact) => [
      fact.slot,
      String(fact.value),
      fact.versionId || "—",
      short(fact.identity),
      `${fact.source.publisher}/${fact.source.record}`,
      payoutCell(manifest, fact),
      transferCell(settlement, fact),
    ]),
  });
  const zeroRows = input.reveals
    .filter((reveal) => reveal.status === "REJECTED")
    .map((reveal) => [
      short(reveal.identity),
      reveal.field,
      String(reveal.reason),
      reveal.message ?? "",
      "0",
    ]);
  if (zeroRows.length > 0) {
    blocks.push({ kind: "h3", text: "Zero-reward submissions (literal copy, paraphrase, and the rest)" });
    blocks.push({ kind: "table", head: ["identity", "slot", "reason", "detail", "reward"], rows: zeroRows });
  }
  const history = manifest.activeFacts.flatMap((fact) => fact.history.filter((entry) => entry.supersededBy));
  if (history.length > 0) {
    blocks.push({ kind: "h3", text: "Supersession history" });
    blocks.push({
      kind: "table",
      head: ["version", "identity", "value", "superseded by"],
      rows: history.map((entry) => [entry.versionId, short(entry.identity), String(entry.value), entry.supersededBy ?? "—"]),
    });
  }

  // 5. Outcomes, kept apart.
  blocks.push({ kind: "h2", text: "5. Outcome: recommendation, comparator, and chain" });
  blocks.push({
    kind: "table",
    head: ["view", "outcome", "basis"],
    rows: [
      ["recommended (sealed log)", manifest.recommendedOutcome.outcome, manifest.recommendedOutcome.reason],
      [
        "comparator replay (correction excluded)",
        manifest.comparator.outcome,
        `${manifest.comparator.reason} — excluded sequences ${manifest.comparator.excludedSequences.join(", ") || "none"}`,
      ],
      [
        "final on-chain pm-AMM state",
        chain.market ? chain.market.winningSideLabel.toUpperCase() : "unavailable",
        chain.market
          ? `market ${chain.market.marketAddress}, resolved=${String(chain.market.resolved)}, read at slot ${chain.market.readAtSlot ?? "n/a"}`
          : "no market was read back in this run",
      ],
    ],
  });

  // 6. Sealed manifest.
  blocks.push({ kind: "h2", text: "6. Sealed manifest" });
  blocks.push({
    kind: "table",
    head: ["field", "value"],
    rows: [
      ["manifest digest", manifest.digest],
      ["settlement root", manifest.settlementRoot],
      ["ledger manifest digest", manifest.ledger.ledgerManifestDigest],
      ["replay digest", manifest.ledger.replayDigest],
      ["snapshot digest", manifest.ledger.snapshotDigest],
      ["ledger module digest", manifest.code.ledgerModuleDigest],
      ["operator signature", `${manifest.signature.signer} / ${short(manifest.signature.signature)}`],
      ["validation", manifest.validation.anomalies.length === 0 ? "clean" : manifest.validation.anomalies.join("; ")],
      [
        "totals",
        `paid ${formatUnits(manifest.totals.totalBaseUnits, config.rewards.decimals)} of ${formatUnits(manifest.totals.budgetBaseUnits, config.rewards.decimals)} · undistributed ${formatUnits(manifest.totals.undistributedBaseUnits, config.rewards.decimals)} · slots paid ${manifest.totals.slotsPaid}`,
      ],
    ],
  });

  // 7. Payouts.
  blocks.push({ kind: "h2", text: "7. Payouts" });
  blocks.push({
    kind: "table",
    head: ["slot", "recipient", "amount (base units)", "payout id", "phase", "signature"],
    rows: manifest.payouts.map((payout) => {
      const entry = settlement.find((row) => row.payoutId === payout.payoutId);
      return [
        payout.slot,
        short(payout.recipient),
        String(payout.amountBaseUnits),
        short(payout.payoutId),
        entry?.phase ?? "NOT RUN",
        entry?.signature ?? "—",
      ];
    }),
  });

  // 8. Chain evidence.
  blocks.push({ kind: "h2", text: "8. Chain evidence" });
  blocks.push({
    kind: "table",
    head: ["field", "value"],
    rows: [
      ["cluster", `${chain.cluster.label} · ${chain.cluster.url}`],
      ["genesis", chain.cluster.genesis || "unavailable"],
      ["anchors", `${chain.anchors.length} memo transactions`],
      ["pm-AMM resolution tx", chain.resolveSignature ?? "not sent"],
      ["reward reserve", chain.rewardReserve ? `${short(chain.rewardReserve.account)} ${formatUnits(chain.rewardReserve.beforeBaseUnits, config.rewards.decimals)} → ${formatUnits(chain.rewardReserve.afterBaseUnits, config.rewards.decimals)}` : "not read"],
    ],
  });
  if (chain.anchors.length > 0) {
    blocks.push({
      kind: "table",
      head: ["step", "signature", "slot"],
      rows: chain.anchors.map((anchor) => [anchor.step, anchor.signature, anchor.slot === null ? "—" : String(anchor.slot)]),
    });
  }
  if (chain.localOnly.length > 0) {
    blocks.push({ kind: "h3", text: "Steps that are local-only in this run" });
    blocks.push({ kind: "list", items: chain.localOnly });
  }

  // 9. Trust boundary.
  blocks.push({ kind: "h2", text: "9. What is enforced and what is still trusted" });
  blocks.push({
    kind: "table",
    head: ["part", "enforced here", "still trusted"],
    rows: [
      ["ledger", "priority, duplication, replacement, final allocation for fixed input + rubric", "input completeness, the order it was given, source classification from outside"],
      ["adapter + commit/reveal", "binding guards, deadlines, snapshot, manifest reproduction", "the operator can withhold input or mis-record order when the log is not a consensus log; receipts audit, they do not prevent censorship"],
      ["pm-AMM + reward", "authority/outcome/transfer read back", "the creator holds resolution authority; the operator holds the reward funds and runs the manifest"],
    ],
  });

  for (const section of input.extraSections ?? []) {
    blocks.push({ kind: "h2", text: section.title });
    blocks.push({ kind: "list", items: section.lines });
  }

  blocks.push({
    kind: "p",
    text: `Generated ${wib(input.generatedAt)} by ${manifest.code.integrationVersion}. Clock: ${config.clock}. Nothing in this report was paid before the manifest was sealed.`,
  });
  return blocks;
}

// -------------------------------------------------------------------- helpers

function payoutCell(manifest: SealedManifest, fact: ActiveFactEntry): string {
  const payout = manifest.payouts.find((line) => line.slot === fact.slot);
  if (!payout) return "zero — not a surviving fact";
  return `${payout.amountBaseUnits} base units`;
}

function transferCell(settlement: readonly JournalEntry[], fact: ActiveFactEntry): string {
  const payout = settlement.find((entry) => entry.slot === fact.slot);
  if (!payout) return "no settlement run";
  return `${payout.phase}${payout.signature ? ` · ${short(payout.signature)}` : ""}`;
}

function receiptFor(commits: readonly CommitReceipt[], sequence: number): string {
  const receipt = commits.find((entry) => entry.sequence === sequence);
  return receipt ? short(receipt.receiptId) : "—";
}

export function short(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
}

export function formatUnits(baseUnits: number, decimals: number): string {
  const sign = baseUnits < 0 ? "-" : "";
  const absolute = Math.abs(baseUnits);
  if (decimals === 0) return `${sign}${absolute}`;
  const unit = 10 ** decimals;
  const whole = Math.floor(absolute / unit);
  const fraction = String(absolute % unit).padStart(decimals, "0").replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function wib(ms: number): string {
  const shifted = new Date(ms + 7 * 3_600_000);
  return `${shifted.toISOString().slice(0, 16).replace("T", " ")} WIB`;
}

export function utc(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")}Z`;
}

// -------------------------------------------------------------------- render

function renderMarkdown(blocks: readonly Block[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    if (block.kind === "h1") out.push(`# ${block.text}`, "");
    else if (block.kind === "h2") out.push(`## ${block.text}`, "");
    else if (block.kind === "h3") out.push(`### ${block.text}`, "");
    else if (block.kind === "p") out.push(block.text, "");
    else if (block.kind === "code") out.push("```", block.text, "```", "");
    else if (block.kind === "list") {
      for (const item of block.items) out.push(`- ${item}`);
      out.push("");
    } else {
      out.push(`| ${block.head.join(" | ")} |`);
      out.push(`|${block.head.map(() => " --- ").join("|")}|`);
      for (const row of block.rows) out.push(`| ${row.map(escapePipes).join(" | ")} |`);
      out.push("");
    }
  }
  return out.join("\n");
}

function escapePipes(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function renderHtml(blocks: readonly Block[], manifest: SealedManifest): string {
  const body: string[] = [];
  for (const block of blocks) {
    if (block.kind === "h1") body.push(`<h1>${esc(block.text)}</h1>`);
    else if (block.kind === "h2") body.push(`<h2>${esc(block.text)}</h2>`);
    else if (block.kind === "h3") body.push(`<h3>${esc(block.text)}</h3>`);
    else if (block.kind === "p") body.push(`<p>${esc(block.text)}</p>`);
    else if (block.kind === "code") body.push(`<pre>${esc(block.text)}</pre>`);
    else if (block.kind === "list") body.push(`<ul>${block.items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`);
    else {
      const head = block.head.map((cell) => `<th>${esc(cell)}</th>`).join("");
      const rows = block.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${mono(cell)}</td>`).join("")}</tr>`)
        .join("");
      body.push(`<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`);
    }
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scoop — ${esc(manifest.eventId)} results</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0 auto; max-width: 1100px; padding: 2.5rem 1.5rem 5rem; background: #0b0d10; color: #d7dde3;
         font: 15px/1.55 ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif; }
  h1 { font-size: 1.7rem; letter-spacing: -0.01em; margin: 0 0 .4rem; color: #fff; }
  h2 { font-size: 1.1rem; margin: 2.4rem 0 .7rem; color: #fff; border-bottom: 1px solid #23272e; padding-bottom: .35rem; }
  h3 { font-size: .95rem; margin: 1.6rem 0 .5rem; color: #c8d1da; }
  p { margin: .5rem 0; color: #aeb8c2; }
  table { width: 100%; border-collapse: collapse; margin: .6rem 0 1rem; font-size: 12.5px; }
  th { text-align: left; font-weight: 600; color: #8fa1b3; border-bottom: 1px solid #2a3038; padding: .45rem .5rem; vertical-align: top; }
  td { border-bottom: 1px solid #1a1f25; padding: .45rem .5rem; vertical-align: top; overflow-wrap: anywhere; }
  tr:hover td { background: #11151a; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #9ecbff; }
  ul { color: #aeb8c2; }
  pre { background: #11151a; padding: 1rem; overflow: auto; border-radius: 6px; }
</style>
</head>
<body>
${body.join("\n")}
</body>
</html>
`;
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function mono(value: string): string {
  const escaped = esc(value);
  if (/^[0-9a-f]{16,}$/i.test(value) || /^[0-9a-f]{8}…/.test(value)) return `<code>${escaped}</code>`;
  return escaped;
}
