from datetime import datetime, timezone

from sqlmodel import Session

from backend.db.models import AppSettings


def get_or_create_settings(session: Session) -> AppSettings:
    settings = session.get(AppSettings, 1)
    if settings is None:
        local_midnight = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
        settings = AppSettings(id=1, import_since=local_midnight.astimezone(timezone.utc))
        session.add(settings)
        session.commit()
        session.refresh(settings)
    return settings