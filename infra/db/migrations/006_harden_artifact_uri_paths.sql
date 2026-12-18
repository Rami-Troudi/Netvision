-- Catalog artifacts must use controlled S3 URIs with canonical object paths.
-- Reject dot path segments explicitly; they are ambiguous across S3 clients and
-- must never weaken the controlled-artifact namespace boundary.

ALTER TABLE catalog.artifact DROP CONSTRAINT IF EXISTS artifact_uri_check;

ALTER TABLE catalog.artifact ADD CONSTRAINT artifact_uri_check CHECK (
    (
        artifact_type = 'cog'
        AND
        uri ~ '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/[a-zA-Z0-9_-][a-zA-Z0-9._/-]*$'
        AND uri !~ '^s3://[^/]*\.\.'
        AND uri !~ '/[.][.]?(/|$)'
        AND uri !~ '^s3://[^/]+//'
    )
    OR (
        artifact_type = 'vector-table'
        AND uri ~ '^postgis://(stage1|stage2|stage4)/[a-z_]+$'
    )
);
