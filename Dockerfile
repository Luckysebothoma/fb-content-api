# PATCH-MARK:phase2-dockerfile:v1
FROM node:20-alpine

WORKDIR /app

ARG APP_VERSION=unknown
ARG GIT_COMMIT=unknown
ENV APP_VERSION=${APP_VERSION} \
    GIT_COMMIT=${GIT_COMMIT} \
    NODE_ENV=production

# su-exec lets the entrypoint fix ownership of mounted volumes (e.g. the
# Swarm-mounted /app/inbox) as root, then drop to the unprivileged user
# before exec'ing node — a mounted named volume is root-owned by default
# and a static non-root USER alone can't write to it.
RUN apk add --no-cache su-exec

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .

RUN addgroup -g 1001 app \
 && adduser -D -u 1001 -G app app \
 && mkdir -p /app/inbox/processed /app/inbox/failed \
 && chown -R app:app /app

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 4500

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:4500/health',r=>{process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "src/server.js"]

