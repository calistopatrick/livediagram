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
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
import uuid

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from checks import _result, build_curl, run_check
from runner import run_postgres, run_python
from variables import env_value, extract_from_http, mask, render, split_name, template_names

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
DATA_FILE = BASE_DIR / "diagram.json"
UPLOAD_DIR = STATIC_DIR / "uploads"
UPLOAD_DIR.mkdir(exist_ok=True)
MAX_UPLOAD = 15 * 1024 * 1024  # 15 MB
IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}
MIN_INTERVAL = 2  # segundos – intervalo mínimo entre testes da mesma conexão
VARS_TTL = 300    # segundos – por quanto tempo um token/variável obtido é reutilizado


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
        # variáveis produzidas pelos nós (token do login, output do Python, linha da query).
        # Ficam só em memória – nunca são gravadas no diagram.json.
        self.node_vars: dict[str, dict] = {}    # node_id -> {"vars": {...}, "at": timestamp}
        self.node_results: dict[str, dict] = {} # node_id -> último resultado de execução (Python/SQL)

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
# Tipos de nó
# --------------------------------------------------------------------------- #
HTTP_KINDS = {"api", "service", "web", "function"}


def ndata(node: dict | None) -> dict:
    return (node or {}).get("data") or {}


def is_python(node: dict | None) -> bool:
    d = ndata(node)
    return d.get("kind") in ("language", "script") and (d.get("language") or "").strip().lower().startswith("python")


def is_postgres(node: dict | None) -> bool:
    d = ndata(node)
    return d.get("kind") == "database" and (d.get("engine") or "").lower() in ("postgresql", "postgres")


def is_runnable(node: dict | None) -> bool:
    return is_python(node) or is_postgres(node)


def node_label(node: dict | None) -> str:
    return ndata(node).get("label") or (node or {}).get("id") or "?"


class Ctx:
    """Contexto de uma execução: nós/conexões do diagrama + proteção contra recursão."""

    def __init__(self, nodes: list | dict, edges: list) -> None:
        self.nodes = nodes if isinstance(nodes, dict) else {n["id"]: n for n in nodes}
        self.edges = edges or []
        self.refreshing: set[str] = set()

    @classmethod
    def from_state(cls) -> "Ctx":
        return cls(state.diagram.get("nodes", []), state.diagram.get("edges", []))

    def find(self, ref: str) -> dict | None:
        if ref in self.nodes:
            return self.nodes[ref]
        ref_l = ref.strip().lower()
        return next((n for n in self.nodes.values() if node_label(n).strip().lower() == ref_l), None)

    def upstream(self, node_id: str) -> list[str]:
        """O próprio nó e todos os anteriores (seguindo as setas ao contrário), do mais próximo ao mais distante."""
        order, seen, queue = [], {node_id}, [node_id]
        while queue:
            cur = queue.pop(0)
            order.append(cur)
            for e in self.edges:
                if e.get("target") == cur and e.get("source") not in seen:
                    seen.add(e["source"])
                    queue.append(e["source"])
        return order


_URL_IN_TEXT = re.compile(r"""https?://[^\s'"]+""")


def clean_url(value: str | None) -> str:
    """Aceita URL normal ou um comando colado ('curl -v https://api…') e devolve só a URL."""
    v = (value or "").strip()
    if v and (" " in v or v.lower().startswith("curl")):
        m = _URL_IN_TEXT.search(v)
        return m.group(0) if m else v
    return v


def node_url(d: dict, for_request: bool = False) -> str:
    """URL de um nó. for_request=True prioriza a 'URL da requisição' configurada no nó."""
    base = clean_url(d.get("url"))
    health = clean_url(d.get("healthPath"))
    if for_request:
        req_url = clean_url((d.get("request") or {}).get("url"))
        if "://" in req_url:
            return req_url
        if req_url and "://" in base:
            return base.rstrip("/") + "/" + req_url.lstrip("/")
    if "://" in health:
        return health
    if "://" in base:
        return base.rstrip("/") + health
    return ""


def node_request_cfg(node: dict) -> dict:
    """Configuração para executar a requisição configurada no próprio nó."""
    d = ndata(node)
    req = d.get("request") or {}
    return {"type": "http", "url": node_url(d, for_request=True), "method": req.get("method") or "GET",
            "request": merge_requests(req, {}), "timeout": float(d.get("requestTimeout") or 15),
            "verify_ssl": d.get("verify_ssl", True) is not False, "_source": node["id"], "_target": node["id"]}


