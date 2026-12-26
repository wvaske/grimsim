# grimsim as a server with accounts. No game data is in the image: mount your own copy of the
# game's database/ and resources/ folders and point GD_GAME at it.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY web ./web
COPY src ./src
RUN npx vite build

FROM node:26-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4777 \
    GRIMSIM_MULTIUSER=1 \
    GRIMSIM_DATA=/data \
    GRIMSIM_CONFIG=/data/grimsim.config.json \
    GD_GAME=/game
WORKDIR /app
# the server is plain TypeScript run by Node, and uses nothing outside Node itself
COPY package.json ./
COPY src ./src
# the sync program and its installers, handed out by the Sync program page
COPY tools/sync ./tools/sync
COPY --from=build /app/dist ./dist
# a new volume takes this folder's owner, so the server can write to it
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4777
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:4777/api/auth/me').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "src/server/main.ts"]
