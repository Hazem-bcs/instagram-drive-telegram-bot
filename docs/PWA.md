# Video Archive — Android PWA

The static app lives in worker/public/app. The existing Cloudflare Worker serves the shell via static assets and routes authenticated API calls in worker/src/web_app.js. No new process, package or database runs on the VPS.

- Pair once using the existing owner's Telegram /app command (10-minute, single-use, random code). Sessions are stored as SHA-256 hashes in D1 and expire after 60 days.
- Chrome's installed Android PWA can receive shared links; confirm authorized saving before enqueueing.
- YouTube uses the existing D1 queue and VPS limits. Other platforms use GitHub Actions with encrypted input and HMAC-authenticated status callbacks.
- UI reads the latest 50 jobs; polls every 30 seconds only while visible and jobs are pending. No push, background polling, video processing, or storage on VPS added.
- Static cache excludes API requests and credentials. Google Drive retains existing permission policy; download only videos you have permission to archive.

Deployment: apply D1 migrations remotely, run worker/Python tests, push this branch, ensure workflow status callback code is on the dispatched ref, then deploy with Wrangler using --keep-vars. Never commit secrets. Pair first and check /app/api/jobs returns 401 without session. Android Web Share Target requires an installed PWA in compatible Chromium browsers.
