ALTER TABLE catalog.artifact DROP CONSTRAINT IF EXISTS artifact_uri_check;

ALTER TABLE catalog.artifact ADD CONSTRAINT artifact_uri_check CHECK (
    (
        uri ~ '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/[a-zA-Z0-9_-][a-zA-Z0-9._/-]*$'
        AND uri !~ '/\.\.?(/|$)'
        AND uri !~ 's3://[^/]*\.\.'
        AND uri !~ '//+$'
    )
    OR uri ~ '^postgis://stage1/[a-z_]+$'
);
