"""Admin commands.

    uv run python -m backend.cli.manage create-user stefan_dimitrov --admin
    uv run python -m backend.cli.manage create-user radulable
    uv run python -m backend.cli.manage set-password radulable
    uv run python -m backend.cli.manage list-users
"""
import argparse
import getpass
import sys
from datetime import datetime, timezone

import secrets
from sqlmodel import Session, select

from backend.services.auth import MIN_PASSWORD_LENGTH, hash_password
from backend.db.session import engine
from backend.db.models import Player, User


def ask_password() -> str:
    while True:
        first = getpass.getpass("Password: ")
        if len(first) < MIN_PASSWORD_LENGTH:
            print(f"At least {MIN_PASSWORD_LENGTH} characters, please.")
            continue
        if first != getpass.getpass("Repeat password: "):
            print("Passwords do not match.")
            continue
        return first


def create_user(username: str, player: str | None, admin: bool) -> None:
    username = username.strip().lower()
    player = (player or username).strip().lower()
    with Session(engine) as session:
        if session.exec(select(User).where(User.username == username)).first():
            sys.exit(f"User '{username}' already exists - use set-password instead.")
        if session.get(Player, player) is None:
            sys.exit(f"No tracked player '{player}'. Known: "
                     + ", ".join(p.username for p in session.exec(select(Player)).all()))
        user = User(
            username=username,
            password_hash=hash_password(ask_password()),
            player_username=player,
            is_admin=admin,
            created_at=datetime.now(timezone.utc),
        )
        session.add(user)
        session.commit()
        print(f"Created user '{username}' (profile {player}{', admin' if admin else ''}).")


def set_password(username: str) -> None:
    with Session(engine) as session:
        user = session.exec(select(User).where(User.username == username.strip().lower())).first()
        if user is None:
            sys.exit(f"No user '{username}'.")
        user.password_hash = hash_password(ask_password())
        session.add(user)
        session.commit()
        print(f"Password updated for '{user.username}'.")


def list_users() -> None:
    with Session(engine) as session:
        for u in session.exec(select(User).order_by(User.username)).all():
            print(f"{u.id:>3}  {u.username:<20} profile={u.player_username or '-':<20} {'admin' if u.is_admin else ''}")


def main() -> None:
    parser = argparse.ArgumentParser(prog="backend.cli.manage")
    sub = parser.add_subparsers(dest="command", required=True)

    create = sub.add_parser("create-user")
    create.add_argument("username")
    create.add_argument("--player", help="chess.com profile (default: same as username)")
    create.add_argument("--admin", action="store_true")

    password = sub.add_parser("set-password")
    password.add_argument("username")
    reset = sub.add_parser("reset-password")
    reset.add_argument("username")
    sub.add_parser("list-users")

    args = parser.parse_args()
    if args.command == "create-user":
        create_user(args.username, args.player, args.admin)
    elif args.command == "set-password":
        set_password(args.username)
    elif args.command == "reset-password":
        reset_password(args.username)
    else:
        list_users()


def reset_password(username: str) -> None:
    with Session(engine) as session:
        user = session.exec(select(User).where(User.username == username.strip().lower())).first()
        if user is None:
            sys.exit(f"No user '{username}'.")
        temporary = secrets.token_urlsafe(9)          # e.g. "q3Zk-8vLwT1m"
        user.password_hash = hash_password(temporary)
        session.add(user)
        session.commit()
        print(f"Temporary password for '{user.username}': {temporary}")
        print("Send it privately and ask them to change it after logging in.")

# uv run python -m backend.cli.manage reset-password radulable

if __name__ == "__main__":
    main()