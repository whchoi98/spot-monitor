# Web

## Role
The browser app: status, condition search, GPU and models, forecast, collection status and architecture screens, and the chat panel. It calls only the API of its own origin.

## Invariants and gotchas
- The site is public. A screen shows no account data, resource names, internal addresses or numbers of the abuse limits.
- Colors, type and spacing come from `src/styles/tokens.css`. `tokens.test.ts` checks the contrast of every text pair in both themes, and `chartTheme.test.ts` keeps the chart colors in step.
- The content security policy allows no inline script. Code that must run before the app is in `public/boot.js`.
- The facts on the architecture screen (`src/views/arch/facts.ts`) are compared with the manifests and the code by `facts.test.ts`. When a schedule or a size changes, change the fact with it.
- The service worker stores only snapshots and the instance catalog (`src/pwa/swConfig.ts`). A new API route is not cached unless a rule is added there.

## Entry point
`src/App.tsx` maps the paths to `src/views/`; `src/app/useResource.ts` is how a screen loads data.
