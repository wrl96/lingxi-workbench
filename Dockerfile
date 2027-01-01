# 灵犀工作台 · Dockerfile
# Node.js 应用，通过 Compose 网络连接 PostgreSQL
FROM node:24-alpine
WORKDIR /app

ENV HOST=0.0.0.0 PUBLIC_DIR=/app/public
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY LICENSE ./
COPY index.html ./public/
COPY css/*.css ./public/css/
COPY js/*.js ./public/js/
COPY js/schedule.js js/attachments.js js/agenda.js ./js/
COPY server/agent.js server/calendar.js server/db.js server/mail.js server/server.js \
     server/storage.js server/workflow.js server/schema.sql ./server/

RUN test ! -e server/data && test ! -e .env && test ! -e .git \
    && mkdir -p /app/server/data && chown node:node /app/server/data
VOLUME ["/app/server/data"]
USER node

EXPOSE 3000
CMD ["node", "server/server.js"]
