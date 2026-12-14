# Marginproof — Docker 원클릭 실행용 이미지
#   docker compose up  →  http://localhost:3000 (가상 데모 데이터, seed=42)
# 정직 표기: 데모 SQLite를 이미지에 포함한다. 실데이터(내 워크스페이스)는
# 컨테이너 볼륨(.data)에 저장된다. 공개 주소에는 ADMIN_PASSWORD 환경 변수로
# 관리자 인증을 켜세요(README 「관리자 인증」).
FROM node:20-bookworm-slim AS base
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
WORKDIR /app

# 네이티브 모듈(better-sqlite3) 빌드 도구
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/demo-data/package.json packages/demo-data/
COPY packages/demo-proxy/package.json packages/demo-proxy/
COPY packages/pr-bot/package.json packages/pr-bot/
COPY packages/sdk/package.json packages/sdk/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile

COPY . .
# pnpm build = 데모 DB 생성(.data/marginproof.db) + next build
RUN pnpm build

ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "start"]
