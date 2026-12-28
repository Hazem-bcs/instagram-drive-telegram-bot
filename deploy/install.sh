#!/usr/bin/env bash
# Idempotent install into dedicated paths; intentionally does NOT start the timer.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run as root'; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
command -v python3 >/dev/null
command -v systemctl >/dev/null
if systemctl is-active --quiet video-archive.timer || systemctl is-active --quiet video-archive.service; then
  echo "Stop the video-archive timer and wait for its current job before upgrading"; exit 1
fi
command -v node >/dev/null || { echo 'Node 22 is required for the YouTube adapter'; exit 1; }
node -e 'if(+process.versions.node.split(".")[0]<22) process.exit(1)' || { echo 'Node 22+ required'; exit 1; }
id video-archive >/dev/null 2>&1 || useradd --system --home-dir /var/lib/video-archive --shell /usr/sbin/nologin video-archive
install -d -m 0755 /opt/video-archive/releases
install -d -m 0750 -o root -g video-archive /etc/video-archive
release="$(mktemp -d /opt/video-archive/releases/release-XXXXXXXX)"
chmod 0755 "$release"
cp -R "$root/src" "$release/src"
install -m 0644 "$root/requirements-vps.txt" "$release/requirements-vps.txt"
# A per-release virtualenv enables rollback and avoids changing any ZAD dependency.
python3 -m venv "$release/venv"
nice -n 15 "$release/venv/bin/python" -m pip install --disable-pip-version-check -r "$release/requirements-vps.txt"
"$release/venv/bin/python" -m compileall -q "$release/src"
# Atomically switch one release pointer only after installation succeeds.
ln -s "$release" /opt/video-archive/.next-"$$"
mv -Tf /opt/video-archive/.next-"$$" /opt/video-archive/current
install -m 0644 "$root/deploy/systemd/video-archive.service" /etc/systemd/system/video-archive.service
install -m 0644 "$root/deploy/systemd/video-archive.timer" /etc/systemd/system/video-archive.timer
if [[ ! -e /etc/video-archive/limits.env ]]; then
  install -m 0640 -o root -g video-archive "$root/deploy/limits.env.example" /etc/video-archive/limits.env
fi
systemctl daemon-reload
echo 'Installed. Configure pairing, run the read-only check, then enable the timer.'
