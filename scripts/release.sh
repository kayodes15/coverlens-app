#!/usr/bin/env bash
# Build, check and upload the site to Cloudflare Pages (project "coverlens").
# Run from the repository folder on a computer signed in to Wrangler (npx wrangler login).
set -euo pipefail
npm ci
npm test
npm run build            # includes the release check: fails on any network code or host outside the AI files
npx --yes wrangler@4 pages deploy apps/public/dist --project-name coverlens --branch main --commit-dirty=true
