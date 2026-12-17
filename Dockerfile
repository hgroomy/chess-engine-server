FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY engine.js ./engine.js
COPY engine-esm.js ./engine-esm.js
COPY server.js ./server.js
EXPOSE 10000
CMD ["npm", "start"]
