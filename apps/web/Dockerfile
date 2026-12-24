FROM node:22.22.1-bookworm-slim AS page
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile
COPY apps/web apps/web
RUN pnpm build

FROM nginx:1.29.4-alpine
# The map files: streets, areas, census, population, land use and relief (288 MB).
ARG MAP_DATA_URL=https://github.com/Rami-Troudi/Netvision/releases/download/map-data-v2/netvision-map.tar
ARG MAP_DATA_SHA256=10a301e16a0453106118943c07e173d42456d20e86f7e4d1dc2dd80ec7979bb9
RUN wget -q -O /tmp/map.tar "$MAP_DATA_URL" \
    && echo "$MAP_DATA_SHA256  /tmp/map.tar" | sha256sum -c - \
    && mkdir /usr/share/nginx/map && tar -xf /tmp/map.tar -C /usr/share/nginx/map && rm /tmp/map.tar \
    && gzip -9k /usr/share/nginx/map/*.json /usr/share/nginx/map/*.geojson
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=page /workspace/apps/web/dist /usr/share/nginx/html
EXPOSE 4173
HEALTHCHECK --interval=5s --timeout=3s --retries=12 CMD wget -q -O /dev/null http://127.0.0.1:4173/ || exit 1
