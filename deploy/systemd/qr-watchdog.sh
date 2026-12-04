#!/usr/bin/env bash
# ============================================================
# NapCat 扫码网关自愈守护
#
# 触发来源：
#   1) qq-miniapp-auth 写触发文件（默认 data/trigger/revive）
#   2) 自身巡检发现 offline / 等待扫码却没有二维码
#   3) 取码探针连续失败（进程活着但 QQ 登录内核卡死）
#
# revive 动作：停 NapCat → 备份并清空 QQ 数据目录 → 重启 → 等 WebUI 回来
# （NapCat 注销后 isLogin 标记可能残留，只能清库解决）
# 探针失败动作：整容器 restart，不碰 QQ 数据目录，避免破坏在线实例
#
# 用法：
#   ./qr-watchdog.sh              # 常驻巡检
#   ./qr-watchdog.sh --check      # 只查一次状态，输出 ok|bad|active|unknown
#   ./qr-watchdog.sh --qr-probe   # 只打一次取码接口，输出 ok|logined|busy|fail|unknown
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
RESTART_CMD="${RESTART_CMD:-docker restart napcat}"
PROBE_INTERVAL="${PROBE_INTERVAL:-60}"
# 探针要先确认业务空闲，避免把用户正在扫的二维码刷掉
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/health}"

STATE_DIR="${STATE_DIR:-$NAPCAT_DIR/watchdog}"
BAD_FILE="$STATE_DIR/bad_count"
QR_BAD_FILE="$STATE_DIR/qr_bad_count"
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
  local token hash resp cred block
  # NapCat 的 WebUI 登录有频率限制，短时间内反复失败会返回 login rate limit，
  # 之后即使密码正确也要等窗口过期。命中后直接退避 5 分钟，别再白白撞。
  block=$(cat "$STATE_DIR/login_block" 2>/dev/null || echo 0)
  [ "$(date +%s)" -lt "$block" ] && return 1
  token=$(json_str "$(cat "$WEBUI_CONFIG" 2>/dev/null)" token)
  [ -z "$token" ] && return 1
  hash=$(printf '%s.napcat' "$token" | sha256sum | cut -d' ' -f1)
  resp=$(webui_post "/api/auth/login" "{\"hash\":\"$hash\"}") || return 1
  if printf "%s" "$resp" | grep -qi "rate limit"; then
    echo $(( $(date +%s) + 300 )) > "$STATE_DIR/login_block"
    log "webui login rate limited, backing off 300s"
    return 1
  fi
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
    # NapCat 重启后旧 Credential 会返回 {"code":-1,"message":"Unauthorized"}，
    # 之前只判空字符串，导致每次重启后看门狗都以为「拿不到响应」，一直盲着。
    case "$resp" in
      ""|*'"code":-1'*) rm -f "$CRED_FILE"; cred=""; resp="" ;;
    esac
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


# 业务空闲才探测：用户正在扫码时绝不打扰，避免把别人的二维码刷掉。
service_idle() {
  local h
  h=$(curl -s -m 3 "$HEALTH_URL" 2>/dev/null)
  [ -z "$h" ] && return 1
  printf '%s' "$h" | grep -q '"workflowBusy":false'
}

# 真正打一次取码接口，识别「进程活着但 QQ 登录内核卡死」的假活状态。
# 输出：ok | logined | busy | fail | unknown
qr_probe() {
  local cred resp body
  service_idle || { echo busy; return; }
  cred=$(cat "$CRED_FILE" 2>/dev/null || true)
  if [ -n "$cred" ]; then
    resp=$(webui_post "/api/QQLogin/CheckLoginStatus" '{}' "$cred")
    # NapCat 重启后旧 Credential 会返回 {"code":-1,"message":"Unauthorized"}，
    # 之前只判空字符串，导致每次重启后看门狗都以为「拿不到响应」，一直盲着。
    case "$resp" in
      ""|*'"code":-1'*) rm -f "$CRED_FILE"; cred=""; resp="" ;;
    esac
  fi
  if [ -z "$cred" ]; then
    cred=$(webui_login) || { echo unknown; return; }
    resp=$(webui_post "/api/QQLogin/CheckLoginStatus" '{}' "$cred")
  fi
  [ -z "$resp" ] && { echo unknown; return; }
  # 已经登录了就不该取码，NapCat 会返回 "QQ Is Logined"，这不是故障。
  printf '%s' "$resp" | grep -q '"isLogin":true' && { echo logined; return; }
  body=$(webui_post "/api/QQLogin/GetQQLoginQrcode" '{}' "$cred")
  [ -z "$body" ] && { echo unknown; return; }
  if printf '%s' "$body" | grep -qi "QRCode Get Error"; then
    echo fail
    return
  fi
  case "$body" in
    *'"code":-1'*) echo unknown ;;
    *) echo ok ;;
  esac
}

# 整容器重启（不擦 QQ 数据目录）。擦目录只在 revive 里做，且容易把
# 正在跑的 QQ 进程搞成指向已 rename 的旧目录，探针失败不该用它。
restart_napcat() {
  log "qr probe failed ${1:-0} times, restarting napcat container"
  rm -f "$CRED_FILE" "$QR_BAD_FILE"
  if ! sh -c "$RESTART_CMD" >/dev/null 2>&1; then
    log "restart failed: $RESTART_CMD"
    return 1
  fi
  date +%s > "$COOLDOWN_FILE"
  local i
  for i in $(seq 1 60); do
    if curl -s -o /dev/null -m 2 "$WEBUI_URL/webui" 2>/dev/null; then
      log "napcat restarted (${i}s)"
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
  --qr-probe)
    qr_probe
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
  # 取码探针：phase 停在 active 时也可能取码失败，只有真打一次接口才发现。
  case "$state" in
    ok|active|bad|revived)
      last_probe=$(cat "$STATE_DIR/last_probe" 2>/dev/null || echo 0)
      now=$(date +%s)
      if [ $((now - last_probe)) -ge "$PROBE_INTERVAL" ]; then
        echo "$now" > "$STATE_DIR/last_probe"
        qr=$(qr_probe 2>/dev/null || echo unknown)
        case "$qr" in
          fail)
            qc=$(cat "$QR_BAD_FILE" 2>/dev/null || echo 0)
            qc=$((qc + 1))
            echo "$qc" > "$QR_BAD_FILE"
            log "qr probe failed consecutive=$qc"
            if [ "$qc" -ge 2 ]; then
              now2=$(date +%s)
              last2=$(cat "$COOLDOWN_FILE" 2>/dev/null || echo 0)
              if [ $((now2 - last2)) -ge "$COOLDOWN" ]; then
                restart_napcat "$qc"
              else
                log "qr restart skipped (cooldown)"
              fi
            fi
            ;;
          ok|logined|busy)
            rm -f "$QR_BAD_FILE"
            ;;
        esac
      fi
      ;;
  esac
  echo "$state" > "$LAST_STATE_FILE"
  sleep "$INTERVAL"
done
