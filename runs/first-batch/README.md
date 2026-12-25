# The first Codex batch

Three runs of Codex CLI 0.160.1 on 25 December 2026, all 35 of 35 on the first try. They are kept apart from the
comparison because the machine's own `~/.codex/config.toml` reached them: it set the reasoning effort to `low` and
loaded an MCP server. They also ran on Node 26, where the spec says 24. The runner now ignores the user's config,
sets the effort itself and checks the Node version. The local username in the logs is replaced with `user`.

The full spec spells out every edge case the suite checks, and Codex got all of them three times, so
[spec/BRIEF.md](../../spec/BRIEF.md) was added after this batch: the same API without the sentences that warn about
an edge case.
