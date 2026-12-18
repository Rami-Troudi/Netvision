FROM node:22.22.1-bookworm-slim AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile --filter @smart-capex/web...
COPY apps/web apps/web
RUN pnpm --filter @smart-capex/web build

FROM nginx:1.29.4-alpine
ENV NGINX_ENVSUBST_OUTPUT_DIR=/usr/share/nginx/html
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
COPY apps/web/config.template.js /etc/nginx/templates/config.js.template
COPY apps/web/nginx.conf.template /etc/nginx/nginx.conf.template
COPY apps/web/nginx-cache.conf /etc/nginx/conf.d/00-cache.conf
COPY apps/web/docker-entrypoint.d/30-render-nginx-conf.sh /docker-entrypoint.d/30-render-nginx-conf.sh
RUN chmod +x /docker-entrypoint.d/30-render-nginx-conf.sh
EXPOSE 4173
HEALTHCHECK --interval=5s --timeout=3s --retries=12 CMD wget -q -O /dev/null http://127.0.0.1:4173/ || exit 1
