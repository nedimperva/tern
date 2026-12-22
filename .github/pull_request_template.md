## What changes

<!-- What a user would notice, before and after. -->

## How

<!-- A short note on the approach, if it isn't obvious from the diff. -->

## Checklist

- [ ] A line in `CHANGELOG.md` under Unreleased, or `Changelog: none` on its own line here if nobody will notice
- [ ] `npm run check` passes (build, unit tests, `cargo fmt --check`, clippy, `cargo test --workspace`)
- [ ] Tested against the local dev mail server, not a real mailbox
- [ ] UI changes follow `docs/design/ui.md`
