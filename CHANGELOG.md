# Changelog

All notable changes to this project will be documented in this file.

## 1.4.0

- Package-scoped `version_range` (`<tech>@<semver>`, comma-separated, e.g. `pgx@^5.0.0, gorm@^1.25.0`) is now parsed
  per technology in `parseVersionRangeSpec`, `versionRangesIntersect`, `facetsIntersect` and `cardDriftsFor` (used by
  both `search_knowledge` and `upgrade-check`), alongside `*` and bare semver ranges. Legacy unparseable ranges on disk
  still fall back to `*` at read time. `save_learning_draft` now strips outer balanced quotes on `version_range` and
  validates both fields at write time, rejecting `@version` inside `stack` tags (while allowing bare `@scope/pkg` names)
  and empty or non-semver `version_range` values before writing.
- `search_knowledge` returns `hidden_draft_matches` when `include_drafts` is false and verified search finds no direct
  match (`results` empty or `no_direct_match: true`): the count of `draft` cards matching all query terms via FTS5
  (respecting `sensitivity: "normal"` unless `include_restricted: true`), without exposing draft ids, titles or bodies.
  Omitted when the count is 0 or when a verified direct match exists.
- Tool schemas, `WRITE_BACK_REMINDER`, `AGENT_INSTRUCTIONS` (`cardloom-mcp install`) and the README instruction block
  are tightened and synced: `search_knowledge.query` asks for 2–4 technical keywords, identifiers or an exact error
  token (the primary FTS5 tier uses strict `AND` over every word, with English technical terms included in bilingual
  repos); agents are instructed to open a card with `get_card` before relying on it and to call `report_card_usage` only
  on cards actually read and applied (never on unread snippets or unused `match: "related"` leads), to surface
  `hidden_draft_matches` to the user before re-searching with `include_drafts: true`, and to set
  `sensitivity: "restricted"` when naming internal hosts or domains, cluster resources, vendor compliance terms or
  unpatched security gaps.
- `doctor` (`npx cardloom-mcp doctor`, `npm run doctor`) reports a `hygiene` summary (`invalidVersionRanges`,
  `versionInStackTags`, `needsReviewVerified`, `draftOnlyProjects` capped at 10, `benchmarkMissingCards`) and prints a
  `Hygiene:` section whenever any count is non-zero: non-deprecated cards with a non-semver `version_range` or
  `@version` in `stack`, verified cards flagged `needs_review`, projects that have drafts waiting but zero verified
  cards, and card ids referenced in `benchmark/queries.yaml` (`expected`, `forbidden`, `replaced`) missing from the
  store. Still read-only.
- `bin/cardloom-mcp.mjs` checks `Node >= 22` before importing compiled modules or `better-sqlite3`, exiting 1 with a
  clear upgrade message on older Node runtimes instead of a native addon load error. `startServer` attaches shutdown
  hooks on `stdin` (`close`, `end`), `SIGTERM` and `SIGINT` so the MCP server and SQLite connection close cleanly when
  the stdio client exits.

## 1.3.0

The new switches are off by default: nothing is recorded, registered, shortened or run unless you turn it on
(`CARDLOOM_TELEMETRY=local`, `CARDLOOM_TELEMETRY_SAMPLES`, `install --hooks`, `get_card` `compact`, `eval`), and no
existing behaviour changes. `reconfirm` runs only when you call it and, like `verify`, should only be called when a
human says so.

- New maintainer-run agent-level eval harness under `eval/` (owner decision D5; `npm run eval -- [--runs N] [--modes ...]
  [--compact-pair] [--out dir]`, not shipped in the npm package, not run in CI): three modes (`top5`, `search_then_get`,
  `read_all`), rubric scoring, pass rate, mean tokens (from API usage), p95 latency and `wrongOnRelatedOnly`, 8 synthetic
  seed tasks, and a `get_card` full vs `compact` pair. A dry run is the default: it prints tasks x modes x runs and
  exits 0, and nothing is called without `--confirm-spend`, `ANTHROPIC_API_KEY` and `EVAL_MODEL`. No new dependency
  (Messages API through `fetch`); `npm run typecheck:eval` type-checks it.
- `get_card` takes an optional `compact` argument (default false, so nothing changes unless it is asked for):
  `compact: true` returns the first 600 characters of the body followed by `…` and sets `truncated: true`; the cut is on a
  character boundary and never splits a surrogate pair. A body of 600 characters or fewer is returned unchanged with no
  `truncated` key. Labels, flags, `replacement`, `source` and `trust` are the same as in the full render, and the
  `knowledge://card/{id}` Resource stays full. The default is not changed.
