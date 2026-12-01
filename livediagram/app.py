"""
Live Diagram – diagrama vivo de infraestrutura.

Rode com:
    pip install -r requirements.txt
    python app.py
e abra http://127.0.0.1:8000
"""
from __future__ import annotations

import asyncio
import json
import time
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
import uuid

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from checks import run_check

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
DATA_FILE = BASE_DIR / "diagram.json"
UPLOAD_DIR = STATIC_DIR / "uploads"
UPLOAD_DIR.mkdir(exist_ok=True)
MAX_UPLOAD = 15 * 1024 * 1024  # 15 MB
IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}
MIN_INTERVAL = 2  # segundos – intervalo mínimo entre testes da mesma conexão


# --------------------------------------------------------------------------- #
# Estado em memória
# --------------------------------------------------------------------------- #
class State:
    def __init__(self) -> None:
        self.diagram: dict = {"nodes": [], "edges": []}
        self.results: dict[str, dict] = {}     # edge_id -> último resultado
        self.last_run: dict[str, float] = {}   # edge_id -> timestamp do último teste
        self.running: set[str] = set()         # testes em andamento
        self.signatures: dict[str, str] = {}   # edge_id -> config do teste (detecta mudanças)
        self.clients: set[WebSocket] = set()
        self.paused_until: float = 0.0          # monitoramento contínuo pausado (execução manual)

    @property
    def paused(self) -> bool:
        return time.time() < self.paused_until

    def load(self) -> None:
        if DATA_FILE.exists():
            try:
                self.diagram = json.loads(DATA_FILE.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                print("diagram.json inválido – iniciando vazio")

    def save(self) -> None:
        DATA_FILE.write_text(json.dumps(self.diagram, ensure_ascii=False, indent=2), encoding="utf-8")

    async def broadcast(self, message: dict) -> None:
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send_json(message)
            except Exception:  # noqa: BLE001
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


state = State()


# --------------------------------------------------------------------------- #
# Resolve o alvo do teste: usa o que foi configurado na conexão ou,
# se vazio, puxa IP/URL/porta do nó de destino.
# --------------------------------------------------------------------------- #
def build_check_config(edge: dict, nodes_by_id: dict[str, dict]) -> dict | None:
    check = dict((edge.get("data") or {}).get("check") or {})
    if not check.get("enabled") or check.get("type") in (None, "", "none"):
        return None

    target = (nodes_by_id.get(edge.get("target")) or {}).get("data") or {}
    host = check.get("host") or target.get("ip") or target.get("host") or target.get("hostname") or ""
    port = check.get("port") or target.get("port") or ""
    url = check.get("url") or ""
    health = (target.get("healthPath") or "").strip()
    if not url and "://" in health:          # endpoint de health já é uma URL completa
        url = health
    if not url and target.get("url"):
        url = target["url"].rstrip("/") + health
    if not url and host and check.get("type") == "http":
        url = f"http://{host}" + (f":{port}" if port else "") + health

    node_req = target.get("request") or {}
    check["request"] = merge_requests(node_req, check.get("request") or {})
    check["method"] = check.get("method") or node_req.get("method") or "GET"
    check.update(host=host, port=port, url=url)
    return check


def merge_requests(base: dict, override: dict) -> dict:
    """Junta a requisição configurada no nó (base) com a da conexão (override).
    Auth e body da conexão substituem os do nó; headers são somados (conexão vence)."""
    own_auth = (override.get("auth") or {}).get("type", "none") not in ("", "none")
    own_body = (override.get("bodyType") or "none") != "none"
    headers: dict[str, dict] = {}
    for h in (base.get("headers") or []) + (override.get("headers") or []):
        key = (h.get("key") or "").strip()
        if key:
            headers[key.lower()] = h
    body_src = override if own_body else base
    return {
        "auth": (override if own_auth else base).get("auth") or {"type": "none"},
        "headers": list(headers.values()),
        "bodyType": body_src.get("bodyType") or "none",
        "body": body_src.get("body") or "",
    }


async def execute_edge_check(edge_id: str, cfg: dict) -> dict:
    state.running.add(edge_id)
    try:
        result = await run_check(cfg)
    finally:
        state.running.discard(edge_id)
        state.last_run[edge_id] = time.time()
    state.results[edge_id] = result
    await state.broadcast({"type": "status", "edgeId": edge_id, "result": result})
    return result


async def monitor_loop() -> None:
    """Roda para sempre: a cada segundo vê quais conexões precisam ser testadas."""
    while True:
        if state.paused:                # execução manual em andamento → não roda testes contínuos
            await asyncio.sleep(1)
            continue
        try:
            nodes_by_id = {n["id"]: n for n in state.diagram.get("nodes", [])}
            edge_ids = set()
            for edge in state.diagram.get("edges", []):
                edge_id = edge["id"]
                edge_ids.add(edge_id)
                cfg = build_check_config(edge, nodes_by_id)
                if cfg is None or edge_id in state.running:
                    continue
                interval = max(MIN_INTERVAL, float(cfg.get("interval") or 10))
                if time.time() - state.last_run.get(edge_id, 0) >= interval:
                    asyncio.create_task(execute_edge_check(edge_id, cfg))
            # remove resultados de conexões apagadas
            for stale in set(state.results) - edge_ids:
                state.results.pop(stale, None)
                state.last_run.pop(stale, None)
        except Exception as exc:  # noqa: BLE001
            print("monitor_loop:", exc)
        await asyncio.sleep(1)


@asynccontextmanager
async def lifespan(_: FastAPI):
    state.load()
    task = asyncio.create_task(monitor_loop())
    yield
    task.cancel()


app = FastAPI(title="Live Diagram", lifespan=lifespan)


# --------------------------------------------------------------------------- #
# API
# --------------------------------------------------------------------------- #
@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/diagram")
async def get_diagram():
    return {**state.diagram, "results": state.results}


@app.put("/api/diagram")
async def put_diagram(diagram: dict):
    state.diagram = {"nodes": diagram.get("nodes", []), "edges": diagram.get("edges", []),
                     "viewport": diagram.get("viewport")}
    # se a configuração de teste de uma conexão mudou, testa de novo imediatamente
    for edge in state.diagram["edges"]:
        sig = json.dumps((edge.get("data") or {}).get("check"), sort_keys=True)
        if state.signatures.get(edge["id"]) != sig:
            state.signatures[edge["id"]] = sig
            state.last_run[edge["id"]] = 0
    state.save()
    return {"ok": True}


@app.post("/api/check")
async def check_now(payload: dict):
    """Testa uma conexão na hora (botão 'Testar agora')."""
    edge = payload.get("edge") or {}
    nodes_by_id = {n["id"]: n for n in payload.get("nodes", state.diagram.get("nodes", []))}
    data = edge.setdefault("data", {})
    data.setdefault("check", {})["enabled"] = True
    cfg = build_check_config(edge, nodes_by_id)
    if cfg is None:
        return {"status": "error", "label": "SEM TESTE", "detail": "Escolha um tipo de teste"}
    return await execute_edge_check(edge.get("id", "adhoc"), cfg)


@app.post("/api/upload")
async def upload_image(request: Request):
    """Recebe uma imagem (corpo bruto) e salva em static/uploads."""
    ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    ext = IMAGE_TYPES.get(ctype)
    if not ext:
        return JSONResponse({"error": "Formato não suportado (use PNG, JPG, GIF ou WEBP)"}, status_code=400)
    data = await request.body()
    if not data:
        return JSONResponse({"error": "Arquivo vazio"}, status_code=400)
    if len(data) > MAX_UPLOAD:
        return JSONResponse({"error": "Imagem maior que 15 MB"}, status_code=413)
    name = f"{uuid.uuid4().hex}{ext}"
    (UPLOAD_DIR / name).write_bytes(data)
    return {"url": f"/static/uploads/{name}"}


@app.post("/api/monitor")
async def set_monitor(payload: dict):
    """Pausa/retoma o monitoramento contínuo. A pausa expira sozinha após `ttl`
    segundos (o navegador renova enquanto a execução manual estiver aberta)."""
    if payload.get("paused"):
        ttl = min(max(float(payload.get("ttl") or 120), 10), 3600)
        state.paused_until = time.time() + ttl
    else:
        state.paused_until = 0.0
    await state.broadcast({"type": "monitor", "paused": state.paused})
    return {"paused": state.paused}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    state.clients.add(ws)
    await ws.send_json({"type": "snapshot", "results": state.results})
    try:
        while True:
            await ws.receive_text()  # mantém a conexão aberta (ping do cliente)
    except WebSocketDisconnect:
        pass
    finally:
        state.clients.discard(ws)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


if __name__ == "__main__":
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=False)
