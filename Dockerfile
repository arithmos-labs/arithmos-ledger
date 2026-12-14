FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG REOWN_PROJECT_ID=""
ARG VITE_MARKETS_BRIDGE_ONLY=true
ENV PORT=4173 BASE_PATH=/ REOWN_PROJECT_ID=$REOWN_PROJECT_ID VITE_MARKETS_BRIDGE_ONLY=$VITE_MARKETS_BRIDGE_ONLY
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=8080 ARITHMOS_MARKETS_BRIDGE_ONLY=true
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/public ./public
COPY package.json server.mjs ./
COPY server ./server
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
