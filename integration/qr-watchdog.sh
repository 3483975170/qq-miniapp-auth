#!/bin/bash
# NapCat 扫码网关自愈守护（原生进程 + systemd 版）
# 触发来源：
#   1) qq-miniapp-auth 写共享触发文件 /root/napcat/data/trigger/revive
#   2) 自身巡检发现 loginPhase=offline / 等待扫码却没有二维码
set -u

NAPCAT_DIR=/root/napcat
QQ_DATA_DIR=/root/.config/QQ
STATE_DIR="$NAPCAT_DIR/watchdog"
BAD_FILE="$STATE_DIR/bad_count"
LAST_STATE_FILE="$STATE_DIR/last_state"
COOLDOWN_FILE="$STATE_DIR/last_revive"
TRIGGER_FILE="$NAPCAT_DIR/data/trigger/revive"
INTERVAL=${INTERVAL:-10}
THRESHOLD=${THRESHOLD:-2}
COOLDOWN=${COOLDOWN:-180}
TRIGGER_COOLDOWN=${TRIGGER_COOLDOWN:-30}

mkdir -p "$STATE_DIR" "$NAPCAT_DIR/data/trigger"

log() { echo "$(date '+%F %T') $*"; }

phase_state() {
  python3 - <<'PY'
import hashlib, json, urllib.request

CRED = "/root/napcat/watchdog/cred"
BASE = "http://127.0.0.1:6099/api"

def post(path, body, cred=None):
    headers = {"Content-Type": "application/json"}
    if cred:
        headers["Authorization"] = "Bearer " + cred
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers=headers, method="POST")
    return json.loads(urllib.request.urlopen(req, timeout=5).read())

def login():
    tok = json.load(open("/root/napcat/data/config/webui.json"))["token"]
    h = hashlib.sha256((tok + ".napcat").encode()).hexdigest()
    cred = post("/auth/login", {"hash": h})["data"]["Credential"]
    with open(CRED, "w") as fh:
        fh.write(cred)
    return cred

try:
    cred = open(CRED).read().strip()
except Exception:
    cred = ""

data = None
if cred:
    try:
        data = post("/QQLogin/CheckLoginStatus", {}, cred)["data"]
    except Exception:
        data = None
if data is None:
    data = post("/QQLogin/CheckLoginStatus", {}, login())["data"]

phase = data.get("loginPhase") or ""
qr = data.get("qrcodeurl") or ""
if phase == "waiting_qrcode" and qr:
    print("ok")
elif phase == "offline" or (phase == "waiting_qrcode" and not qr):
    print("bad")
else:
    print("active")
PY
}

revive() {
  log "revive: wiping QQ data dir and restarting napcat"
  rm -f "$STATE_DIR/cred"
  systemctl stop napcat >/dev/null 2>&1
  sleep 3
  if [ -d "$QQ_DATA_DIR" ]; then
    mv "$QQ_DATA_DIR" "$NAPCAT_DIR/data/qq_trash_$(date +%Y%m%d%H%M%S)" 2>/dev/null || true
  fi
  mkdir -p "$QQ_DATA_DIR"
  systemctl start napcat >/dev/null 2>&1
  date +%s > "$COOLDOWN_FILE"
  rm -f "$BAD_FILE"
  find "$NAPCAT_DIR/data" -maxdepth 1 -type d -name 'qq_trash_*' -mtime +2 -exec rm -rf {} + 2>/dev/null
  for i in $(seq 1 40); do
    curl -s -o /dev/null -m 2 http://127.0.0.1:6099/webui 2>/dev/null && { log "napcat back online (${i}s)"; break; }
    sleep 1
  done
}

if [ "${1:-}" = "--revive-once" ]; then
  revive
  exit 0
fi

log "watchdog started interval=${INTERVAL}s threshold=${THRESHOLD} cooldown=${COOLDOWN}s"
while true; do
  if [ -f "$TRIGGER_FILE" ]; then
    reason=$(head -1 "$TRIGGER_FILE" 2>/dev/null)
    rm -f "$TRIGGER_FILE"
    now=$(date +%s)
    last=$(cat "$COOLDOWN_FILE" 2>/dev/null || echo 0)
    if [ $((now - last)) -ge "$TRIGGER_COOLDOWN" ]; then
      log "revive requested by auth: $reason"
      revive
      echo "revived" > "$LAST_STATE_FILE"
    else
      log "revive request ignored (cooldown): $reason"
    fi
    sleep "$INTERVAL"
    continue
  fi

  state=$(phase_state 2>/dev/null || echo unknown)
  last_state=$(cat "$LAST_STATE_FILE" 2>/dev/null || echo "")
  case "$state" in
    ok|active)
      [ "$last_state" != "$state" ] && log "state=$state (healthy)"
      rm -f "$BAD_FILE"
      ;;
    bad)
      count=$(cat "$BAD_FILE" 2>/dev/null || echo 0)
      count=$((count + 1))
      echo "$count" > "$BAD_FILE"
      [ "$last_state" != "$state" ] && log "state=bad consecutive=$count"
      if [ "$count" -ge "$THRESHOLD" ]; then
        now=$(date +%s)
        last=$(cat "$COOLDOWN_FILE" 2>/dev/null || echo 0)
        if [ $((now - last)) -ge "$COOLDOWN" ]; then
          revive
          state="revived"
        fi
      fi
      ;;
    *)
      [ "$last_state" != "$state" ] && log "state=$state (ignored)"
      ;;
  esac
  echo "$state" > "$LAST_STATE_FILE"
  sleep "$INTERVAL"
done
