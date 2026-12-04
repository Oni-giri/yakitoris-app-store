# Sourced by Umbrel before rendering templates and starting Compose. It must not
# change shell options, exit, cd, or leave helper variables behind.

export APP_LANGFUSE_POSTGRES_PASSWORD="$(derive_entropy "${app_entropy_identifier}-postgres-password")"
export APP_LANGFUSE_CLICKHOUSE_PASSWORD="$(derive_entropy "${app_entropy_identifier}-clickhouse-password")"
export APP_LANGFUSE_REDIS_AUTH="$(derive_entropy "${app_entropy_identifier}-redis-auth")"
export APP_LANGFUSE_MINIO_PASSWORD="$(derive_entropy "${app_entropy_identifier}-minio-password")"
export APP_LANGFUSE_NEXTAUTH_SECRET="$(derive_entropy "${app_entropy_identifier}-nextauth-secret")"
export APP_LANGFUSE_SALT="$(derive_entropy "${app_entropy_identifier}-salt")"
# Langfuse requires ENCRYPTION_KEY to be a 256-bit key as 64 hex characters,
# which matches derive_entropy's native output.
export APP_LANGFUSE_ENCRYPTION_KEY="$(derive_entropy "${app_entropy_identifier}-encryption-key")"

# APP_PROXY_PORT is assigned after this file is sourced: keep the manifest port
# (8776) as the fallback.
_langfuse_port="${APP_PROXY_PORT:-8776}"
_langfuse_host="${DEVICE_DOMAIN_NAME:-umbrel.local}"
export APP_LANGFUSE_URL="https://${_langfuse_host}:${_langfuse_port}"

unset _langfuse_port _langfuse_host
