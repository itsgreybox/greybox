# Two directions beyond assessment (design notes only, nothing built)

Reason: teams using AI to write code say the bottleneck has moved to review and checking. Sources are vendor and survey figures (GitLab/Harris, Atlassian, DORA): treat them as direction, not proof.

## B. Risk check on every pull request (CI)

What it would do: on each PR, run the scan on the changed files and post a short comment: "this change touches 2 files scored high-risk; 1 has no matching test."

Reuses today: scoring, test-gap finder, `--format json`.
Missing: a way to scan only changed files, a comment-posting step (GitHub Action / GitLab job), a rule for "block vs warn", a stable ID per module so results compare over time.
Effort guess: about 2 weeks for a GitHub Action that warns only.
Risks: noisy comments get ignored; the score is a heuristic, so do not block merges on it at first; the test check is name-based.
Question to settle with a design partner: do they want warnings, or hard gates?

## C. Risk map for AI coding agents

What it would do: give an agent (Claude Code, Copilot, Cursor) a file saying "these modules are risky, these constants are undocumented, these have no tests, be careful here", so it asks or adds tests before changing them.

Reuses today: JSON output (`risky_and_untested`, per-module facts).
Missing: an agreed output format (a markdown file the agent reads, or an MCP server), keeping it fresh, and a way to check the agent actually behaved better.
Effort guess: a markdown export is a few days; an MCP server about 2 weeks.
Risks: no proof yet that this changes agent results; build a small experiment first (same task, with and without the map, count regressions).
