# codex-vs-claude-code

[![ci](https://github.com/fullstack-school/codex-vs-claude-code/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/codex-vs-claude-code/actions/workflows/ci.yml) [![Node 24.7+](https://img.shields.io/badge/node-24.7%2B-2f6f4f)](https://nodejs.org) [![Article](https://img.shields.io/badge/article-fullstack.school-2f6f4f)](https://fullstack.school/codex-vs-claude-code/) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/codex-vs-claude-code)

One app spec, built headless by Codex CLI and by Claude Code in empty folders, and scored by 35 hidden tests neither agent saw.

<!-- run -->
```console
$ npm run prove --silent
accounts.test.ts     11 of 11
projects.test.ts     7 of 7
robustness.test.ts   5 of 5
tasks.test.ts        12 of 12
reference: 35 of 35 hidden tests pass
```

## What it shows

The recorded runs and what they found are in the article, [Codex vs Claude Code on one app spec and a hidden test suite](https://fullstack.school/codex-vs-claude-code/). Each run in [runs/](runs/) holds the tests passed on the first try, the fix rounds to green, the tokens from the CLI's own session file, and the model and CLI version the agent reported.

## Run it

```bash
git clone https://github.com/fullstack-school/codex-vs-claude-code.git && cd codex-vs-claude-code
npm install
npm test
```

To run an agent yourself, sign in to its CLI first (`claude` or `codex`), then:

```bash
node src/run.ts codex 1 --spec full --effort high    # or: claude 1
node src/run.ts codex 1 --spec brief --effort high
node src/report.ts                                   # one line per recorded run
```

The runner sets the model and reasoning effort and skips your own CLI settings and MCP servers. It refuses a CLI version other than the pin unless you pass `--any-version`, and refuses to run when a global `~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md` would add instructions of yours (`--allow-stray` records them instead).

## Use it in your project

Swap [spec/APP.md](spec/APP.md) for your own spec and [hidden/](hidden/) for your own tests over HTTP. Keep the tests out of the agent's folder: the runner copies only the spec into a fresh one outside this repo, and runs the suite from here.

<!-- include: src/agents.ts#pins -->
```ts
/** The versions and models the recorded runs used. `--any-version` lets a reader run newer ones. */
export const PINS = {
  claude: { cli: '2.1.358', model: 'claude-opus-5-5' },
  codex: { cli: '0.160.1', model: 'gpt-6.1-sol' },
} as const;
```

## How it works

| File | What it does |
|---|---|
| [spec/APP.md](spec/APP.md) | The only thing an agent gets: a team task API with sign-up, sessions, projects, members and paged tasks on PGlite |
| [spec/BRIEF.md](spec/BRIEF.md) | The same API and error codes, without the sentences that warn about an edge case (a signup race, an impossible date, a restart) |
| [hidden/](hidden/) | The 35 tests, over HTTP against `npm start` on a free port and its own `DATA_DIR` |
| [src/run.ts](src/run.ts) | One run: copy the spec, run the CLI, score, hand back the failures, up to 3 fix rounds, write `runs/<agent>-<spec>-<effort>-<n>.json` |
| [src/agents.ts](src/agents.ts) | Each CLI's command line, and how its own output gives the model, session and tokens |
| [reference/](reference/) | A passing build of the spec, so CI proves the suite |

## What the tests prove

- The hidden suite passes on the reference build, 35 of 35 ([test/hidden-suite.test.ts](test/hidden-suite.test.ts)).
- The runner scores a first try, hands the failing test names back, and records the fix round, with a stand-in CLI ([test/runner.test.ts](test/runner.test.ts)).
- Each CLI's model, session and token counts are read from its own output and session files ([test/agents.test.ts](test/agents.test.ts)).

## Limits

One spec on one stack (Node and PGlite), a few runs per agent, and the versions pinned above. Wall time is recorded but not compared: the Codex runs and the Claude Code runs were made on different machines.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/codex-vs-claude-code/issues).