# --------------------------------------------------------------------------- #
# Resolve o alvo do teste: usa o que foi configurado na conexão ou,
# se vazio, puxa IP/URL/porta do nó de destino.
# --------------------------------------------------------------------------- #
def build_check_config(edge: dict, nodes_by_id: dict[str, dict], force: bool = False) -> dict | None:
    check = dict((edge.get("data") or {}).get("check") or {})
    if (not check.get("enabled") and not force) or check.get("type") in (None, "", "none"):
        return None
    check["_source"], check["_target"] = edge.get("source"), edge.get("target")
    if check.get("type") == "run":
        return check

    # "Nó testado": destino (padrão) ou origem da ligação
    tested_id = edge.get("source") if check.get("testNode") == "source" else edge.get("target")
    check["_tested"] = tested_id
    target = (nodes_by_id.get(tested_id) or {}).get("data") or {}
    host = check.get("host") or target.get("ip") or target.get("host") or target.get("hostname") or ""
    port = check.get("port") or target.get("port") or ""
    url = clean_url(check.get("url"))
    health = clean_url(target.get("healthPath"))
    if not url and "://" in health:          # endpoint de health já é uma URL completa
        url = health
    if not url and "://" in clean_url(target.get("url")):
        url = clean_url(target["url"]).rstrip("/") + health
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
    auth = dict((override if own_auth else base).get("auth") or {"type": "none"})
    # "Usar token de um nó anterior" → vira {{nó.variável}} (ou {{variável}} no modo automático)
    src = auth.get("tokenFrom") or {}
    if auth.get("type") == "bearer" and src.get("mode") == "node":
        var = (src.get("var") or "token").strip()
        auth["token"] = "{{" + (f"{src['node']}.{var}" if src.get("node") else var) + "}}"
    return {
        "auth": auth,
        "headers": list(headers.values()),
        "bodyType": body_src.get("bodyType") or "none",
        "body": body_src.get("body") or "",
    }


# --------------------------------------------------------------------------- #
# Variáveis entre nós (token da API de autenticação → API seguinte, etc.)
# --------------------------------------------------------------------------- #
def cached_vars(node_id: str, fresh_only: bool = True) -> dict | None:
    entry = state.node_vars.get(node_id)
    if not entry:
        return None
    node = next((n for n in state.diagram.get("nodes", []) if n.get("id") == node_id), None)
    ttl = float(ndata(node).get("varsTtl") or VARS_TTL)
    if fresh_only and time.time() - entry["at"] > ttl:
        return None
    return entry["vars"]


def store_vars(node_id: str, values: dict) -> None:
    if values:
        state.node_vars[node_id] = {"vars": values, "at": time.time()}


AUTH_RE = re.compile(r"auth|login|logon|token|oauth|sign-?in|sso|autentic|sess", re.IGNORECASE)


def looks_like_auth(node: dict | None) -> bool:
    d = ndata(node)
    return bool(AUTH_RE.search(f"{d.get('label') or ''} {d.get('url') or ''}"))


def may_produce(node: dict | None, var: str) -> bool:
    """Este nó pode ser executado automaticamente para obter `var`?
    Conservador de propósito: nunca dispara uma API comum (ex.: envio de mensagem)
    só para procurar um token."""
    if node is None:
        return False
    entry = state.node_vars.get(node["id"])
    if entry and var in entry["vars"]:            # já forneceu essa variável antes (expirou)
        return True
    d = ndata(node)
    if d.get("kind") in HTTP_KINDS:
        names = {(r.get("name") or "").strip() for r in d.get("extract") or []}
        if var in names:                          # extração configurada no nó
            return True
        return var == "token" and d.get("autoToken", True) is not False and looks_like_auth(node)
    return False


