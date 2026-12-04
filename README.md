# CoverLens

See beyond the small print. A free web app for the insurance, contracts and subscriptions a household
already pays for: what each one covers, where two cover the same thing, renewal dates, notice periods,
whether a new offer adds anything, and the history of decisions and claims.

**Private by design.** Everything you enter, including documents, stays in your browser on your device.
No account, no server for your data, no analytics, no advertising. Backups are files you download,
optionally encrypted with a passphrase.

**Optional AI with your own key.** Switch it on in Backup and privacy with your own key for Anthropic
(Claude), Google Gemini or OpenRouter (which also reaches OpenAI's models; OpenAI itself does not accept
calls from web pages), or with a model running on your own computer (Ollama or LM Studio). It can then
fill in agreements from documents, read what they cover and answer questions about them. Every answer shows
the page and the words it comes from, and nothing is shown or saved unless those words are really on that
page. Only the pages you choose go to the service you chose, with your key; without AI switched on the page
makes no network connection at all, and it can never connect anywhere other than those services, which the
build checks every time.

CoverLens shows what your agreements say. It is information, not financial advice, and it never tells you
to buy, cancel or switch.

## Run it
`npm ci`, then `npm run dev -w apps/public`. Build the static site with `npm run build` (output in
`apps/public/dist`); the build fails if any shipped file could connect anywhere other than as described above.

## Layout
- `packages/core`: agreements, versions and renewals, coverage, evidence checks, money and dates (with tests).
- `apps/public`: the web app (React, IndexedDB, offline worker). AI code in `src/ai`, loaded only when switched on.

Made by Samuel Aikulola and Bilkisu Ibrahim, the team behind CostLens. MIT licence.
