FROM node:22-alpine AS build
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/tsconfig.json ./packages/protocol/
COPY packages/relay/package.json packages/relay/tsconfig.json ./packages/relay/
COPY packages/mcp-server/package.json ./packages/mcp-server/

RUN npm install --no-audit --no-fund

COPY packages/protocol/src ./packages/protocol/src
COPY packages/relay/src ./packages/relay/src

RUN npm run build -w @aichat-handshake/protocol && npm run build -w @aichat-handshake/relay

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/protocol/package.json ./packages/protocol/
COPY --from=build /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=build /app/packages/relay/package.json ./packages/relay/
COPY --from=build /app/packages/relay/dist ./packages/relay/dist

EXPOSE 8787
CMD ["node", "packages/relay/dist/node-server.js"]