async def refresh_node(node_id: str, ctx: Ctx) -> dict:
    """Executa o nó produtor (login da API, código Python, query) para obter variáveis novas."""
    if node_id in ctx.refreshing or len(ctx.refreshing) > 8:
        return (state.node_vars.get(node_id) or {}).get("vars", {})
    ctx.refreshing.add(node_id)
    try:
        node = ctx.nodes.get(node_id)
        if is_runnable(node):
            await run_node(node, ctx)
        elif ndata(node).get("kind") in HTTP_KINDS:
            cfg = node_request_cfg(node)
            if cfg["url"]:      # requisição configurada no próprio nó (ex.: POST de login)
                await run_node_request(node, ctx)
            else:               # sem URL no nó → usa a conexão HTTP que chega nele
                edge = next((e for e in ctx.edges if e.get("target") == node_id
                             and ((e.get("data") or {}).get("check") or {}).get("type") == "http"), None)
                if edge:
                    await execute_edge_check(edge["id"], build_check_config(edge, ctx.nodes, force=True), ctx)
    finally:
        ctx.refreshing.discard(node_id)
    return (state.node_vars.get(node_id) or {}).get("vars", {})


async def resolve_values(obj, context_node: str | None, ctx: Ctx, skip_self: bool = False) -> tuple[dict, dict, list]:
    """Descobre o valor de cada {{nome}} usado em `obj`.
    Retorna (valores, origem de cada valor, nomes não encontrados)."""
    values, sources, missing = {}, {}, []
    up = ctx.upstream(context_node) if context_node else []
    if skip_self:
        up = up[1:]
    for name in sorted(template_names(obj)):
        scope, var = split_name(name)
        val, src = None, None
        if scope == "env":
            val = env_value(var)
        elif scope:
            node = ctx.find(scope)
            if node:
                src = node["id"]
                cur = cached_vars(src)
                if cur is None or var not in cur:
                    cur = await refresh_node(src, ctx)
                val = (cur or {}).get(var)
        else:
            for nid in up:                         # 1) valor já obtido e ainda válido
                cur = cached_vars(nid)
                if cur and var in cur:
                    val, src = cur[var], nid
                    break
            if val is None:                        # 2) executa o produtor mais próximo
                for nid in up:
                    if not may_produce(ctx.nodes.get(nid), var):
                        continue
                    cur = await refresh_node(nid, ctx)
                    if var in cur:
                        val, src = cur[var], nid
                        break
        if val is None:
            missing.append(name)
        else:
            values[name] = val
            if src:
                sources[name] = src
    return values, sources, missing


def pretty_name(name: str, ctx: Ctx) -> str:
    """{{n-abc123.token}} → {{API - Autenticação.token}} (para mensagens)."""
    scope, var = split_name(name)
    node = ctx.nodes.get(scope) if scope and scope != "env" else None
    return "{{" + (f"{node_label(node)}.{var}" if node else name) + "}}"


def public_result(result: dict) -> dict:
    """Remove campos internos e mascara variáveis antes de mandar ao navegador."""
    out = {k: v for k, v in result.items() if not k.startswith("_")}
    if isinstance(out.get("vars"), dict):
        out["vars"] = {k: mask(v) for k, v in out["vars"].items() if k != "rows"}
    return out


async def run_http_like(cfg: dict, ctx: Ctx) -> dict:
    """Resolve {{variáveis}}, executa o teste e extrai variáveis da resposta."""
    # ping/tcp/cURL leve não enviam autenticação → só resolve URL/host (não dispara login)
    keys = ("url", "host", "request") if cfg.get("type") == "http" else ("url", "host")
    values, sources, missing = await resolve_values({k: cfg.get(k) for k in keys}, cfg.get("_source"), ctx)
    if missing:
        names = ", ".join(pretty_name(m, ctx) for m in missing)
        why = ""
        for nid in ctx.upstream(cfg.get("_source")) if cfg.get("_source") else []:
            last = state.node_results.get(nid)
            if last and last.get("status") != "online" and looks_like_auth(ctx.nodes.get(nid)):
                why = f" O login em '{node_label(ctx.nodes.get(nid))}' falhou: {last.get('label')} – {last.get('detail')}"
                break
        return _result("error", "SEM TOKEN" if any(m.endswith("token") for m in missing) else "VARIÁVEL?", detail=(
            f"Não encontrei {names}.{why or ' Verifique se a API de autenticação está ligada a esta por uma seta e retorna o token (clique nela e use Enviar requisição para ver a resposta).'}"))
    rendered = render(cfg, values)
    result = await run_check(rendered)
    if values:
        result["detail"] = (result.get("detail") or "") + " · usando " + ", ".join(pretty_name(k, ctx) for k in values)

    # token recusado → descarta o token em cache para o próximo teste refazer o login
    if result.get("code") in (401, 403):
        for src in set(sources.values()):
            if src in state.node_vars:
                state.node_vars[src]["at"] = 0

    # extrai variáveis da resposta (ex.: token do login) e guarda no nó de destino
    target = ctx.nodes.get(cfg.get("_tested") or cfg.get("_target"))
    if "_body" in result and target is not None and (result.get("code") or 999) < 400:
        d = ndata(target)
        extracted = extract_from_http(result["_body"], result.get("_headers") or {},
                                      d.get("extract"), auto_token=d.get("autoToken", True) is not False)
        if extracted:
            store_vars(target["id"], extracted)
            result["vars"] = extracted
        elif looks_like_auth(target) or d.get("extract"):
            result["detail"] = (result.get("detail") or "") + (
                " · ⚠ Resposta sem token reconhecido. Veja a resposta abaixo e configure"
                " 'Extrair campo da resposta' no nó (ex.: data.accessToken).")
    return result


