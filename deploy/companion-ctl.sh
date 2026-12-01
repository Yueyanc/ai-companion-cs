#!/usr/bin/env bash
# =============================================================================
# AI Companion CS — Remote Upgrade & Safe Rollback Controller (Sub2API-style)
# =============================================================================
# Commands:
#   status                         Show running version, health, snapshots & history
#   check                          Check GitHub Releases for newer versions
#   backup [label]                 Create a consistent host-level DB snapshot
#   upgrade [vX.Y.Z|latest]        Pull image, backup DB, switch container, verify health,
#                                  and auto-rollback if health check fails
#   rollback [vX.Y.Z] [--restore-backup <file>]
#                                  Safely roll back to previous or specified release
#   logs [lines]                   Tail app container logs
#   process-queue                  Execute Web UI queued action (used by systemd.path)
#   install-systemd                Install zero-polling systemd.path watcher for Web UI
# =============================================================================

set -euo pipefail

DEPLOY_DIR="${COMPANION_DEPLOY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.yml"
if [[ ! -f "${COMPOSE_FILE}" && -f "${DEPLOY_DIR}/docker-compose.prod.yml" ]]; then
  COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.prod.yml"
fi
ENV_FILE="${DEPLOY_DIR}/.env"
DATA_DIR="${DEPLOY_DIR}/data"
BACKUPS_DIR="${DATA_DIR}/backups"
OPS_DIR="${DATA_DIR}/ops"
STATE_DIR="${DEPLOY_DIR}/state"
HISTORY_FILE="${STATE_DIR}/history.jsonl"
PENDING_FILE="${OPS_DIR}/pending-action.json"
RESULT_FILE="${OPS_DIR}/last-result.json"
LOCK_FILE="${STATE_DIR}/ops.lock"

GITHUB_REPO="${COMPANION_GITHUB_REPO:-Yueyanc/ai-companion-cs}"
IMAGE_REPO="${COMPANION_IMAGE_REPO:-ghcr.io/yueyanc/ai-companion-cs}"
CONTAINER_UID="${COMPANION_CONTAINER_UID:-1000}"
HEALTH_TIMEOUT_SECONDS="${COMPANION_HEALTH_TIMEOUT:-60}"
MAX_BACKUPS="${COMPANION_MAX_BACKUPS:-25}"

mkdir -p "${BACKUPS_DIR}" "${OPS_DIR}" "${STATE_DIR}"

log_info() { echo "[companion-ctl] [INFO] $*"; }
log_warn() { echo "[companion-ctl] [WARN] $*" >&2; }
log_err()  { echo "[companion-ctl] [ERR ] $*" >&2; }

dc() {
  if docker compose version >/dev/null 2>&1; then
    docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
  else
    docker-compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
  fi
}

ensure_permissions() {
  chown -R "${CONTAINER_UID}:${CONTAINER_UID}" "${BACKUPS_DIR}" "${OPS_DIR}" 2>/dev/null || true
}

read_env_var() {
  local key="$1"
  local default_val="${2:-}"
  if [[ -f "${ENV_FILE}" ]]; then
    local val
    val="$(grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- || true)"
    if [[ -n "${val}" ]]; then
      echo "${val}"
      return
    fi
  fi
  echo "${default_val}"
}

set_env_var() {
  local key="$1"
  local value="$2"
  touch "${ENV_FILE}"
  local tmp="${ENV_FILE}.tmp.$$"
  if grep -qE "^${key}=" "${ENV_FILE}"; then
    awk -v k="${key}" -v v="${value}" '
      BEGIN { replaced = 0 }
      $0 ~ "^" k "=" { print k "=" v; replaced = 1; next }
      { print }
      END { if (!replaced) print k "=" v }
    ' "${ENV_FILE}" > "${tmp}"
  else
    cat "${ENV_FILE}" > "${tmp}"
    echo "${key}=${value}" >> "${tmp}"
  fi
  chmod 600 "${tmp}"
  mv "${tmp}" "${ENV_FILE}"
}

get_health_url() {
  local bind_addr
  bind_addr="$(read_env_var COMPANION_BIND_ADDR "0.0.0.0:3800")"
  local port="${bind_addr##*:}"
  echo "http://127.0.0.1:${port}/api/health"
}

