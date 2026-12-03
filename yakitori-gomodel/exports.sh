# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# Encrypts dashboard-managed provider keys, MCP headers, and guardrail secrets at rest.
export APP_GOMODEL_ENCRYPTION_KEY="$(derive_entropy "${app_entropy_identifier}-encryption-key")"
export APP_GOMODEL_VALKEY_PASSWORD="$(derive_entropy "${app_entropy_identifier}-valkey-password")"
