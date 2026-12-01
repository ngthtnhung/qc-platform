# QC Platform

Nền tảng nội bộ cho QC Haraworks: tra cứu trích dẫn nguyên văn từ tài liệu BA/Figma/Task Function/wiki, tra cứu bug, phân tích bug có AI hỗ trợ, và chạy tác vụ Playwright trên Staging. **Mọi thứ AI tạo ra (tài liệu, code, đề xuất) chỉ có hiệu lực sau khi một QC duyệt.**

## Cấu trúc mã nguồn

```
apps/
  api/            FastAPI + SQLAlchemy + Alembic (modular monolith: platform, knowledge, sources, bugs, automation, flows, ai, integrations, files)
  frontend/       Next.js (TypeScript), giao diện cho QC
  runner-agent/   Runner chạy script Playwright (Host hoặc Docker) và Flow Recorder
infra/compose/    Docker Compose: postgres (pgvector), redis, migrate, api, worker, beat, web (+ runner-docker, proxy, minio theo profile)
scripts/          init-env.ps1 (tạo .env), runner/ (khởi động Host Runner trên Windows)
tools/legacy-migration/   Công cụ dùng một lần: chuyển tài khoản/mật khẩu từ bản Node cũ (giải mã DPAPI)
docs/
  modernization/  Kiến trúc, mô hình duyệt, bảo mật, trạng thái triển khai
  operations/     Hướng dẫn vận hành
.github/          CI (api, api-postgres, frontend, runner-agent, secrets-scan, compose-config)
```

## Chạy bằng Docker

```powershell
./scripts/init-env.ps1
docker compose -f infra/compose/compose.yaml --env-file .env up -d --build
docker compose -f infra/compose/compose.yaml --env-file .env exec api python -m app.cli bootstrap --username <tên> --display-name "<Tên>"
```

Giao diện: http://localhost:3000. Chi tiết và cách chạy không cần Docker: `docs/modernization/IMPLEMENTATION_STATUS.md`.

## Kiểm thử

```powershell
cd apps/api;          python -m pytest ; ruff check app tests
cd apps/frontend;     npm test ; npm run build
cd apps/runner-agent; npm test ; npx tsc --noEmit
node --test tools/legacy-migration/migrate-accounts.test.js
```

## Quy trình đóng góp

1. Tạo nhánh từ `main` (`feature/<việc>` hoặc `fix/<việc>`), commit nhỏ, mô tả rõ.
2. Chạy bộ kiểm thử ở trên; CI phải xanh.
3. Pull Request cần một QC khác xem trước khi gộp vào `main`.
4. Không commit `.env`, `secrets/`, token, cookie hay mật khẩu (CI có quét bí mật).