- New `context` command (owner decision D4; `npx cardloom-mcp context [--project <key>] [--max-cards 5]
  [--max-estimated-tokens 800]`, also `npm run context`): prints a bounded list of the verified, normal-sensitivity cards
  of the current project, global cards and stack-scoped cards that intersect the stack, for a Claude Code `SessionStart`
  hook. Project, aliases and stack come from `.knowledge-map.yaml` (`project:` or legacy `repo:`, `aliases:`, `stack:`),
  or `--project`. Ranked by trust, then usage, then id; drafts, deprecated, restricted, stale and needs-review cards are
  never printed; each line is `- <title> (<id>): <first sentence, at most 160 characters>`; the output is cut to the card
  limit and then to the estimated-token budget (characters / 4). Read-only: it opens the existing index without writing or
  creating anything (not even `-wal`/`-shm` files) and prints nothing, exit 0, when the index is missing, unreadable or
  old, the store is empty, nothing is eligible, or there is no project.
- `install --hooks` registers that hook in `~/.claude/settings.json` (off unless given; plan without `--yes`, like the rest
  of `install`). Alone it touches nothing but that file; with `--agent` it also runs the setup of those agents. The file is
  parsed strictly (invalid JSON or an unexpected shape is refused, exit 1, nothing changed), the entry is recognised by a
  command containing `cardloom-mcp context`, indentation, line endings, the trailing newline and the file mode are kept,
  a symlinked file stays a symlink, and a second run adds nothing. The entry written carries `"timeout": 15` (seconds). Written through the same temp-file-and-rename helper as the instruction files.
- New opt-in local telemetry and `gaps` command (owner decision D3, AD-3/AD-4 amendment 2026-11-25). With
  `CARDLOOM_TELEMETRY=local`, each `search_knowledge` call appends one line to `telemetry.jsonl` beside the index (or at the absolute `CARDLOOM_TELEMETRY_PATH`; mode 0600):
  time (UTC), result count, outcome (`answered`, `related_only`, `empty`) and latency in ms. Off by default: with the
  variable unset the file is never created. Never recorded: card ids, results, context, repo names. A second opt-in,
  `CARDLOOM_TELEMETRY_SAMPLES=1`, also records the text of unanswered searches (at most 200 characters, left out when
  the secret scan flags it; the scan catches common credential formats only, case-sensitive, and does not remove customer names or internal terms). Lines older than 90 days are
  pruned at most once per UTC day per process, through a temp file and a rename. A write failure never changes the
  response (one `[telemetry]` stderr line per process at most), and `benchmark` never records. The server refuses to write the file inside the knowledge store (symlinks followed; one stderr note per process, nothing created). That is where the default lands when `INDEX_DB_PATH` is unset and the server runs from a clone (`npm run dev`), because the index then defaults to `<store>/.metadata/index.db`; the `npx` launcher and Docker put the index outside the store. Set `INDEX_DB_PATH` or `CARDLOOM_TELEMETRY_PATH` outside the store. `npx cardloom-mcp gaps
  [--json]` (also `npm run gaps`) shows the counts, the first timestamp and, when text is recorded, the questions with no
  direct answer; it needs no index or store, and says so when the path is inside the store.
- `update_card_status` gains `action: "reconfirm"` (AD-9 amendment, owner decision 2026-11-25): on a `verified` card it
  refreshes `last_verified` to now and sets `verification_method` to `reconfirmed:<previous method>` (a single prefix),
  leaving `status`, `verified_by`, the usage counters and the event log alone; commit `knowledge: reconfirm <id> (by <actor>)`, where `<actor>` is `by`, else `REVIEWER_NAME` (default `human-reviewer`), cleaned to one line of at most 80 characters (`unknown` if empty); the card file does not carry it. Any
  other status is `invalid_transition`, and so is a card that needs review (`<id> needs review (N refutations): supersede
  it with a corrected card instead`). An optional `expected_hash` (sha256 of the card file) is checked under the write
  lock; a mismatch is `invalid_transition` (`<id> changed since it was listed; list it again`) and nothing is written.
- New `reconfirm` command (`npx cardloom-mcp reconfirm --stale [--json]`, `reconfirm --confirm <id>@<hash>[,...] [--by name]`;
  also `npm run reconfirm`): lists stale verified cards oldest first with the hash to confirm them with, and re-confirms
  the ones you name. A refused entry does not stop the others; the exit code is 1 if any was refused.

## 1.2.0

