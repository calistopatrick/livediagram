"""
Agendador: calcula quando cada agendamento deve rodar.

Formato de um agendamento (salvo em schedules.json):
    {
      "id": "s-…", "name": "Envio diário", "enabled": true,
      "target": "flow" | "<id do nó>",       # fluxo inteiro ou só um nó
      "mode": "interval" | "daily" | "weekly",
      "every": 15, "unit": "min" | "h",       # mode = interval
      "time": "08:30",                        # mode = daily / weekly
      "days": [0, 1, 2, 3, 4],                # mode = weekly (0 = segunda … 6 = domingo)
    }
As execuções acontecem no servidor (python app.py), mesmo com o navegador fechado.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path

BASE_DIR = Path(__file__).parent
SCHEDULES_FILE = BASE_DIR / "schedules.json"
DAY_NAMES = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"]


def load() -> list[dict]:
    try:
        data = json.loads(SCHEDULES_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def save(items: list[dict]) -> None:
    tmp = SCHEDULES_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(SCHEDULES_FILE)


def _hm(value: str) -> tuple[int, int]:
    try:
        h, m = (value or "08:00").split(":")[:2]
        return max(0, min(23, int(h))), max(0, min(59, int(m)))
    except ValueError:
        return 8, 0


def next_run(s: dict, after: datetime) -> datetime | None:
    """Próximo horário (estritamente depois de `after`) em que o agendamento roda."""
    mode = s.get("mode") or "interval"
    if mode == "interval":
        try:
            every = float(s.get("every") or 0)
        except (TypeError, ValueError):
            every = 0
        minutes = every * (60 if s.get("unit") == "h" else 1)
        if minutes < 1:
            return None
        return after + timedelta(minutes=minutes)
    h, m = _hm(s.get("time"))
    days = set(range(7)) if mode == "daily" else {int(d) for d in (s.get("days") or []) if str(d).isdigit()}
    if not days:
        return None
    candidate = after.replace(hour=h, minute=m, second=0, microsecond=0)
    for _ in range(8):
        if candidate > after and candidate.weekday() in days:
            return candidate
        candidate = (candidate + timedelta(days=1)).replace(hour=h, minute=m)
    return None


def describe(s: dict) -> str:
    mode = s.get("mode") or "interval"
    if mode == "interval":
        unit = "hora(s)" if s.get("unit") == "h" else "minuto(s)"
        return f"a cada {s.get('every') or '?'} {unit}"
    when = s.get("time") or "08:00"
    if mode == "daily":
        return f"todo dia às {when}"
    days = sorted(int(d) for d in (s.get("days") or []) if str(d).isdigit())
    if days == [0, 1, 2, 3, 4]:
        return f"de segunda a sexta às {when}"
    return f"{', '.join(DAY_NAMES[d] for d in days) or 'nenhum dia'} às {when}"