validate_semver_tag() {
  local tag="$1"
  if [[ ! "${tag}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
    log_err "Invalid release tag '${tag}'. Expected vX.Y.Z"
    return 1
  fi
}

resolve_latest_tag() {
  local latest
  latest="$(curl -fsSL -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/${GITHUB_REPO}/releases/latest" | jq -r '.tag_name // empty')"
  if [[ -z "${latest}" ]]; then
    log_err "Failed to fetch latest GitHub Release tag from ${GITHUB_REPO}"
    return 1
  fi
  validate_semver_tag "${latest}"
  echo "${latest}"
}

get_running_version() {
  local health_url
  health_url="$(get_health_url)"
  local ver
  ver="$(curl -fsS --max-time 3 "${health_url}" 2>/dev/null | jq -r '.version // empty' || true)"
  if [[ -n "${ver}" ]]; then
    echo "${ver}"
    return
  fi
  local img
  img="$(read_env_var COMPANION_IMAGE "${IMAGE_REPO}:latest")"
  echo "${img##*:}"
}

wait_for_healthy() {
  local expected_version="$1"
  local health_url
  health_url="$(get_health_url)"
  local elapsed=0

  while (( elapsed < HEALTH_TIMEOUT_SECONDS )); do
    local resp
    resp="$(curl -fsS --max-time 3 "${health_url}" 2>/dev/null || true)"
    if [[ -n "${resp}" ]]; then
      local ok ver
      ok="$(echo "${resp}" | jq -r '.ok // false' 2>/dev/null || echo "false")"
      ver="$(echo "${resp}" | jq -r '.version // empty' 2>/dev/null || true)"
      if [[ "${ok}" == "true" ]]; then
        if [[ -z "${expected_version}" || "${expected_version}" == "latest" || "${ver}" == "${expected_version}" ]]; then
          log_info "Health check passed (version=${ver})"
          return 0
        fi
      fi
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done

  log_err "Health check timed out after ${HEALTH_TIMEOUT_SECONDS}s (expected=${expected_version})"
  return 1
}

write_result() {
  local op_id="$1"
  local action="$2"
  local from_ver="$3"
  local target_ver="$4"
  local status="$5"
  local message="$6"
  local backup_file="${7:-}"
  local restore_file="${8:-}"
  local requested_at="${9:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
  local finished_at
  finished_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  local tmp="${RESULT_FILE}.tmp.$$"
  jq -n \
    --arg id "${op_id}" \
    --arg action "${action}" \
    --arg fromVersion "${from_ver}" \
    --arg targetVersion "${target_ver}" \
    --arg status "${status}" \
    --arg message "${message}" \
    --arg backupFile "${backup_file}" \
    --arg restoreBackupFile "${restore_file}" \
    --arg requestedAt "${requested_at}" \
    --arg finishedAt "${finished_at}" \
    '{
      id: $id,
      action: $action,
      fromVersion: $fromVersion,
      targetVersion: $targetVersion,
      status: $status,
      message: $message,
      backupFile: (if $backupFile == "" then null else $backupFile end),
      restoreBackupFile: (if $restoreBackupFile == "" then null else $restoreBackupFile end),
      requestedAt: $requestedAt,
      finishedAt: $finishedAt
    }' > "${tmp}"
  mv "${tmp}" "${RESULT_FILE}"
  ensure_permissions
}

record_history() {
  local action="$1"
  local from_ver="$2"
  local target_ver="$3"
  local status="$4"
  local image="$5"
  local backup_file="${6:-}"
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  jq -nc \
    --arg ts "${ts}" \
    --arg action "${action}" \
    --arg fromVersion "${from_ver}" \
    --arg targetVersion "${target_ver}" \
    --arg status "${status}" \
    --arg image "${image}" \
    --arg backupFile "${backup_file}" \
    '{ts:$ts, action:$action, fromVersion:$fromVersion, targetVersion:$targetVersion, status:$status, image:$image, backupFile:$backupFile}' \
    >> "${HISTORY_FILE}"
}

