FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src src
COPY sdk sdk
COPY admin admin
RUN mkdir data && chown node:node data
USER node
VOLUME /app/data
EXPOSE 8080 8081
HEALTHCHECK CMD wget -qO- "http://127.0.0.1:${PORT:-8080}/health" || exit 1
CMD ["node", "src/server.js"]
