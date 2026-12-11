import os

from dotenv import load_dotenv

load_dotenv()

DATABASE_URL=os.environ["DATABASE_URL"]
CHESS_USERNAME = os.environ["CHESS_USERNAME"]
STOCKFISH_PATH = os.environ["STOCKFISH_PATH"]
POLL_INTERVAL_SECONDS = int(os.getenv("POLL_INTERVAL_SECONDS", "300"))
ENGINE_THREADS = int(os.getenv("ENGINE_THREADS", str(max(1, (os.cpu_count() or 2) // 2))))
EVAL_DEPTH = int(os.getenv("EVAL_DEPTH", "16"))
EVAL_MAX_TIME = float(os.getenv("EVAL_MAX_TIME", "1.0"))  # seconds per request
QUICK_DEPTH = int(os.getenv("QUICK_DEPTH", "12"))
# game analysis: max seconds per position (safety net - a normal position reaches the depth far sooner)
ANALYSIS_MAX_TIME = float(os.getenv("ANALYSIS_MAX_TIME", "15"))
# games that ended within this many hours get the automatic deep pass (older ones: quick pass only)
RECENT_HOURS = float(os.getenv("RECENT_HOURS", "24"))
SECRET_KEY = os.environ["SECRET_KEY"]

QUICK_ONLY_TIME_CLASSES = {
    tc.strip() for tc in os.getenv("QUICK_ONLY_TIME_CLASSES", "bullet").split(",") if tc.strip()
}


USERSCRIPT_TOKEN = os.getenv("USERSCRIPT_TOKEN", "")
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "0") == "1"