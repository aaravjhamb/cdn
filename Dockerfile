FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY src/ ./src/
# Includes src/public/admin.html (the admin GUI)

# Uploads are stored in a volume so they persist across deploys
RUN mkdir -p /app/uploads
VOLUME ["/app/uploads"]

EXPOSE 3000

CMD ["node", "src/index.js"]
