.PHONY: help setup dev api web scoring seed test lint check up down clean eval

help:
	@echo "Beacon"
	@echo ""
	@echo "  make setup     install dependencies and prepare the database"
	@echo "  make up        run the whole stack in Docker, seeded"
	@echo "  make down      stop it"
	@echo ""
	@echo "  make api       run the API alone"
	@echo "  make web       run the frontend alone"
	@echo "  make scoring   run the Python scoring service alone"
	@echo ""
	@echo "  make check     typecheck, lint, format and every test suite"
	@echo "  make eval      replay recorded prompt evaluations"

setup:
	pnpm install
	cp -n .env.example .env || true
	pnpm db:deploy
	pnpm seed
	cd services/scoring && python3.14 -m venv .venv && .venv/bin/pip install -q -e ".[dev]"

dev:
	@echo "Run these in three terminals: make scoring, make api, make web"

api:
	pnpm --filter @beacon/api dev

web:
	pnpm --filter @beacon/web dev

scoring:
	cd services/scoring && .venv/bin/uvicorn beacon_scoring.app:app --reload --port 8000

seed:
	pnpm seed

test:
	pnpm test
	cd services/scoring && .venv/bin/pytest -q

lint:
	pnpm lint
	cd services/scoring && .venv/bin/ruff check .

# What CI runs. If this passes locally, CI passes.
check:
	pnpm typecheck
	pnpm lint
	pnpm format:check
	pnpm test
	cd services/scoring && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/pytest -q
	bash scripts/secret-scan.sh

eval:
	pnpm eval

up:
	docker compose up --build

down:
	docker compose down

clean:
	docker compose down -v
	rm -rf apps/*/dist packages/*/dist apps/api/beacon.db* .beacon-out
