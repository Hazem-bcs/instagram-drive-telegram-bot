# Video Archive: Architecture and Operations

The existing Telegram Bot and Cloudflare webhook remain the **single entry point**. Non-YouTube platforms continue through the existing GitHub Actions workflow. Only the YouTube queue uses the VPS, so ZAD does not compete with unrelated video jobs.

## Boundaries

| Layer | Path | Responsibility |
| --- | --- | --- |
| Entry point | worker/src/index.js | Telegram authentication, URL validation, routing |
| Queue | worker/src/youtube_queue.js, migrations/ | D1 queue, leases, deduplication, retry/backoff and terminal notifications |
| Config | src/video_archive/config.py | Read private pairing file, validate bounded settings |
| Queue adapter | src/video_archive/queue.py | Authenticated HTTP contract; no raw credentials in logs |
| Downloader | src/video_archive/youtube.py | Only approved YouTube URL; capped resolution and temporary files; remux MP4, no re-encode |
| Storage | src/video_archive/storage.py | Shared Google Drive client, duplicate detection, upload, sharing |
| Application | src/video_archive/processor.py | One job, validate identity, find or download/upload |
| Orchestration | src/video_archive/service.py, __main__.py | Claim one job, record outcome, cleanup, redact logs |
| GitHub runner | src/transfer.py | Existing transfer route; uses shared Drive/error modules |
| Host deployment | deploy/ | Dedicated system user, per-release venv, systemd service and timer |

## Deployment order (operator)

1. Run Python and Node tests. Verify the VPS identity and baseline resource use before modifying it.
2. Verify the existing D1 binding and apply migration 0002 **before** publishing the updated Worker. Migration extends the schema and leaves existing job data intact. Run `npx wrangler d1 migrations list video-archive-youtube-queue --remote`, then apply the pending migration deliberately. An old manually-run Cloud Shell worker must not run at the same time.
3. Stage the tested source on the VPS. Run `sudo bash deploy/install.sh` while the video-archive timer is stopped (upgrades: stop timer and let any current job finish; do not kill ZAD). Needs Python venv support, Node 22+, network access and systemd. No ports are opened.
4. Securely provision the existing private pairing JSON at `/etc/video-archive/pairing.json`, owned by root:video-archive mode 0640. Never copy it into Git, logs or chat. Preserve the existing Drive folder ID and scope.
5. Run the read-only check:
   ```sh
   sudo -u video-archive env PYTHONPATH=/opt/video-archive/current/src /opt/video-archive/current/venv/bin/python -m video_archive --config /etc/video-archive/pairing.json --work-dir /var/lib/video-archive --check
   ```
6. Deploy the updated Worker only once the VPS is ready. Start and enable `video-archive.timer`. Verify using one **authorized** test video, then inspect logs and cgroup limits. The source may reject server IPs; do not bypass access controls.
7. For each update, stop timer, wait for service to finish, install a new release and run checks before restarting. To roll back, stop timer and point `current` to a previously tested release. D1 schema is additive; do not delete queue data.

## Operations

```sh
systemctl status video-archive.timer
systemctl show video-archive.service -p CPUQuotaPerSecUSec -p MemoryMax -p TasksMax
journalctl -u video-archive.service -n 50 --no-pager
systemctl stop video-archive.timer
```

The timer checks every two minutes, one video at a time, no resident Python service. CPU hard cap is 50% of one core, memory 512 MiB, wall-time 12 minutes, file limit 300 MiB, video limit 250 MiB, default quality 360p. Default download/upload target rate is 1 MiB/s (average, not a network hard cap). Temporary job directories are deleted after processing and after interruption before next run. A minimum of 2 GiB free disk is required before download; the service does not reserve 2 GiB or impose a directory filesystem quota. Admission control defers jobs when host MemAvailable falls below 1536 MiB, the 1-minute load per logical CPU exceeds 0.8, or metrics cannot be read. A separate user and cgroup prevent typical workload interference, but inspect the actual VPS before enabling it.

Queue failures are classified without raw URLs or credentials. Transient jobs retry after 10/30 minutes and stop after three claims; permanent upstream denial or size error terminates promptly. Resending a failed video intentionally reopens it. A lease lasts 30 minutes (longer than the service timeout), preventing concurrent processing. Drive duplicate detection handles completion network failure.

The old folder is public by link, intentionally preserving the prior behavior. VIDEO_PUBLIC_FILES=false prevents new intentional per-file public grants only; existing public folder permissions may be inherited. Do not change shared folder permissions without the owner's decision.

## Development

```sh
python -m pip install -r requirements.txt
python -m unittest discover -s tests -p 'test_*.py' -v
npm test
```

Unit tests mock all third-party transfers and use in-memory SQLite for D1 semantics. A provider diagnostic is not a full transfer test. Do not commit pairing.json, OAuth credentials, bot token or SSH keys.
