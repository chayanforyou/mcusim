# mcusim: rules for Claude

Browser-based analog + digital + microcontroller circuit simulator.
The roadmap is `PLAN.md` (Bengali). Architecture is in `ARCHITECTURE.md`.

## Owner's rules

- Code must be concise and follow industry standards.
- Keep the architecture clean and modular, so it scales to many parts and MCU cores.
- Any developer must be able to read the code and contribute.
- Talk to the owner in Bengali. Write code, comments and docs in English.
- Leave `PLAN.md` as it is.
- Third-party code only under MIT, BSD or Apache licences (no GPL, so not Falstad CircuitJS).
  List every one in `THIRD_PARTY.md`.
- Mark what is verified versus assumed (in docs, reports and model notes).

## Working notes

- Toolchain: rustup (pinned by `rust-toolchain.toml`, includes `wasm32-unknown-unknown`),
  wasm-pack, Node >= 20 with npm workspaces. On the owner's Mac, Homebrew `rust` is also
  installed; put `$(brew --prefix rustup)/bin` before `/usr/local/bin` in `PATH` so the
  rustup toolchain wins.
- Before finishing a change run `npm run check:rust`, `npm run lint`, `npm test` and `npm run build`.
- Do not deploy and do not create accounts without the owner's OK.
