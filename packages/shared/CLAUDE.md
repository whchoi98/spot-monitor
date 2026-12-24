# Shared

## Role
Types, calculations and texts that the server and the browser have in common. It reads no file, network or environment.

## Invariants and gotchas
- The browser bundles this package from source, so nothing here imports a Node.js module.
- `src/config/regions.json` is the only file with Region codes. Another file that needs one imports it from here.
- The condition search, the GPU fit and the survival estimate live here because the screen and the chat tools must give the same answer. Change them here, not in a copy.
- `src/i18n/ko.ts` and `en.ts` have the same keys and placeholders. `i18n.test.ts` also holds the wording rules of the Korean texts, such as banned words and characters; read a failure there as a wording rule, not as a bug in the test.

## Entry point
`src/index.ts` lists what other packages may import.
