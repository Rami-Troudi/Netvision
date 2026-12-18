#!/bin/sh
set -eu

envsubst '${ARCGIS_ACCESS_TOKEN}' < /etc/nginx/nginx.conf.template > /etc/nginx/conf.d/default.conf
