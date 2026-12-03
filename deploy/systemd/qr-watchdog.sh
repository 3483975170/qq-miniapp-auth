#!/usr/bin/env bash
# ============================================================
# NapCat 扫码网关自愈守护
#
# 触发来源：
#   1) qq-miniapp-auth 写触发文件（默认 data/trigger/revive）
#   2) 自身巡检发现 offline / 等待扫码却没有二维码
#
# revive 动作：停 NapCat → 备份并清空 QQ 数据目录 → 重启 → 等 WebUI 回来
# （NapCat 注销后 isLogin 标记可能残留，只能清库解决）
#
# 用法：
#   ./qr-watchdog.sh              # 常驻巡检
#   ./qr-watchdog.sh --check      # 只查一次状态，输出 ok|bad|active|unknown
#   ./qr-watchdog.sh --revive-once
# ============================================================
set -u

# ---------- 路径与命令（按部署环境覆盖）----------
NAPCAT_DIR="${NAPCAT_DIR:-/opt/qq-napcat}"
QQ_DATA_DIR="${QQ_DATA_DIR:-$NAPCAT_DIR/data/qq}"
WEBUI_URL="${WEBUI_URL:-http://127.0.0.1:6099}"
WEBUI_CONFIG="${WEBUI_CONFIG:-$NAPCAT_DIR/data/config/webui.json}"
TRIGGER_FILE="${TRIGGER_FILE:-$NAPCAT_DIR/data/trigger/revive}"
# 停止/启动命令：Docker 版用 docker stop|start napcat；
# 原生进程版改 systemctl stop|start napcat
STOP_CMD="${STOP_CMD:-docker stop napcat}"
START_CMD="${START_CMD:-docker start napcat}"

STATE_DIR="${STATE_DIR:-$NAPCAT_DIR/watchdog}"
BAD_FILE="$STATE_DIR/bad_count"
LAST_STATE_FILE="$STATE_DIR/last_state"
COOLDOWN_FILE="$STATE_DIR/last_revive"
CRED_FILE="$STATE_DIR/cred"

INTERVAL="${INTERVAL:-10}"
THRESHOLD="${THRESHOLD:-2}"
COOLDOWN="${COOLDOWN:-180}"
TRIGGER_COOLDOWN="${TRIGGER_COOLDOWN:-30}"

mkdir -p "$STATE_DIR" "$(dirname "$TRIGGER_FILE")"

log() { echo "$(date '+%F %T') $*"; }

# 从 JSON 里取字符串字段（值不含转义引号，够用）
json_str() {
  printf '%s' "$1" | grep -o "\"$2\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" | head -1 | sed 's/.*:[[:space:]]*"//; s/"$//'
}

webui_post() {
  local path="$1" body="$2" cred="${3:-}"
  local args=(-s -m 6 -X POST "$WEBUI_URL$path" -H 'Content-Type: application/json' -d "$body")
  [ -n "$cred" ] && args+=(-H "Authorization: Bearer $cred")
  curl "${args[@]}"
}

webui_login() {
  local token hash resp cred
  token=$(json_str "$(cat "$WEBUI_CONFIG" 2>/dev/null)" token)
  [ -z "$token" ] && return 1
  hash=$(printf '%s.napcat' "$token" | sha256sum | cut -d' ' -f1)
  resp=$(webui_post "/api/auth/login" "{\"hash\":\"$hash\"}") || return 1
  cred=$(json_str "$resp" Credential)
  [ -z "$cred" ] && return 1
  printf '%s' "$cred" > "$CRED_FILE"
  printf '%s' "$cred"
}

# 输出 ok | bad | active | unknown
phase_state() {
  local cred resp phase qr
  cred=$(cat "$CRED_FILE" 2>/dev/null || true)
  resp=""
  if [ -n "$cred" ]; then
    resp=$(webui_post "/api/QQLogin/CheckLoginStatus" '{}' "$cred")
    [ -z "$resp" ] && rm -f "$CRED_FILE" && cred=""
  fi
  if [ -z "$cred" ]; then
    cred=$(webui_login) || { echo unknown; return; }
    resp=$(webui_post "/api/QQLogin/CheckLoginStatus" '{}' "$cred")
  fi
  [ -z "$resp" ] && { echo unknown; return; }

  phase=$(json_str "$resp" loginPhase)
  qr=$(json_str "$resp" qrcodeurl)

  if [ "$phase" = "waiting_qrcode" ] && [ -n "$qr" ]; then
    echo ok
  elif [ "$phase" = "offline" ] || { [ "$phase" = "waiting_qrcode" ] && [ -z "$qr" ]; }; then
    echo bad
  else
    echo active
  fi
}

revive() {
  log "revive: wiping QQ data dir and restarting napcat"
  rm -f "$CRED_FILE"
  eval "$STOP_CMD" >/dev/null 2>&1 || true
  sleep 3
  if [ -d "$QQ_DATA_DIR" ]; then
    mv "$QQ_DATA_DIR" "$NAPCAT_DIR/data/qq_trash_$(date +%Y%m%d%H%M%S)" 2>/dev/null || true
  fi
  mkdir -p "$QQ_DATA_DIR"
  eval "$START_CMD" >/dev/null 2>&1 || true
  date +%s > "$COOLDOWN_FILE"
  rm -f "$BAD_FILE"
  find "$NAPCAT_DIR/data" -maxdepth 1 -type d -name 'qq_trash_*' -mtime +2 -exec rm -rf {} + 2>/dev/null || true
  local i
  for i in $(seq 1 40); do
    if curl -s -o /dev/null -m 2 "$WEBUI_URL/webui" 2>/dev/null; then
      log "napcat back online (${i}s)"
      break
    fi
    sleep 1
  done
}

case "${1:-}" in
  --check)
    phase_state
    exit 0
    ;;
  --revive-once)
    revive
    exit 0
    ;;
esac

log "watchdog started dir=$NAPCAT_DIR interval=${INTERVAL}s threshold=${THRESHOLD} cooldown=${COOLDOWN}s"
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
