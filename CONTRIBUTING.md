# Contributing to Grove Bench

Thanks for your interest in contributing to Grove Bench! Please read this guide before opening an issue or PR.

## Getting Started

1. Fork the repository
2. Clone your fork and install dependencies (needs Node.js 22.22.2+, 24.15.0+ or 26+, and npm 11.19.0 or later; see the README):
   ```bash
   git clone https://github.com/<your-username>/grove-bench.git
   cd grove-bench
   npm install
   ```
3. Start the dev server:
   ```bash
   npm start
   ```

## Development

- **Tech stack:** Electron 45, Svelte 5, Tailwind CSS v4, TypeScript 5.7
- **Tests:** `npm test` (Vitest)
- **Main process:** `src/main/` — IPC, git ops, PTY, sessions
- **Renderer:** `src/renderer/` — Svelte UI components
- **Landing page:** `landing/` — GitHub Pages SPA (separate Vite project)

See [CLAUDE.md](./CLAUDE.md) for full project structure and commands.

## Pull Requests

- Keep PRs focused — one feature or fix per PR
- Include a clear description of what changed and why
- Run `npm run typecheck`, `npm test`, `npm run lint` and `npm run knip`
  before submitting. CI runs the tests in a random order and prints the
  seed; to repeat a failing order locally, run
  `npx vitest run --sequence.shuffle --sequence.seed=<seed>`
- ESLint errors the code had when ESLint was added are listed in
  `eslint-suppressions.json`, so only new ones fail. Fix new errors rather
  than adding them to the list: CI fails if a rule has more listed than on
  `main`. If you fix listed ones, run `npm run lint:prune` to take them off
  (CI fails until you do). If you rename or delete a file that has an entry,
  move or delete the entry by hand: ESLint doesn't, and CI fails on an entry
  whose file is gone
- knip fails on files and dependencies nothing uses, and on exports no other
  file imports (an export its own file uses passes): delete them
- Follow the existing code style; there is no formatter

## Issues

- Search existing issues before opening a new one
- Include steps to reproduce for bugs
- For feature requests, describe the use case

## License

By contributing, you agree to license your contributions under the [MIT License](https://opensource.org/license/mit). This lets them ship as part of Grove Bench under its current [license](./LICENSE) (FSL-1.1-MIT).
