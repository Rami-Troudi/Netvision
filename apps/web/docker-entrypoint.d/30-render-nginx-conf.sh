#!/bin/sh
set -eu

envsubst '${ARCGIS_ACCESS_TOKEN} ${BASEMAP_CSP_ORIGIN}' < /etc/nginx/nginx.conf.template > /etc/nginx/conf.d/default.conf
