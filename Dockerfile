FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY web ./web
COPY data ./data
ENV NODE_ENV=production
EXPOSE 3000
USER node
CMD ["npm", "start"]
