"""
Quadros (boards): cada quadro é um diagrama separado, como no Miro.

  boards/index.json      → lista dos quadros (nome, dono, datas, favoritos…)
  boards/<id>.json       → nós, conexões e posição da tela de cada quadro

Na primeira execução o antigo diagram.json vira o quadro "Meu primeiro quadro"
(o arquivo original é mantido como backup) e os agendamentos do schedules.json
viram nós de Agendador dentro dele.
"""
from __future__ import annotations

import json
import secrets
import time
from pathlib import Path

BASE_DIR = Path(__file__).parent
BOARDS_DIR = BASE_DIR / "boards"
INDEX_FILE = BOARDS_DIR / "index.json"
OLD_DIAGRAM = BASE_DIR / "diagram.json"
OLD_SCHEDULES = BASE_DIR / "schedules.json"

ICON_COLORS = ["#4f46e5", "#0ea5e9", "#16a34a", "#f97316", "#db2777", "#7c3aed", "#0d9488", "#ca8a04"]


def new_id(prefix: str = "b") -> str:
    return f"{prefix}-{secrets.token_hex(6)}"


def _write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _read(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def load_all() -> tuple[dict, dict]:
    """Devolve (index, diagramas). Faz a migração do diagram.json na primeira vez."""
    BOARDS_DIR.mkdir(exist_ok=True)
    index: dict = _read(INDEX_FILE, {})
    if not index:
        index = _migrate()
    diagrams = {}
    for bid in list(index):
        d = _read(BOARDS_DIR / f"{bid}.json", None)
        if d is None:
            d = {"nodes": [], "edges": [], "viewport": None}
        diagrams[bid] = d
    return index, diagrams


def _migrate() -> dict:
    old = _read(OLD_DIAGRAM, None)
    if not old or not (old.get("nodes") or old.get("edges")):
        _write(INDEX_FILE, {})
        return {}
    nodes = list(old.get("nodes") or [])
    # agendamentos antigos (schedules.json) → nós de Agendador no quadro
    xs = [((n.get("position") or {}).get("x") or 0) for n in nodes] or [0]
    ys = [((n.get("position") or {}).get("y") or 0) for n in nodes] or [0]
    for i, s in enumerate(_read(OLD_SCHEDULES, []) or []):
        nodes.append({
            "id": new_id("n"), "type": "device",
            "position": {"x": min(xs) - 320, "y": min(ys) + i * 110},
            "data": {"kind": "schedule", "label": s.get("name") or "Agendador", "enabled": bool(s.get("enabled")),
                     "mode": s.get("mode") or "daily", "every": s.get("every") or 15, "unit": s.get("unit") or "min",
                     "time": s.get("time") or "08:00", "days": s.get("days") or [0, 1, 2, 3, 4], "target": "flow"},
        })
    bid = new_id()
    now = time.time()
    _write(BOARDS_DIR / f"{bid}.json", {"nodes": nodes, "edges": old.get("edges") or [], "viewport": old.get("viewport")})
    index = {bid: {"id": bid, "name": "Meu primeiro quadro", "owner": "", "created": now, "updated": now,
                   "updatedBy": "", "color": ICON_COLORS[0], "starred": [], "opened": {}}}
    _write(INDEX_FILE, index)
    print(f"[quadros] diagram.json migrado para o quadro '{index[bid]['name']}' ({bid})")
    return index


def save_index(index: dict) -> None:
    _write(INDEX_FILE, index)


def save_diagram(bid: str, diagram: dict) -> None:
    _write(BOARDS_DIR / f"{bid}.json", diagram)


def delete_files(bid: str) -> None:
    try:
        (BOARDS_DIR / f"{bid}.json").unlink()
    except OSError:
        pass


# --------------------------------------------------------------------------- #
# Modelos para "Começar algo novo"
# --------------------------------------------------------------------------- #
def _n(kind: str, label: str, x: int, y: int, **data) -> dict:
    return {"id": new_id("n"), "type": "device", "position": {"x": x, "y": y}, "data": {"kind": kind, "label": label, **data}}


def _e(a: dict, b: dict, check: str = "none", sh: str = "right", th: str = "left", **extra) -> dict:
    return {"id": new_id("e"), "type": "status", "source": a["id"], "target": b["id"], "sourceHandle": sh, "targetHandle": th,
            "data": {"label": "", "check": {"enabled": False, "type": check, "interval": 60, "timeout": 5, **extra}}}


def template(name: str) -> dict:
    if name == "monitor":
        pc = _n("machine", "Meu computador", 0, 140, os="Windows 11")
        api = _n("api", "API de produção", 360, 40, url="https://api.empresa.com", healthPath="/health")
        db = _n("database", "Banco PostgreSQL", 360, 240, engine="PostgreSQL", host="localhost", port=5432)
        return {"nodes": [pc, api, db], "edges": [_e(pc, api, "curl", enabled=True), _e(pc, db, "tcp", enabled=True)]}
    if name == "token":
        auth = _n("api", "API - Autenticação", 0, 60, url="https://api.empresa.com/login",
                  request={"method": "POST", "bodyType": "json", "body": '{\n  "username": "usuario",\n  "password": "{{env.API_SENHA}}"\n}'})
        send = _n("api", "API - Envio de Mensagem", 380, 60, url="https://api.empresa.com/mensagens",
                  request={"method": "POST", "bodyType": "json", "body": '{\n  "para": "5511999999999",\n  "texto": "Olá!"\n}',
                           "auth": {"type": "bearer", "tokenFrom": {"mode": "node", "node": "", "var": "token"}}})
        send["data"]["request"]["auth"]["tokenFrom"]["node"] = auth["id"]
        return {"nodes": [auth, send], "edges": [_e(auth, send, "curl")]}
    if name == "schedule":
        sch = _n("schedule", "Todo dia às 08:00", 0, 80, enabled=False, mode="weekly", time="08:00", days=[0, 1, 2, 3, 4], target="downstream")
        db = _n("database", "PostgreSQL", 340, 80, engine="PostgreSQL", host="localhost", port=5432, dbName="postgres",
                dbUser="postgres", query="SELECT now() AS agora;")
        py = _n("language", "Exportar resultado", 680, 80, language="Python",
                code='linhas = ctx.get("rows", [])\nprint(len(linhas), "linha(s) recebida(s)")\noutput = {"total": len(linhas)}')
        return {"nodes": [sch, db, py], "edges": [_e(sch, db), _e(db, py)]}
    if name == "webhook":
        hook = _n("webhook", "Webhook de entrada", 0, 80, hookToken=secrets.token_urlsafe(18), onReceive="downstream")
        py = _n("language", "Processar dados", 360, 80, language="Python",
                code='print("recebido:", ctx.get("body"))\noutput = {"ok": True}')
        return {"nodes": [hook, py], "edges": [_e(hook, py)]}
    return {"nodes": [], "edges": []}
