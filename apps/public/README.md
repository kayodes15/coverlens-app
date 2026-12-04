# CoverLens public edition

Free, no account, offline capable web app. Everything a person enters, including documents, stays in their browser (IndexedDB). No server for user data, no analytics. Optional AI with the person's own key (Anthropic, Google Gemini, OpenRouter) or a model on their own computer (Ollama, LM Studio), off by default.

## Screens
Overview, Agreements (add, renew or change, cancel, quotes taken or declined, history kept), Coverage grid (what each agreement covers, possible duplicates per person, gaps only when every agreement says not covered), Check an offer (what you may already have, what it adds, costs and break-even against a current agreement, questions to ask), Calendar (.ics export with alerts), Documents, Decisions and claims, Calculators (indexation accept or decline, last notice day, cooling off), Backup and privacy (optionally encrypted backups, restore, sample household, delete everything).

## Privacy and release safeguards
- CSP `connect-src` lists only the AI services a person can choose (api.anthropic.com, generativelanguage.googleapis.com, openrouter.ai, and Ollama and LM Studio on localhost); only the own key AI files, loaded after the person switches AI on, use them. Without AI switched on the page makes no connection at all. `scripts/check-offline.mjs` enforces this on every build.
- `npm run build` runs `scripts/check-offline.mjs`, which fails the build if any shipped script outside the offline worker and the own key AI files uses fetch, XMLHttpRequest, WebSocket, EventSource or sendBeacon, refers to another host, if the AI connector is in the entry bundle, or if the CSP allows anything beyond `https://api.anthropic.com` and `script-src 'self'`.
- The offline worker (`public/sw.js`) caches this site's files only and ignores other origins.
- Own key AI (Stage 4): the key is held for the visit only unless the person ticks remember (then local storage); it is never in records or backups. A monthly limit (default £5) is checked before each call. Every finding, answer and offer check result passes the same quote checks as the private edition before it is shown or saved; life and health documents only with a tick each time.
- Website copy avoids hyphens (house style).

## Commands
`npm run dev`, `npm run build` (then `dist/` is the static site), `npm run preview`, `npm test`, `npm run typecheck`.

## Known stopgap
`src/types/react-shim.d.ts` stands in for `@types/react`, which could not be added to the lockfile without registry access. Replace it with `npm i -D @types/react@19 @types/react-dom@19` when the lockfile can be refreshed.