- New `report` command (`npx cardloom-mcp report [--days 7] [--json]`, `--days` up to 36500; also `npm run report`): confirmed / refuted / neutral counts in the
  window, the five cards confirmed most, cards newly at `needs_review` (total refutes at the threshold and at least
  one inside the window; deprecated cards and ids with no card are left out), verified cards that go stale within 30 days, and drafts waiting. Read-only. The derived
  index gains a `usage_events` table (one row per usage event, created in place on older indexes), filled by the same
  fold function as `counters`, so a full fold and a live fold give the same rows.
- New `upgrade-check` command (`npx cardloom-mcp upgrade-check --to nextjs@15.0.0`, also `npm run upgrade-check`): reads `.knowledge-map.yaml` in the
  current directory and, for each `--to <tech>@<version>`, lists the verified cards that stop applying, start applying
  or apply at both the mapped version and the target (at most 20 per list, `--json` for scripts). Read-only. The drift
  rule it uses is now the exported `cardDriftsFor` in `search-service`, which search calls too, so the two cannot
  disagree; search behaviour is unchanged.
- `get_card` (and the `knowledge://card/{id}` resource) now returns `source: { repo, commit, approved_at }`: `repo` is
  `source_repo` (else the first `applies_to` entry when it looks like `owner/name`, otherwise `null`), `commit` is the sha in `source_commit` shortened to 7 characters,
  `approved_at` is the date part of `last_verified` (`null` for drafts); each is `null` when unknown. The agent
  instruction block (README and `cardloom-mcp install`) adds one sentence telling the agent to say which project and
  commit a helpful card from another project came from. Search results do not carry `source`: measured with
  `benchmark --compare-limits`, it added about 17% to the estimated response tokens at limit 5 on the reviewed set
  (mean 541 to 635), over the 15% budget. The derived index gains a `source_repo` column (migrated in place; the next
  reconcile re-reads every card to fill it).
- `update_card_status(verify)` now refuses a draft whose `supersedes` target was already replaced by another card
  (`invalid_transition`, `<old-id> is already superseded by <other-id>`); nothing is written and the draft stays a draft.
  A target deprecated for any other reason behaves as before.
- Default search `limit` is now 5 (was 10); pass `limit` for more.
- New `install` command (`npx -y cardloom-mcp install`, then `--yes`): finds the `claude`, `codex` and `gemini` CLIs
  on PATH, registers the server for all projects (`claude mcp add --scope user`, `codex mcp add`,
  `gemini mcp add --scope user`) and writes the README instruction block between `<!-- cardloom:start -->` and
  `<!-- cardloom:end -->` in `~/.claude/CLAUDE.md`, `$CODEX_HOME/AGENTS.md` (default `~/.codex`) and
  `~/.gemini/GEMINI.md`. Without `--yes` it only prints the plan. An existing `cardloom` entry counts only if its
  command runs `cardloom-mcp`; another command is left unchanged and gets no instructions, and `cardloom-dev`
  is never touched. Agents are handled independently, a failure exits 1, and re-running finishes the rest without
  duplicating the block. `--help` / `-h` print the usage and exit 0. Does not create `~/.cardloom`.
  Detection runs from an empty temporary directory (removed afterwards), so for Claude Code only a user-scope
  `cardloom` counts as registered (a local or project-scope one is registered again at user scope, and a second
  run reports it as already registered). An unreadable `gemini mcp list` is never read as "no cardloom entry": the
  agent is left unchanged. Instruction files are written through a temp file and a rename, so a failed write
  cannot truncate them, a symlinked file stays a symlink and the file keeps its permissions.
  The block lives in `src/config/agent-instructions.ts`; a test fails if it differs from the README.
  Run for real against Claude Code 2.1.323, codex-cli 0.169.0 and gemini 0.68.0 in a throwaway home: each stores `npx` with
  `-y cardloom-mcp` intact, and the detection fixtures are now the CLIs' recorded output (including the warning gemini
  prints from an untrusted folder, where `install` checks).
- README: new FAQ "How is cardloom different from other agent memory tools?" and `tests/readme-claims.test.ts`,
  which fails if the README links no `trust-guarantees` test or contains a forbidden claim pattern.
- Tests: `tests/integration/trust-guarantees.test.ts` checks, on the JSON `search_knowledge` and `get_card` return, that
  drafts, deprecated, restricted and superseded cards are not returned by default, that drafts are labelled
  `untrusted`, deprecated cards `deprecated` and restricted cards `restricted` when requested, that an old card is flagged `stale`, and that a superseded card reports its replacement. The README
  has a new "What is tested" section.
