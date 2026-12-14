# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# AES-256-GCM key for saved external MCP server tokens (>= 16 chars required).
export APP_MAILFLARE_MCP_ENCRYPTION_KEY="$(derive_entropy "${app_entropy_identifier}-mcp-encryption-key")"

# AES-256-GCM key for secret plugin settings stored in SQLite and backups.
export APP_MAILFLARE_PLUGIN_ENCRYPTION_KEY="$(derive_entropy "${app_entropy_identifier}-plugin-encryption-key")"

# Canonical HTTPS origin. APP_PROXY_PORT is assigned after exports.sh is
# sourced, so keep the manifest port as a fallback (change both together).
# Users can override APP_URL in the app's Environment settings (for example to
# a Cloudflare Tunnel or Tailscale HTTPS domain).
_mailflare_port="${APP_PROXY_PORT:-8794}"
_mailflare_host="${DEVICE_DOMAIN_NAME:-umbrel.local}"
export APP_MAILFLARE_URL="https://${_mailflare_host}:${_mailflare_port}"

unset _mailflare_port _mailflare_host