async def run_node_request(node: dict, ctx: Ctx) -> dict:
    """Envia a requisição configurada no nó HTTP (botão 'Enviar requisição')."""
    cfg = node_request_cfg(node)
    if not cfg["url"]:
        result = _result("error", "SEM URL", detail=(
            "Informe a URL completa no campo URL, no 'Endpoint de health' ou em 'URL da requisição' "
            "(ex.: https://api.empresa.com/users/login)."))
    else:
        try:
            result = await run_http_like(cfg, ctx)
        except Exception as exc:  # noqa: BLE001
            result = _result("error", "ERRO", detail=f"{type(exc).__name__}: {exc}")
    result["request"] = f"{cfg['method']} {cfg['url']}"
    result = public_result(result)
    state.node_results[node["id"]] = result
    await state.broadcast({"type": "node", "nodeId": node["id"], "result": result})
    return result


async def execute_edge_check(edge_id: str, cfg: dict, ctx: Ctx | None = None) -> dict:
    ctx = ctx or Ctx.from_state()
    state.running.add(edge_id)
    try:
        if cfg.get("type") == "run":
            target = ctx.nodes.get(cfg.get("_target"))
            if not is_runnable(target):
                result = _result("error", "NÃO EXECUTÁVEL",
                                 detail="O nó de destino precisa ser Python ou PostgreSQL para 'Executar'.")
            else:
                result = await run_node(target, ctx)
        else:
            result = await run_http_like(cfg, ctx)
    except Exception as exc:  # noqa: BLE001
        result = _result("error", "ERRO", detail=f"{type(exc).__name__}: {exc}")
    finally:
        state.running.discard(edge_id)
        state.last_run[edge_id] = time.time()
    result = public_result(result)
    state.results[edge_id] = result
    await state.broadcast({"type": "status", "edgeId": edge_id, "result": result})
    return result


async def run_node(node: dict, ctx: Ctx) -> dict:
    """Executa o código Python ou a query PostgreSQL de um nó."""
    d = ndata(node)
    nid = node["id"]
    if is_python(node):
        # garante tokens/variáveis atualizados dos nós anteriores
        merged, by_node = {}, {}
        for up_id in reversed(ctx.upstream(nid)[1:]):          # mais distante → mais próximo
            up = ctx.nodes.get(up_id)
            cur = cached_vars(up_id)
            if cur is None and may_produce(up, "token") and up_id not in ctx.refreshing:
                cur = await refresh_node(up_id, ctx)
            cur = cur or cached_vars(up_id, fresh_only=False) or {}
            if cur:
                merged.update(cur)
                by_node[node_label(up)] = cur
        merged["nodes"] = by_node
        result = await run_python(d.get("code") or "", merged, float(d.get("codeTimeout") or 30))
    elif is_postgres(node):
        cfg = {"host": d.get("host") or d.get("ip"), "port": d.get("port") or 5432, "database": d.get("dbName"),
               "user": d.get("dbUser"), "password": d.get("dbPassword"), "query": d.get("query") or "",
               "readonly": d.get("readonly", True) is not False, "timeout": d.get("queryTimeout") or 30,
               "ssl": {"Obrigatório": "require", "Obrigatório (sem validar certificado)": "noverify"}.get(d.get("dbSsl") or "")}
        values, _, missing = await resolve_values(cfg, nid, ctx, skip_self=True)
        if missing:
            result = _result("error", "VARIÁVEL?", detail="Não encontrei: " + ", ".join("{{" + m + "}}" for m in missing))
        else:
            result = await run_postgres(render(cfg, values))
    else:
        result = _result("error", "NÃO EXECUTÁVEL", detail="Somente nós Python e PostgreSQL podem ser executados.")

    if result.get("status") == "online":
        store_vars(nid, result.get("vars") or {})
    result = public_result(result)
    state.node_results[nid] = result
    await state.broadcast({"type": "node", "nodeId": nid, "result": result})
    return result


