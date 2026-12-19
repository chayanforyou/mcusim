# Contributing

Thanks for helping. Please read `ARCHITECTURE.md` first; it explains where code goes.

## Setup

See `README.md` for the toolchain. Then:

```bash
npm install
npm run dev
```

## Before you open a pull request

```bash
npm run check:rust   # fmt, clippy (warnings are errors), tests
npm run lint         # ESLint + Prettier
npm test             # Vitest, including the real wasm engine
npm run build
```

CI runs the same commands (`.github/workflows/ci.yml`).

`npm run e2e` runs the Playwright tests against a production build. `npm run e2e:sweep` opens and
runs every example in the app and writes screenshots plus a contact sheet to
`apps/web/test-results/examples-sweep/index.html` (slow; not part of `npm run e2e`).

## Rules

- **Small, focused changes.** One part, one feature or one fix per pull request.
- **Tests with every model.** A simulation model needs a test against a reference
  (hand calculation, ngspice, or a reference CPU simulator). State in the PR and in the
  code which behaviour is verified and which is assumed.
- **Keep the layers apart.** `engine-core` has no browser or transport code; the UI talks to
  the engine only through `engine/client.ts`.
- **Style.** `rustfmt` and Prettier decide formatting. Public Rust items have doc comments.
  Code, comments and docs are in English.
- **Original work only.** Do not copy code, artwork, text, layouts or examples from other
  simulators (including Falstad CircuitJS). Feature ideas are fine.
- **Licences.** New dependencies must be MIT, BSD or Apache-2.0 licensed and added to
  `THIRD_PARTY.md` in the same pull request. No GPL.
- **Commits.** Imperative subject line under 72 characters ("Add capacitor stamp").
