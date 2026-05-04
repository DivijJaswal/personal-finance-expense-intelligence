FROM node:22-slim

WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile

COPY . .
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4200
EXPOSE 4200

CMD ["yarn", "start"]
