FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node server server
COPY --chown=node:node shared shared
USER node
EXPOSE 3000
CMD ["node", "server/main.ts"]
