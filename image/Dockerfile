# Synapse as ESS ships it, plus synapse-s3-storage-provider, so media goes to
# the bucket matrix-media on https://s3.lan.buunk.org (ESS Community has no S3
# media of its own). Build from the repo root:
#   docker build -f image/Dockerfile image
# CI (.github/workflows/image.yml) publishes it as
# ghcr.io/jurrebuunk/hgd1-matrix:$(cat image/VERSION). Bump the base together
# with the chart's Synapse version, see README.md.
FROM oci.element.io/synapse:v1.166.0@sha256:2cdc84f1de4687af89e4b7b1fe7b5f93e0ee7913243b63f79b05319cb6a8f525

# boto3 comes with it; psycopg2 and Twisted are already in the image.
RUN pip install --no-cache-dir synapse-s3-storage-provider==1.7.0 \
 && python -c "import s3_storage_provider, boto3"
