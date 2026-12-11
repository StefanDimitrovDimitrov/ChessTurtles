# Database

PostgreSQL running in Docker. The schema is managed with Alembic; the migration files
live in `migrations/versions/` and `alembic.ini` (in the project root) points here.

## Start PostgreSQL

```powershell
docker run -d --name chess-review-db `
  -e POSTGRES_USER=chess -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=chess_review `
  -p 5432:5432 -v chess_review_pgdata:/var/lib/postgresql/data `
  --restart unless-stopped postgres:16
```

Use the same user, password and database name in `DATABASE_URL` in `.env`.

## Migrations (run from the project root)

```powershell
uv run alembic upgrade head          # apply all migrations
uv run alembic current               # show the current revision
uv run alembic revision -m "change"  # new empty migration
```

## Backup / restore

```powershell
docker exec chess-review-db pg_dump -U chess chess_review > backup.sql
Get-Content backup.sql | docker exec -i chess-review-db psql -U chess chess_review
```

Backups are git-ignored – keep them out of the repository.
