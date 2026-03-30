#!/usr/bin/env bash
# 一键：构建本插件 → 安装到 OpenClaw → 重启网关（systemd/launchd 等服务管理器）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
LINK="${LINK:-1}"
OPENCLAW_BIN="${OPENCLAW_BIN:-$(command -v openclaw || true)}"

usage() {
  echo "用法: $0 <deploy|build|install|restart>"
  echo ""
  echo "  deploy   执行 build + install + gateway restart（默认）"
  echo "  build    仅 npm install && npm run build"
  echo "  install  仅 openclaw plugins install（需已构建 dist/）"
  echo "  restart  仅 openclaw gateway restart"
  echo ""
  echo "环境变量:"
  echo "  LINK=1           复制安装目录而非 --link（默认 LINK=1）"
  echo "  OPENCLAW_BIN=…   openclaw 可执行文件路径"
  echo "  SKIP_GATEWAY_RESTART=1  install/deploy 时跳过网关重启"
  echo "  SKIP_PLUGIN_CLEAN=0       安装前不卸载/不删 ~/.openclaw/extensions/<id>"
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

ACTION="${1:-deploy}"

if [[ -z "${OPENCLAW_BIN}" ]]; then
  echo "错误: 未找到 openclaw，请安装 CLI 或设置 OPENCLAW_BIN" >&2
  exit 1
fi

do_build() {
  cd "${PROJECT_ROOT}"
  npm install
  npm run build
}

do_install() {
  local plugin_id
  plugin_id="$(cd "${PROJECT_ROOT}" && node -p "JSON.parse(require('node:fs').readFileSync('openclaw.plugin.json','utf8')).id" 2>/dev/null)" || true
  plugin_id="${plugin_id:-global-task-system}"

  # 复制安装会在 ~/.openclaw/extensions/<id> 落盘；默认 --link 预检仍要求该目录不存在。
  # 先 uninstall 再删残留，避免 “plugin already exists” 与误导性的 hook pack 报错。
  if [[ "${SKIP_PLUGIN_CLEAN:-}" != "1" ]]; then
    local ext_root="${OPENCLAW_STATE_DIR:-${HOME}/.openclaw}/extensions"
    local ext_target="${ext_root}/${plugin_id}"
    if [[ -e "${ext_target}" ]]; then
      echo "清理既有插件安装: ${plugin_id}" >&2
      "${OPENCLAW_BIN}" plugins uninstall "${plugin_id}" --force || true
      if [[ -e "${ext_target}" ]]; then
        echo "移除残留扩展目录: ${ext_target}" >&2
        rm -rf "${ext_target}"
      fi
    fi
  fi

  local link_flag=()
  if [[ "${LINK}" == "1" ]]; then
    link_flag=(--link)
  fi
  "${OPENCLAW_BIN}" plugins install "${link_flag[@]}" "${PROJECT_ROOT}"
}

do_restart() {
  "${OPENCLAW_BIN}" gateway restart
}

case "${ACTION}" in
  deploy)
    do_build
    do_install
    if [[ "${SKIP_GATEWAY_RESTART:-}" != "1" ]]; then
      do_restart
    else
      echo "已跳过网关重启（SKIP_GATEWAY_RESTART=1）"
    fi
    ;;
  build) do_build ;;
  install) do_install ;;
  restart) do_restart ;;
  *)
    echo "未知子命令: ${ACTION}" >&2
    usage >&2
    exit 1
    ;;
esac

echo "完成: ${ACTION}"