async def monitor_loop() -> None:
    """Roda para sempre: a cada segundo vê quais conexões precisam ser testadas."""
    while True:
        if state.paused:                # execução manual em andamento → não roda testes contínuos
            await asyncio.sleep(1)
            continue
        try:
            ctx = Ctx.from_state()
            edge_ids = set()
            for edge in state.diagram.get("edges", []):
                edge_id = edge["id"]
                edge_ids.add(edge_id)
                cfg = build_check_config(edge, ctx.nodes)
                if cfg is None or edge_id in state.running:
                    continue
                default = 60 if cfg.get("type") in ("curl", "run") else 10
                interval = max(MIN_INTERVAL, float(cfg.get("interval") or default))
                if time.time() - state.last_run.get(edge_id, 0) >= interval:
                    asyncio.create_task(execute_edge_check(edge_id, cfg, ctx))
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
    return {**state.diagram, "results": state.results, "nodeResults": state.node_results}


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
    ctx = payload_ctx(payload)
    cfg = build_check_config(edge, ctx.nodes, force=True)
    if cfg is None:
        return {"status": "error", "label": "SEM TESTE", "detail": "Escolha um tipo de teste"}
    return await execute_edge_check(edge.get("id", "adhoc"), cfg, ctx)


def payload_ctx(payload: dict) -> Ctx:
    return Ctx(payload.get("nodes") or state.diagram.get("nodes", []),
               payload.get("edges") or state.diagram.get("edges", []))


@app.post("/api/node/run")
async def node_run(payload: dict):
    """Executa o código Python / a query PostgreSQL de um nó (botão 'Executar')."""
    ctx = payload_ctx(payload)
    node = payload.get("node") or {}
    ctx.nodes[node.get("id")] = node
    return await run_node(node, ctx)


@app.post("/api/node/request")
async def node_request(payload: dict):
    """Envia a requisição HTTP configurada em um nó de API e devolve a resposta + token extraído."""
    ctx = payload_ctx(payload)
    node = payload.get("node") or {}
    ctx.nodes[node.get("id")] = node
    return await run_node_request(node, ctx)


@app.post("/api/curl")
async def curl_command(payload: dict):
    """Gera o comando cURL da conexão. resolve=true troca {{variáveis}} pelos valores reais."""
    ctx = payload_ctx(payload)
    cfg = build_check_config(payload.get("edge") or {}, ctx.nodes, force=True)
    if cfg is None or cfg.get("type") not in ("http", "curl"):
        return {"command": "", "error": "Escolha o tipo HTTP ou cURL para gerar o comando."}
    missing = []
    if payload.get("resolve"):
        values, _, missing = await resolve_values({k: cfg.get(k) for k in ("url", "request")}, cfg["_source"], ctx)
        cfg = render(cfg, values)
    light = cfg["type"] == "curl"
    cmd = build_curl(cfg.get("url", ""), cfg.get("method", "GET"), cfg.get("request"),
                     bool(cfg.get("verify_ssl", True)), float(cfg.get("timeout") or 10), light=light)
    return {"command": cmd, "missing": missing}


@app.get("/api/vars")
async def list_vars():
    """Variáveis disponíveis em cada nó (valores mascarados)."""
    return {nid: {"vars": {k: mask(v) for k, v in e["vars"].items() if k != "rows"}, "at": e["at"]}
            for nid, e in state.node_vars.items()}


@app.delete("/api/vars/{node_id}")
async def clear_vars(node_id: str):
    state.node_vars.pop(node_id, None)
    return {"ok": True}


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
    await ws.send_json({"type": "snapshot", "results": state.results, "nodeResults": state.node_results})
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
