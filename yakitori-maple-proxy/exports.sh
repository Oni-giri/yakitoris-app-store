# Sourced by Umbrel (set -euo pipefail) before rendering templates and starting
# Compose. It must not change shell options, exit, cd, or leave helpers behind.
# Each secret has its own derivation label; never change a label after release.

# Maple Proxy wants MAPLE_CACHE_NAMESPACE_ROOT as padded base64 of 32 bytes, kept
# stable across restarts so Tinfoil provider-cache entries stay reusable.
_maple_proxy_hex="$(derive_entropy "${app_entropy_identifier}-cache-namespace-root")"
export APP_MAPLE_PROXY_CACHE_NAMESPACE_ROOT="$(printf "$(printf '%s' "${_maple_proxy_hex}" | cut -c1-64 | sed 's/../\\x&/g')" | base64 | tr -d '\n')"

unset _maple_proxy_hex
