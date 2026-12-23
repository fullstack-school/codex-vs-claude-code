# AGENTS.md

Instructions for coding agents working in this repo. It is the example code for the fullstack.school
article "Codex vs Claude Code on one app spec and a hidden test suite" (https://fullstack.school/codex-vs-claude-code/).

- Node 24.7 or later runs the TypeScript directly: no build step. Imports use the `.ts` extension, and only type
  syntax Node can strip is allowed (`erasableSyntaxOnly`).
- `npm run check` runs the type check, Biome and the tests. Run it before you finish.
- `hidden/` is the suite the agents under test never see. Don't copy it, or anything from `reference/`, into a
  run's workspace.
- The README is checked in CI against the fullstack.school README standard
  (https://github.com/fullstack-school/example-kit). Code blocks marked `<!-- include: file#region -->` are
  copied from the `#region` markers in the source: change the source, then run
  `npx --yes -p github:fullstack-school/example-kit check-readme --fix`.
