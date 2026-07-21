FROM node:24-slim

# системный git нужен рантайму: vault-синк спавнит его через execFile;
# ставится root'ом в /usr — доступен и под uid 1000 (USER node ниже)
RUN apt-get update \
    && apt-get install -y git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# в образе нет git-репозитория — husky из prepare-скрипта не нужен
ENV HUSKY=0

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build && npm prune --omit=dev

COPY migrations/ ./migrations/

# пользователь node (uid 1000) совпадает с типичным deploy-пользователем на VPS,
# которому принадлежат смонтированные instances/*/data и vault
RUN mkdir -p /data /vault && chown node:node /data /vault
USER node

# осмыслен только в webhook-режиме (в проде всегда так);
# в polling-режиме HTTP-сервера нет и статус будет unhealthy
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "dist/main.js"]
