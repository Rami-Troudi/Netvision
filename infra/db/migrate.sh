#!/usr/bin/env sh
set -eu

migrations_dir="${MIGRATIONS_DIR:-/migrations}"
: "${S3_BUCKET:?S3_BUCKET is required}"

command -v sha256sum >/dev/null 2>&1 || {
  echo "migration checksum tool unavailable: sha256sum" >&2
  exit 1
}

attempt=0
until psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c 'SELECT 1' >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  test "$attempt" -lt 30 || { echo "database unavailable for migrations" >&2; exit 1; }
  sleep 1
done

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    migration_id text PRIMARY KEY,
    checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
    applied_at timestamptz NOT NULL DEFAULT now()
);
SQL

for migration in "$migrations_dir"/*.sql; do
  test -f "$migration" || { echo "no SQL migrations found in $migrations_dir" >&2; exit 1; }
  migration_id="$(basename "$migration")"
  case "$migration_id" in
    *[!0-9A-Za-z_.-]*) echo "invalid migration filename: $migration_id" >&2; exit 1 ;;
  esac
  checksum="$(sha256sum "$migration" | awk '{print $1}')"
  recorded="$(psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 \
    -c "SELECT checksum_sha256 FROM public.schema_migrations WHERE migration_id = '$migration_id'")"
  if test -n "$recorded"; then
    test "$recorded" = "$checksum" || {
      echo "migration checksum mismatch: $migration_id" >&2
      exit 1
    }
    echo "already applied: $migration_id"
    continue
  fi

  echo "applying: $migration_id"
  {
    echo "BEGIN;"
    cat "$migration"
    printf "\nINSERT INTO public.schema_migrations (migration_id, checksum_sha256) VALUES ('%s', '%s');\n" \
      "$migration_id" "$checksum"
    echo "COMMIT;"
  } | psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v s3_bucket="$S3_BUCKET"
done
