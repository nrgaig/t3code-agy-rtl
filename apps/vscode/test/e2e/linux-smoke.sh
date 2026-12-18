#!/bin/sh
# The linux-x64 .vsix boots, opens a terminal and searches files with no network at all, and the
# trace shows no connection attempt off loopback (quickstart §2, row linux-smoke.sh).
#   sh apps/vscode/test/e2e/linux-smoke.sh <linux vsix>
# Needs a running Docker. strace needs a real x64 kernel; CPU emulation may refuse ptrace.
set -eu

vsix=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
app=$(cd "$(dirname "$0")/../.." && pwd)
image=frosty-linux-smoke

# The only step with network: the image that the offline run uses.
docker build --platform linux/amd64 -t "$image" - <<'EOF'
FROM node:24-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends strace unzip
EOF

docker run --rm --platform linux/amd64 --network none \
  -v "$vsix:/in/app.vsix:ro" -v "$app:/repo/apps/vscode:ro" "$image" sh -euc '
  unzip -q /in/app.vsix -d /opt/app
  strace -f -e trace=connect,sendto,sendmmsg -o /tmp/trace \
    node /repo/apps/vscode/test/e2e/linux-smoke.mjs /opt/app/extension
  grep -q "sa_family=AF_INET" /tmp/trace || { echo "the trace saw no connection at all"; exit 1; }
  if grep -E "sa_family=AF_INET6?," /tmp/trace |
    grep -vE "inet_addr\(\"(127\.[0-9.]+|0\.0\.0\.0)\"\)|\"(::1|::|::ffff:127\.[0-9.]+)\""; then
    echo "off-loopback connection attempts above"
    exit 1
  fi
'
echo "linux-smoke: pass"
