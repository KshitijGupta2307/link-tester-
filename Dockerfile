# Playwright's official image ships a Chromium build already installed and
# exactly matched to this image tag's playwright version — no separate
# `npx playwright install` step, no build-vs-runtime cache path mismatch, no
# manual version-pinning to maintain. That class of bug (browser binary not
# found / wrong revision) is exactly what broke plain `npm install` deploys
# on Render — using this base image sidesteps it by construction.
#
# IMPORTANT: the tag version below must match the "playwright" version in
# package.json exactly. If you bump one, bump the other and redeploy.
FROM mcr.microsoft.com/playwright:v1.62.0-jammy

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "server.js"]