prune_old_backups() {
  local count
  count="$(find "${BACKUPS_DIR}" -maxdepth 1 -type f \( -name '*.sql.gz' -o -name '*.sql' -o -name '*.tar.gz' \) | wc -l | tr -d ' ')"
  if (( count > MAX_BACKUPS )); then
    ls -1t "${BACKUPS_DIR}"/*.sql.gz "${BACKUPS_DIR}"/*.sql "${BACKUPS_DIR}"/*.tar.gz 2>/dev/null \
      | tail -n +"$((MAX_BACKUPS + 1))" \
      | xargs -r rm -f
  fi
}

create_host_backup() {
  local label="${1:-manual}"
  local safe_label="${label//[^a-zA-Z0-9._-]/_}"
  local cur_ver
  cur_ver="$(get_running_version)"
  local safe_ver="${cur_ver//[^a-zA-Z0-9._-]/_}"
  local ts
  ts="$(date -u +%Y%m%dT%H%M%SZ)"

  local pg_cid
  pg_cid="$(dc ps -q paradedb 2>/dev/null || true)"
  if [[ -n "${pg_cid}" ]]; then
    local pg_user pg_db filename dest
    pg_user="$(read_env_var POSTGRES_USER "postgres")"
    pg_db="$(read_env_var POSTGRES_DB "ai_companion")"
    filename="companion-${safe_ver}-${safe_label}-${ts}.sql.gz"
    dest="${BACKUPS_DIR}/${filename}"
    dc exec -T paradedb pg_dump -U "${pg_user}" -d "${pg_db}" --clean --if-exists | gzip -9 > "${dest}.tmp"
    mv "${dest}.tmp" "${dest}"
    prune_old_backups
    ensure_permissions
    echo "${filename}"
    return 0
  fi

  if [[ -d "${DATA_DIR}/pglite" ]]; then
    local filename dest
    filename="companion-${safe_ver}-${safe_label}-${ts}.tar.gz"
    dest="${BACKUPS_DIR}/${filename}"
    tar -czf "${dest}.tmp" -C "${DATA_DIR}" pglite
    mv "${dest}.tmp" "${dest}"
    prune_old_backups
    ensure_permissions
    echo "${filename}"
    return 0
  fi

  log_warn "No ParadeDB container or PGlite directory found; skipping backup."
  echo ""
}

restore_host_backup() {
  local backup_name="$1"
  if [[ ! "${backup_name}" =~ ^[a-zA-Z0-9._-]+\.(sql\.gz|sql|tar\.gz)$ ]]; then
    log_err "Unsafe backup filename: ${backup_name}"
    return 1
  fi
  local src="${BACKUPS_DIR}/${backup_name}"
  if [[ ! -f "${src}" ]]; then
    log_err "Backup file not found: ${src}"
    return 1
  fi

  log_info "Restoring database snapshot ${backup_name}..."
  if [[ "${backup_name}" == *.sql.gz ]]; then
    local pg_user pg_db
    pg_user="$(read_env_var POSTGRES_USER "postgres")"
    pg_db="$(read_env_var POSTGRES_DB "ai_companion")"
    dc stop app >/dev/null 2>&1 || true
    gunzip -c "${src}" | dc exec -T paradedb psql -U "${pg_user}" -d "${pg_db}" -v ON_ERROR_STOP=1 >/dev/null
    return 0
  fi

  if [[ "${backup_name}" == *.sql ]]; then
    local pg_user pg_db
    pg_user="$(read_env_var POSTGRES_USER "postgres")"
    pg_db="$(read_env_var POSTGRES_DB "ai_companion")"
    dc stop app >/dev/null 2>&1 || true
    dc exec -T paradedb psql -U "${pg_user}" -d "${pg_db}" -v ON_ERROR_STOP=1 < "${src}" >/dev/null
    return 0
  fi

  if [[ "${backup_name}" == *.tar.gz ]]; then
    dc stop app >/dev/null 2>&1 || true
    rm -rf "${DATA_DIR}/pglite"
    tar -xzf "${src}" -C "${DATA_DIR}"
    chown -R "${CONTAINER_UID}:${CONTAINER_UID}" "${DATA_DIR}/pglite" 2>/dev/null || true
    return 0
  fi
}

perform_switch() {
  local action="$1"
  local target_tag="$2"
  local op_id="${3:-cli_$(date +%s)}"
  local restore_backup="${4:-}"
  local requested_at="${5:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"

  validate_semver_tag "${target_tag}"

  local prev_image prev_version target_image backup_file
  prev_image="$(read_env_var COMPANION_IMAGE "${IMAGE_REPO}:latest")"
  prev_version="$(get_running_version)"
  target_image="${IMAGE_REPO}:${target_tag}"

  log_info "Action=${action} from=${prev_version} to=${target_tag} image=${target_image}"

  # 1. Pull target image BEFORE touching live container
  if ! docker pull "${target_image}"; then
    local err_msg="拉取镜像 ${target_image} 失败，已取消${action}（当前服务未受影响）"
    log_err "${err_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "failed" "${err_msg}" "" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "failed" "${target_image}" ""
    return 1
  fi

  # 2. Always take a consistent host backup before switching
  backup_file="$(create_host_backup "pre-${action}-${target_tag}")"
  if [[ -n "${backup_file}" ]]; then
    log_info "Pre-${action} DB snapshot created: ${backup_file}"
  fi

  # 3. Optional DB restore during rollback
  if [[ "${action}" == "rollback" && -n "${restore_backup}" ]]; then
    if ! restore_host_backup "${restore_backup}"; then
      local err_msg="恢复数据库快照 ${restore_backup} 失败"
      log_err "${err_msg}"
      dc up -d --no-deps app >/dev/null 2>&1 || true
      write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "failed" "${err_msg}" "${backup_file}" "${restore_backup}" "${requested_at}"
      return 1
    fi
  fi

  # 4. Pin target image & recreate app container only (DB stays running)
  set_env_var COMPANION_IMAGE "${target_image}"
  dc up -d --no-deps app

  # 5. Verify target container health & version
  if wait_for_healthy "${target_tag}"; then
    local ok_msg
    if [[ "${action}" == "rollback" ]]; then
      ok_msg="已成功回退至 ${target_tag}"
    else
      ok_msg="已成功升级至 ${target_tag}"
    fi
    log_info "${ok_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "succeeded" "${ok_msg}" "${backup_file}" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "succeeded" "${target_image}" "${backup_file}"
    return 0
  fi

  # 6. Auto-rollback on failed health check!
  log_warn "Target ${target_tag} failed health check; auto-rolling back to ${prev_image}..."
  set_env_var COMPANION_IMAGE "${prev_image}"
  dc up -d --no-deps app

  if wait_for_healthy "${prev_version}"; then
    local rb_msg="新版本 ${target_tag} 未通过健康检查，已自动回退恢复至 ${prev_version}"
    log_warn "${rb_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "rolled_back" "${rb_msg}" "${backup_file}" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "rolled_back" "${prev_image}" "${backup_file}"
    return 1
  else
    local fatal_msg="目标版本 ${target_tag} 与原版本 ${prev_version} 均未通过健康检查，请立即执行 ./companion-ctl.sh logs 排查"
    log_err "${fatal_msg}"
    write_result "${op_id}" "${action}" "${prev_version}" "${target_tag}" "failed" "${fatal_msg}" "${backup_file}" "${restore_backup}" "${requested_at}"
    record_history "${action}" "${prev_version}" "${target_tag}" "failed" "${prev_image}" "${backup_file}"
    return 1
  fi
}

cmd_status() {
  local health_url
  health_url="$(get_health_url)"
  echo "=== AI Companion CS Deployment Status ==="
  echo "Deploy Dir   : ${DEPLOY_DIR}"
  echo "Compose File : ${COMPOSE_FILE}"
  echo "Pinned Image : $(read_env_var COMPANION_IMAGE "${IMAGE_REPO}:latest")"
  echo "Health URL   : ${health_url}"
  echo -n "Live Health  : "
  curl -fsS --max-time 3 "${health_url}" 2>/dev/null || echo "UNREACHABLE"
  echo ""
  echo "=== Recent Release History ==="
  if [[ -f "${HISTORY_FILE}" ]]; then
    tail -n 8 "${HISTORY_FILE}"
  else
    echo "(no history yet)"
  fi
  echo "=== Recent DB Snapshots ==="
  ls -lh "${BACKUPS_DIR}"/*.sql.gz "${BACKUPS_DIR}"/*.tar.gz 2>/dev/null | tail -n 8 || echo "(no snapshots yet)"
}

cmd_check() {
  local cur latest
  cur="$(get_running_version)"
  latest="$(resolve_latest_tag)"
  echo "Current Version : ${cur}"
  echo "Latest Release  : ${latest}"
  if [[ "${cur}" == "${latest}" ]]; then
    echo "Status          : Up to date"
  else
    echo "Status          : Update available -> run '$0 upgrade ${latest}'"
  fi
}

cmd_upgrade() {
  local target="${1:-latest}"
  if [[ "${target}" == "latest" ]]; then
    target="$(resolve_latest_tag)"
  fi
  perform_switch "upgrade" "${target}"
}

cmd_rollback() {
  local target=""
  local restore_backup=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --restore-backup)
        restore_backup="${2:-}"
        shift 2
        ;;
      *)
        if [[ -z "${target}" ]]; then
          target="$1"
        fi
        shift
        ;;
    esac
  done

  if [[ -z "${target}" ]]; then
    if [[ -f "${HISTORY_FILE}" ]]; then
      target="$(jq -r 'select(.status == "succeeded") | .fromVersion' "${HISTORY_FILE}" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+' | tail -n 1 || true)"
    fi
    if [[ -z "${target}" ]]; then
      log_err "请指定回退版本号，例如：$0 rollback v1.0.0"
      exit 1
    fi
  fi

  perform_switch "rollback" "${target}" "cli_rb_$(date +%s)" "${restore_backup}"
}

cmd_process_queue() {
  if [[ ! -f "${PENDING_FILE}" ]]; then
    exit 0
  fi

  exec 9>"${LOCK_FILE}"
  if ! flock -n 9; then
    log_warn "Another ops task is already running; skipping."
    exit 0
  fi

  local payload
  payload="$(cat "${PENDING_FILE}")"
  local op_id action target_ver restore_file requested_at
  op_id="$(echo "${payload}" | jq -r '.id // empty')"
  action="$(echo "${payload}" | jq -r '.action // empty')"
  target_ver="$(echo "${payload}" | jq -r '.targetVersion // empty')"
  restore_file="$(echo "${payload}" | jq -r '.restoreBackupFile // empty')"
  requested_at="$(echo "${payload}" | jq -r '.requestedAt // empty')"

  local running_tmp="${PENDING_FILE}.running.$$"
  echo "${payload}" | jq '.status = "running"' > "${running_tmp}"
  mv "${running_tmp}" "${PENDING_FILE}"
  ensure_permissions

  set +e
  if [[ "${action}" == "upgrade" || "${action}" == "rollback" ]]; then
    perform_switch "${action}" "${target_ver}" "${op_id}" "${restore_file}" "${requested_at}"
  elif [[ "${action}" == "backup" ]]; then
    local cur_ver snap
    cur_ver="$(get_running_version)"
    snap="$(create_host_backup "manual")"
    if [[ -n "${snap}" ]]; then
      write_result "${op_id}" "backup" "${cur_ver}" "${cur_ver}" "succeeded" "已创建数据库快照 ${snap}" "${snap}" "" "${requested_at}"
    else
      write_result "${op_id}" "backup" "${cur_ver}" "${cur_ver}" "failed" "未找到可备份的数据库实例" "" "" "${requested_at}"
    fi
  else
    log_err "Unknown queued action: ${action}"
  fi
  set -e

  rm -f "${PENDING_FILE}"
  ensure_permissions
}

cmd_install_systemd() {
  if ! command -v systemctl >/dev/null 2>&1; then
    log_err "systemctl not found on this host."
    exit 1
  fi

  cat > /etc/systemd/system/companion-updater.service <<EOF
[Unit]
Description=AI Companion CS Safe Upgrade & Rollback Runner
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=${DEPLOY_DIR}
Environment=COMPANION_DEPLOY_DIR=${DEPLOY_DIR}
ExecStart=${DEPLOY_DIR}/companion-ctl.sh process-queue
EOF

  cat > /etc/systemd/system/companion-updater.path <<EOF
[Unit]
Description=Watch AI Companion CS Web UI Upgrade/Rollback Queue

[Path]
PathExists=${PENDING_FILE}
Unit=companion-updater.service

[Install]
WantedBy=multi-user.target
EOF

  date -u +"ready %Y-%m-%dT%H:%M:%SZ" > "${OPS_DIR}/updater.ready"
  ensure_permissions

  systemctl daemon-reload
  systemctl enable --now companion-updater.path
  log_info "Installed and enabled companion-updater.path (zero-polling host watcher)."
}

case "${1:-status}" in
  status)
    cmd_status
    ;;
  check)
    cmd_check
    ;;
  backup)
    snap="$(create_host_backup "${2:-manual}")"
    log_info "Created backup: ${snap}"
    ;;
  upgrade)
    shift
    cmd_upgrade "$@"
    ;;
  rollback)
    shift
    cmd_rollback "$@"
    ;;
  logs)
    dc logs -f --tail="${2:-100}" app
    ;;
  process-queue)
    cmd_process_queue
    ;;
  install-systemd)
    cmd_install_systemd
    ;;
  *)
    echo "Usage: $0 {status|check|backup [label]|upgrade [vX.Y.Z|latest]|rollback [vX.Y.Z] [--restore-backup file]|logs [lines]|install-systemd}"
    exit 1
    ;;
esac
