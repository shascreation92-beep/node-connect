#!/usr/bin/env bash
# Installs or updates the Node Connect gateway on a fresh Ubuntu or Debian server.
# Do not run it on a server that already hosts a website: it needs port 443.
set -euo pipefail

REPO="https://github.com/shascreation92-beep/node-connect"
NODE_DIST="https://nodejs.org/dist/latest-v24.x"
APP=/opt/node-connect
CONF=/etc/node-connect
stop() { echo; echo "Stopped. $1" >&2; exit 1; }

[ "$(id -u)" = 0 ] || stop "Run this as root (add sudo in front)."
command -v apt-get >/dev/null || stop "This needs Ubuntu or Debian."
case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) stop "This processor type is not supported." ;; esac
if ! systemctl is-active --quiet node-connect-gateway && ss -ltnH 'sport = :443' | grep -q .; then
  stop "Port 443 is already in use, so this server probably hosts a website. Use a separate server."
fi

echo "1 of 4  Install what the gateway needs"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q >/dev/null
apt-get install -yq curl ca-certificates openssl xz-utils >/dev/null
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
curl -fsSL "$NODE_DIST/SHASUMS256.txt" -o "$WORK/sums"
FILE=$(sed -n "s/.* \(node-v[0-9.]*-linux-$ARCH\.tar\.xz\)\$/\1/p" "$WORK/sums" | head -1)
[ -n "$FILE" ] || stop "Node.js could not be found. Run this again later."
if [[ "$FILE" != "node-$("$APP/node/bin/node" -v 2>/dev/null || true)-linux-"* ]]; then
  curl -fsSL "$NODE_DIST/$FILE" -o "$WORK/$FILE"
  (cd "$WORK" && grep " $FILE\$" sums | sha256sum -c --quiet) || stop "The Node.js download is damaged. Run this again."
  mkdir -p "$APP/node"
  tar -xJf "$WORK/$FILE" -C "$APP/node" --strip-components=1
fi

echo "2 of 4  Download the gateway"
rm -rf "$APP/code.new"; mkdir -p "$APP/code.new"
curl -fsSL "$REPO/archive/refs/heads/main.tar.gz" | tar -xz -C "$APP/code.new" --strip-components=1
[ -f "$APP/code.new/gateway/gateway.js" ] || stop "The download is incomplete. Run this again."
rm -rf "$APP/code"; mv "$APP/code.new" "$APP/code"

echo "3 of 4  Connect it to your admin panel"
id -u nodeconnect >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin nodeconnect
mkdir -p "$CONF"
if [ ! -f "$CONF/env" ]; then
  read -rp "Admin panel address (https://...): " PANEL </dev/tty
  PANEL=${PANEL%/}
  [[ "$PANEL" =~ ^https://[A-Za-z0-9.-]+$ ]] || stop "That is not a panel address."
  read -rsp "Gateway key (hidden while you paste): " KEY </dev/tty; echo
  [[ "$KEY" =~ ^[A-Za-z0-9_-]{40,}$ ]] || stop "That is not a gateway key. Copy it from Settings in your panel."
  HOST=$(curl -4fsS "$PANEL/api/ip" | sed -n 's/.*"ip":"\([0-9.]*\)".*/\1/p')
  [ -n "$HOST" ] || stop "This server could not reach your panel."
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=node-connect-gateway" \
    -keyout "$CONF/key.pem" -out "$CONF/cert.pem" 2>/dev/null
  printf 'PANEL_URL=%s\nGATEWAY_KEY=%s\nPUBLIC_HOST=%s\nPORT=443\nCERT_FILE=%s/cert.pem\nKEY_FILE=%s/key.pem\n' "$PANEL" "$KEY" "$HOST" "$CONF" "$CONF" >"$CONF/env"
fi
chown -R root:nodeconnect "$CONF"; chmod 750 "$CONF"; chmod 640 "$CONF"/*

echo "4 of 4  Start it"
cat >/etc/systemd/system/node-connect-gateway.service <<UNIT
[Unit]
Description=Node Connect gateway
After=network-online.target
Wants=network-online.target

[Service]
User=nodeconnect
EnvironmentFile=$CONF/env
ExecStart=$APP/node/bin/node $APP/code/gateway/gateway.js
Restart=always
RestartSec=3
LimitNOFILE=65536
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --quiet node-connect-gateway
systemctl restart node-connect-gateway
if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then ufw allow 443/tcp >/dev/null; fi
sleep 6
systemctl is-active --quiet node-connect-gateway || { journalctl -u node-connect-gateway -n 15 --no-pager; stop "The gateway did not start. The lines above say why."; }
journalctl -u node-connect-gateway -n 4 --no-pager -o cat
echo; echo "Done. Open Settings in your admin panel and turn the gateway on."