- Benchmark: `--compare-limits` runs every query with `limit` 5 and with `limit` 10 (two real runs) for each
  ranking and prints recall@5 and recall@10 per kind plus the estimated response tokens (mean and p95,
  measured on the JSON `search_knowledge` returns, characters / 4). `--limit <n>` runs a single benchmark at
  that limit; recall@10 appears when `n` is 10 or more. A synthetic fixture
  store for trying it is in `tests/fixtures/benchmark-store`.
- Benchmark: four new query kinds, `superseded` (needs `replaced`), `stale`, `drift` (needs `context.versions`)
  and `wrong_scope` (needs `forbidden`), each scored per failure type: `visible` (is the replaced card still
  in the top 5), `retrieved` (is the expected card in the top 5), `flag acc` (is it flagged stale or drift)
  and `wrong@1` (does a forbidden card rank first). See the README "Benchmark" section.
- `get_card` (and the `knowledge://card/{id}` resource) now report a replacement: `replacement.pending` lists
  drafts that propose to replace the card (it is still the current answer), and `replacement.superseded_by`
  names the verified card that replaced it. The field is absent when neither applies.
- Rejecting a draft now has a convention: start the deprecation reason with `rejected:`. The web viewer
  shows a "Reject" button on drafts that does this for you. The `distill_project_knowledge` prompt tells
  the agent not to save a learning a human already rejected.
- `doctor` reports review stats: drafts waiting (and the age of the oldest), cards approved by a human,
  by merge promotion, rejected, and retired before review, plus the human approval rate. Merge promotion means
  the exact `verification_method` `promote-merged` writes in `auto` mode; `merged:...+chat-approval` (a human
  approving a candidate in chat) counts as a human approval.
- New `triage` command (`npx cardloom-mcp triage`, `npm run triage-drafts`): lists each draft with the cards
  worth comparing it with before you decide (similar title, overlapping facets, the card it supersedes,
  whether that card was already replaced or rejected). It reports evidence only, never a verdict, and is
  read-only. `--limit <n>` examines the oldest n drafts; `--json` prints the report as JSON; `--help` / `-h` print
  the usage and exit 0.
- The web viewer now writes `source_repo` when it re-indexes a card, so a card edited there no longer keeps an empty
  `source.repo` in `get_card` until the index is rebuilt.
- `cardloom-mcp doctor --help` (or `-h`) now prints the doctor usage and exits 0 instead of running the check; an unknown
  doctor flag prints the usage to stderr and exits 1.

## 1.1.2

- Listed in the official MCP Registry as `io.github.bangca85/cardloom-mcp`: `mcpName` in `package.json`
  and a `server.json` at the repository root.

## 1.1.1

- Merge promotion: a `source_commit` whose abbreviation is made only of digits (about 4% of 7-character
  abbreviations) is now recognised as a commit instead of being skipped with "no sha". It is used only
  when no token with both a digit and a letter exists, and it still has to resolve to a real commit.

## 1.1.0

- Requires Node 22 or newer (Node 20 reached end of life in April 2026). CI now runs 22 and 24.
- `better-sqlite3` 13: ships its prebuilt binaries inside the package, so installing no longer runs a
  download-or-compile script. This avoids the npm warning about install scripts and the
  "unsupported" deprecation notice for `prebuild-install`.
- README: flow diagram as an image in "How it works" (the text version was cut off on npm).
- SECURITY.md: private reporting link, supported versions and scope.

## 1.0.0

First public release.

- Card-based knowledge store: markdown cards (`decision`, `gotcha`, `pattern`, `playbook`, `snippet`) with a
  `draft → verified → deprecated` lifecycle, kept in git, with a rebuildable SQLite FTS5 index.
- MCP tools `search_knowledge`, `get_card`, `save_learning_draft`, `update_card_status` and
  `report_card_usage`, the resource `knowledge://card/{id}`, and the prompt `distill_project_knowledge`.
- Search: tiered fallback by default (`SEARCH_FALLBACK=tiered`) with a `match` label on every result and
  `no_direct_match` when nothing answers; `SEARCH_FALLBACK=off` for exact-word search only.
- Optional `project` key on cards and in `.knowledge-map.yaml` (`project:`, `aliases:`), with scope labels on
  results. Project-aware orderings (`SEARCH_RANKING=x|y`) are opt-in.
- Merge promotion (`npm run promote-merged`), a local web viewer, and a benchmark CLI with query kinds and a
  ranking matrix.
- `npx cardloom-mcp` launcher and a read-only `cardloom-mcp doctor` command.
