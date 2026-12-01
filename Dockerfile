ARG NODE_VERSION=24.22.1

FROM node:${NODE_VERSION}-alpine AS builder

WORKDIR /usr/src/app

RUN apk upgrade --no-cache

RUN --mount=type=bind,source=package.json,target=package.json \
    --mount=type=bind,source=package-lock.json,target=package-lock.json \
    --mount=type=cache,target=/root/.npm \
    npm ci

COPY . .

RUN npm run build

FROM node:${NODE_VERSION}-alpine

RUN apk upgrade --no-cache

USER node
WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /usr/src/app/dist ./dist

CMD ["node", "dist/index.js"]