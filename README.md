# Chess Review

Automatic review of chess.com games, right after they finish. A Tampermonkey userscript
notices the game-over event and tells the server; the server downloads the game, runs
Stockfish on every move, classifies the moves (Brilliant … Blunder), detects tactics, and
shows everything in a chess.com-style review page. It also has studies, a playground
board and statistics for a small group of players.

## Project layout

```
chess_review/
├── backend/                 FastAPI server (Python)
│   ├── main.py              app entry point: pages, API routes, startup
│   ├── config.py            settings read from .env
│   ├── db/                  database connection (session.py) and tables (models.py)
│   ├── engine/              Stockfish analysis, move classification, tactics, opening book
│   ├── jobs/                background work: chess.com poller, download, analysis queue
│   ├── services/            features used by the API: stats, studies, players, auth, settings
│   └── cli/                 command-line tools (user admin, "why brilliant" diagnostics)
├── frontend/                static pages served at /static (HTML, js/, css/, sounds/)
├── database/
│   └── migrations/          Alembic migrations (schema history)
├── scripts/                 start/stop desktop shortcut (toggle-server.ps1, icon)
├── userscript/              Tampermonkey script that reports finished games
├── data/                    downloaded at runtime (opening tables) – not in git
├── alembic.ini              Alembic config (points to database/migrations)
├── pyproject.toml / uv.lock Python dependencies (managed with uv)
└── .env.example             template for your local .env
```

## Setup

1. Install [uv](https://docs.astral.sh/uv/), Docker and [Stockfish](https://stockfishchess.org/download/).
2. Start PostgreSQL (see `database/README.md`).
3. Copy `.env.example` to `.env` and fill in the values.
4. Install dependencies and create the tables:

   ```powershell
   uv sync
   uv run alembic upgrade head
   ```

5. Create the first user:

   ```powershell
   uv run python -m backend.cli.manage create-user your_name --admin
   ```

6. Run the server:

   ```powershell
   uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000
   ```

   Open http://localhost:8000.

   Or double-click `start-server.bat`. For a desktop icon that starts the server on the
   first click and stops it on the next, run `scripts/create-desktop-shortcut.bat` once.

## Useful commands

| What | Command |
|---|---|
| Apply new migrations | `uv run alembic upgrade head` |
| Create a migration | `uv run alembic revision -m "describe change"` |
| Add a user | `uv run python -m backend.cli.manage create-user <name>` |
| Reset a password | `uv run python -m backend.cli.manage reset-password <name>` |
| List users | `uv run python -m backend.cli.manage list-users` |
| Why is / isn't a move Brilliant | `uv run python -m backend.cli.why_brilliant <game_id> <SAN>` |
| Analyse one game from the CLI | `uv run python -m backend.engine.analyzer <game_id> [depth]` |

## Notes

- Python changes need a server restart; files in `frontend/` don't (hard-refresh the browser).
- Script and style URLs carry `?v=N`; bump it when you change a file so browsers reload it.
