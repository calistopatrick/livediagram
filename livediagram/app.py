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
from urllib.parse import quote

import uvicorn
import uuid

from datetime import datetime

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

import boards
import repository
import scheduler
from spaces import Spaces
from auth import COOKIE, NO_LICENSE_MSG, Auth, LicenseError
from checks import _result, build_curl, run_check
from runner import run_javascript, run_postgres, run_python
from variables import env_value, extract_from_http, mask, render, split_name, template_names

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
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
        self.client_info: dict[WebSocket, dict] = {}   # ws -> {cid, user, bid, access}
        self._save_timers: dict[str, asyncio.TimerHandle] = {}
        self.paused_until: float = 0.0          # monitoramento contínuo pausado (execução manual)
        # variáveis produzidas pelos nós (token do login, output do Python, linha da query).
        # Ficam só em memória – nunca são gravadas no diagram.json.
        self.node_vars: dict[str, dict] = {}    # node_id -> {"vars": {...}, "at": timestamp}
        self.node_results: dict[str, dict] = {} # node_id -> último resultado de execução (Python/SQL)

    @property
    def paused(self) -> bool:
        return time.time() < self.paused_until

    # ------------------------------------------------------------------ quadros
    def load(self) -> None:
        self.index, self.boards = boards.load_all()
        self.reindex()

    def reindex(self) -> None:
        self.node_map: dict[str, dict] = {}
        self.node_board: dict[str, str] = {}
        self.edge_board: dict[str, str] = {}
        for bid, d in self.boards.items():
            for n in d.get("nodes", []):
                self.node_map[n["id"]] = n
                self.node_board[n["id"]] = bid
            for e in d.get("edges", []):
                self.edge_board[e["id"]] = bid

    def all_nodes(self) -> list[dict]:
        return [n for d in self.boards.values() for n in d.get("nodes", [])]

    def all_edges(self) -> list[dict]:
        return [e for d in self.boards.values() for e in d.get("edges", [])]

    def save(self, bid: str) -> None:
        boards.save_diagram(bid, self.boards[bid])

    def save_soon(self, bid: str, delay: float = 0.8) -> None:
        """Grava o quadro no disco logo depois de uma rajada de alterações (arrastar, digitar…)."""
        t = self._save_timers.pop(bid, None)
        if t:
            t.cancel()
        loop = asyncio.get_running_loop()
        self._save_timers[bid] = loop.call_later(delay, lambda: (self._save_timers.pop(bid, None),
                                                                  bid in self.boards and self.save(bid)))

    def flush_saves(self) -> None:
        for bid, t in list(self._save_timers.items()):
            t.cancel()
            if bid in self.boards:
                self.save(bid)
        self._save_timers.clear()

    def board_of(self, message: dict) -> str | None:
        if message.get("bid"):
            return message["bid"]
        if message.get("edgeId"):
            return self.edge_board.get(message["edgeId"])
        if message.get("nodeId"):
            return self.node_board.get(message["nodeId"])
        return None

    async def broadcast(self, message: dict, bid: str | None = None, exclude: WebSocket | None = None) -> None:
        """Envia para os navegadores. Mensagens de um quadro vão só para quem está com ele aberto."""
        bid = bid or self.board_of(message)
        dead = []
        for ws in list(self.clients):
            if ws is exclude:
                continue
            info = self.client_info.get(ws) or {}
            if bid and info.get("bid") != bid:
                continue
            try:
                await ws.send_json(message)
            except Exception:  # noqa: BLE001
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)
            self.client_info.pop(ws, None)


state = State()


# --------------------------------------------------------------------------- #
# Tipos de nó
# --------------------------------------------------------------------------- #
HTTP_KINDS = {"api", "service", "web", "function"}
TRIGGER_KINDS = {"webhook", "schedule"}       # gatilhos: iniciam o fluxo, não executam nada sozinhos


def ndata(node: dict | None) -> dict:
    return (node or {}).get("data") or {}


def is_python(node: dict | None) -> bool:
    d = ndata(node)
    return d.get("kind") in ("language", "script") and (d.get("language") or "").strip().lower().startswith("python")


def is_postgres(node: dict | None) -> bool:
    d = ndata(node)
    return d.get("kind") == "database" and (d.get("engine") or "").lower() in ("postgresql", "postgres")


def is_javascript(node: dict | None) -> bool:
    d = ndata(node)
    return d.get("kind") in ("language", "script") and (d.get("language") or "").strip().lower() in (
        "javascript", "node.js", "nodejs", "node", "js")


def is_store(node: dict | None) -> bool:
    """Repositório de arquivos ou Armazenamento (mesmo painel de arquivos)."""
    return ndata(node).get("kind") in ("repository", "storage")


def is_repository(node: dict | None) -> bool:
    """Executável no fluxo: Repositório sempre; Armazenamento quando tem caminho informado."""
    d = ndata(node)
    return d.get("kind") == "repository" or (d.get("kind") == "storage" and bool((d.get("folder") or "").strip()))


def is_runnable(node: dict | None) -> bool:
    return is_python(node) or is_javascript(node) or is_postgres(node) or is_repository(node)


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
        return cls(state.all_nodes(), state.all_edges())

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
    node = state.node_map.get(node_id)
    if ndata(node).get("kind") in TRIGGER_KINDS:      # dados do webhook / agendador não expiram
        return entry["vars"]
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
    if is_python(node) or is_javascript(node):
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
        runner = run_javascript if is_javascript(node) else run_python
        result = await runner(d.get("code") or "", merged, float(d.get("codeTimeout") or 30))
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
    elif is_repository(node):
        result = await run_repository(node, ctx)
    else:
        result = _result("error", "NÃO EXECUTÁVEL", detail="Somente nós Python, JavaScript, PostgreSQL e Repositório podem ser executados.")

    if result.get("status") == "online":
        store_vars(nid, result.get("vars") or {})
    result = public_result(result)
    state.node_results[nid] = result
    await state.broadcast({"type": "node", "nodeId": nid, "result": result})
    return result


STORE_SECRET_FIELDS = ("folder", "sas", "accessKey", "secretKey", "region", "endpoint")


async def resolved_store(node: dict, ctx: Ctx | None = None) -> dict:
    """Cópia do nó com {{variáveis}} trocadas no caminho e nas credenciais (ex.: {{env.AZURE_SAS}})."""
    ctx = ctx or Ctx.from_state()
    d = ndata(node)
    cfg = {k: d.get(k) or "" for k in STORE_SECRET_FIELDS}
    values, _, _ = await resolve_values(cfg, node["id"], ctx, skip_self=True)
    return {**node, "data": {**d, **render(cfg, values)}}


async def run_repository(node: dict, ctx: Ctx) -> dict:
    """Repositório / Armazenamento: pega os arquivos informados pelo nó escolhido e guarda no caminho."""
    d = ndata(node)
    src = repository.source_mode(d)
    ups, origin_label = [], None
    if src == "auto":
        chain = ctx.upstream(node["id"])[1:]                    # mais próximo → mais distante
        for up_id in chain:
            cur = cached_vars(up_id, fresh_only=False)
            if cur:
                ups.append((node_label(ctx.nodes.get(up_id)), cur))
        if not ups:                                            # ninguém executou ainda (ex.: "Executar agora" só neste nó)
            first = next((i for i in chain if is_runnable(ctx.nodes.get(i)) and not is_store(ctx.nodes.get(i))), None)
            if first and (cur := await refresh_node(first, ctx)):
                ups.append((node_label(ctx.nodes.get(first)), cur))
    elif src != "none":
        chosen = ctx.nodes.get(src) or state.node_map.get(src)
        origin_label = node_label(chosen) if chosen else None
        if not chosen:
            return _result("error", "SEM ORIGEM", detail="O nó escolhido em 'Arquivos de' não existe mais. Escolha outro no painel.")
        if src not in ctx.nodes:
            ctx.nodes[src] = chosen
        cur = cached_vars(src, fresh_only=False)
        if not cur and is_runnable(chosen):                    # ainda não executou: executa agora para pegar o arquivo
            cur = await refresh_node(src, ctx)
        if cur:
            ups.append((origin_label, cur))
    try:
        node = await resolved_store(node, ctx)
        r = await asyncio.to_thread(repository.run, node, ups, origin_label)
    except Exception as exc:  # noqa: BLE001
        return _result("error", "REPO ERRO", detail=f"{type(exc).__name__}: {exc}")
    res = _result(r["status"], r["label"], latency=r.get("elapsed"), detail=r["detail"])
    res.update(vars=r.get("vars") or {}, folder=r.get("folder"), saved=r.get("saved") or [])
    if r.get("listing"):
        res["files"] = r["listing"]["files"][:30]
        res["totalFiles"] = r["listing"]["total"]
    return res


async def monitor_loop() -> None:
    """Roda para sempre: a cada segundo vê quais conexões precisam ser testadas."""
    while True:
        if state.paused:                # execução manual em andamento → não roda testes contínuos
            await asyncio.sleep(1)
            continue
        try:
            ctx = Ctx.from_state()
            edge_ids = set()
            for edge in state.all_edges():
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


# --------------------------------------------------------------------------- #
# Execução do fluxo no servidor (usada pelo Agendador) – mesma ordem do botão
# "Executar fluxo": segue as setas; em cada nó, primeiro os testes das conexões
# que chegam nele e depois a ação do próprio nó (requisição / código / query).
# --------------------------------------------------------------------------- #
def node_action(node: dict | None) -> str | None:
    if (node or {}).get("type") != "device":
        return None
    d = ndata(node)
    if d.get("runInFlow") is False or d.get("kind") in TRIGGER_KINDS:
        return None
    if is_python(node) or is_javascript(node):
        return "run" if (d.get("code") or "").strip() else None
    if is_postgres(node):
        return "run" if (d.get("query") or "").strip() else None
    if is_repository(node):
        return "run"
    if d.get("kind") not in HTTP_KINDS:
        return None
    r = d.get("request") or {}
    has_url = bool(node_url(d, for_request=True))
    if d.get("runInFlow") is True:
        return "request" if has_url else None
    configured = (r.get("url") or (r.get("method") and r.get("method") != "GET")
                  or (r.get("bodyType") or "none") != "none" or (r.get("auth") or {}).get("type", "none") != "none"
                  or any((h.get("key") or "").strip() for h in r.get("headers") or []))
    return "request" if configured and has_url else None


def execution_plan(nodes: list, edges: list) -> list[dict]:
    dev = [n for n in nodes if n.get("type") == "device"]
    ids = {n["id"] for n in dev}
    links = [e for e in edges if e.get("source") in ids and e.get("target") in ids]
    pos = {n["id"]: (n.get("position") or {}) for n in dev}
    key = lambda i: ((pos.get(i) or {}).get("x", 0), (pos.get(i) or {}).get("y", 0))  # noqa: E731
    indeg = {i: 0 for i in ids}
    for e in links:
        indeg[e["target"]] += 1
    queue = sorted([i for i in ids if not indeg[i]], key=key)
    order, seen = [], set()
    while queue:
        i = queue.pop(0)
        if i in seen:
            continue
        seen.add(i)
        order.append(i)
        for e in sorted([e for e in links if e["source"] == i], key=lambda e: key(e["target"])):
            indeg[e["target"]] -= 1
            if indeg[e["target"]] == 0:
                queue.append(e["target"])
    order += sorted([i for i in ids if i not in seen], key=key)
    has_test = lambda e: ((e.get("data") or {}).get("check") or {}).get("type") not in (None, "", "none")  # noqa: E731
    by_id = {n["id"]: n for n in dev}
    plan = []
    for i in order:
        ins = sorted([e for e in links if e["target"] == i and has_test(e)], key=lambda e: key(e["source"]))
        plan += [{"kind": "edge", "id": e["id"]} for e in ins]
        act = node_action(by_id[i])
        covered = any((e["data"]["check"]["type"] == "http" and act == "request")
                      or (e["data"]["check"]["type"] == "run" and act == "run") for e in ins)
        if act and not covered:
            plan.append({"kind": "node", "id": i, "action": act})
    return plan


def downstream(start: str, edges: list) -> set[str]:
    """O nó e todos os que vêm depois dele seguindo as setas."""
    seen, queue = {start}, [start]
    while queue:
        cur = queue.pop(0)
        for e in edges:
            if e.get("source") == cur and e.get("target") not in seen:
                seen.add(e["target"])
                queue.append(e["target"])
    return seen


async def run_flow(bid: str, target: str = "flow", source: dict | None = None) -> dict:
    """Executa um quadro: o fluxo inteiro, só o que vem depois de um nó ('from:<id>') ou um único nó ('<id>').
    Com `source` (agendador/webhook) cada passo é transmitido aos navegadores com o quadro aberto,
    que mostram a mesma animação do botão "Executar fluxo"."""
    ctx = Ctx.from_state()
    d = state.boards.get(bid) or {}
    nodes, edges = d.get("nodes", []), d.get("edges", [])
    if target.startswith("from:"):
        keep = downstream(target[5:], edges)
        nodes = [n for n in nodes if n["id"] in keep]
        edges = [e for e in edges if e.get("source") in keep and e.get("target") in keep]
        plan = execution_plan(nodes, edges)
    elif target and target != "flow":
        node = ctx.nodes.get(target)
        act = node_action(node) or ("run" if is_runnable(node) else "request" if ndata(node).get("kind") in HTTP_KINDS else None)
        plan = [{"kind": "node", "id": target, "action": act}] if node and act else []
    else:
        plan = execution_plan(nodes, edges)
    edges_by_id = {e["id"]: e for e in d.get("edges", [])}
    steps, start = [], time.time()
    run_id = uuid.uuid4().hex[:12]
    announce = source is not None and bool(plan)

    async def tell(**msg) -> None:
        if announce:
            await state.broadcast({"type": "flow", "bid": bid, "runId": run_id, **msg}, bid=bid)

    await tell(phase="start", source=source, steps=[{k: st[k] for k in ("kind", "id", "action") if k in st} for st in plan])
    for index, st in enumerate(plan):
        await tell(phase="step", index=index, state="running")
        try:
            if st["kind"] == "edge":
                edge = edges_by_id[st["id"]]
                res = await execute_edge_check(edge["id"], build_check_config(edge, ctx.nodes, force=True), ctx)
                e_src, e_tgt = ctx.nodes.get(edge["source"]), ctx.nodes.get(edge["target"])
                name = f"{(edge['data']['check']['type'] or '').upper()} {node_label(e_src)} → {node_label(e_tgt)}"
            else:
                node = ctx.nodes[st["id"]]
                res = await (run_node_request(node, ctx) if st["action"] == "request" else run_node(node, ctx))
                name = f"{'REQUISIÇÃO' if st['action'] == 'request' else 'EXECUTAR'} {node_label(node)}"
        except Exception as exc:  # noqa: BLE001
            res, name = _result("error", "ERRO", detail=f"{type(exc).__name__}: {exc}"), st["id"]
        steps.append({"name": name, "status": res.get("status"), "label": res.get("label"), "detail": (res.get("detail") or "")[:300]})
        await tell(phase="step", index=index, state="done", result=public_result(res))
    counts = {k: sum(1 for x in steps if x["status"] == k) for k in ("online", "warning")}
    fail = len(steps) - counts["online"] - counts["warning"]
    status = "none" if not steps else "error" if fail else "warning" if counts["warning"] else "online"
    summary = (f"{counts['online']} ok" + (f" · {counts['warning']} atenção" if counts["warning"] else "")
               + (f" · {fail} falha(s)" if fail else "")) if steps else "nada para executar"
    out = {"at": start, "duration": round(time.time() - start, 2), "status": status, "summary": summary, "steps": steps}
    await tell(phase="end", status=status, summary=summary, duration=out["duration"])
    return out


# --------------------------------------------------------------------------- #
# Gatilhos: nós de Agendador (horário) e Webhook (chamada externa)
# --------------------------------------------------------------------------- #
class Triggers:
    def __init__(self) -> None:
        self.next_run: dict[str, float | None] = {}   # nó agendador → próxima execução
        self.sigs: dict[str, str] = {}
        self.running: set[str] = set()
        self.history: dict[str, list[dict]] = {}      # nó → últimas execuções (memória)

    @staticmethod
    def rule(d: dict) -> str:
        return json.dumps({k: d.get(k) for k in ("enabled", "mode", "every", "unit", "time", "days")}, sort_keys=True)

    def status(self) -> dict:
        out = {}
        for n in state.all_nodes():
            if ndata(n).get("kind") == "schedule":
                out[n["id"]] = {"nextRun": self.next_run.get(n["id"]), "running": n["id"] in self.running,
                                "description": scheduler.describe(ndata(n)), "history": self.history.get(n["id"], [])[:15]}
        return out

    async def fire(self, node_id: str, how: str) -> dict | None:
        """how: 'downstream' (nós depois do gatilho), 'flow' (quadro inteiro)."""
        if node_id in self.running:
            return None
        bid = state.node_board.get(node_id)
        if not bid:
            return None
        node = state.node_map[node_id]
        self.running.add(node_id)
        await state.broadcast({"type": "schedules"})
        try:
            source = {"kind": ndata(node).get("kind"), "nodeId": node_id, "label": node_label(node)}
            res = await run_flow(bid, f"from:{node_id}" if how != "flow" else "flow", source=source)
        except Exception as exc:  # noqa: BLE001
            res = {"at": time.time(), "duration": 0, "status": "error", "summary": f"erro: {exc}", "steps": []}
        finally:
            self.running.discard(node_id)
        self.history.setdefault(node_id, []).insert(0, res)
        self.history[node_id] = self.history[node_id][:30]
        st = {"online": "online", "warning": "warning", "none": "online"}.get(res["status"], "offline")
        prev = state.node_results.get(node_id) or {}
        what = "Recebido" if ndata(node).get("kind") == "webhook" else "Disparado"
        label = f"{what} · nenhum nó ligado depois" if res["status"] == "none" else f"{res['summary']} · {res['duration']}s"
        result = {**prev, "status": st, "label": label,
                  "detail": f"Fluxo executado em {time.strftime('%d/%m %H:%M', time.localtime(res['at']))}: {res['summary']}",
                  "checked_at": time.time(), "flow": res}
        state.node_results[node_id] = result
        print(f"[gatilho] {node_label(node)}: {res['summary']} ({res['duration']}s)")
        await state.broadcast({"type": "node", "nodeId": node_id, "result": result})
        await state.broadcast({"type": "schedules"})
        return res


triggers = Triggers()


async def scheduler_loop() -> None:
    while True:
        try:
            now = datetime.now()
            for n in state.all_nodes():
                d = ndata(n)
                if d.get("kind") != "schedule":
                    continue
                nid, sig = n["id"], Triggers.rule(d)
                if triggers.sigs.get(nid) != sig:               # regra nova ou alterada
                    triggers.sigs[nid] = sig
                    nxt = scheduler.next_run(d, now) if d.get("enabled") else None
                    triggers.next_run[nid] = nxt.timestamp() if nxt else None
                    await state.broadcast({"type": "schedules"})
                nxt = triggers.next_run.get(nid)
                if d.get("enabled") and nxt and now.timestamp() >= nxt and nid not in triggers.running:
                    new = scheduler.next_run(d, now)
                    triggers.next_run[nid] = new.timestamp() if new else None
                    asyncio.create_task(triggers.fire(nid, d.get("target") or "downstream"))
        except Exception as exc:  # noqa: BLE001
            print("scheduler_loop:", exc)
        await asyncio.sleep(5)


@asynccontextmanager
async def lifespan(_: FastAPI):
    state.load()
    tasks = [asyncio.create_task(monitor_loop()), asyncio.create_task(scheduler_loop())]
    yield
    for t in tasks:
        t.cancel()
    state.flush_saves()


app = FastAPI(title="Live Diagram", lifespan=lifespan)
auth = Auth()

# --------------------------------------------------------------------------- #
# Login: tudo exige sessão, menos a própria tela de login
# --------------------------------------------------------------------------- #
PUBLIC_PATHS = {"/login", "/api/auth/state", "/api/auth/login", "/api/auth/signup", "/favicon.ico"}
# /hook/<token> também é público: a "senha" é o próprio token secreto da URL


@app.middleware("http")
async def require_login(request: Request, call_next):
    path = request.url.path
    if path in PUBLIC_PATHS or path.startswith("/static/login") or path.startswith("/hook/"):
        return await call_next(request)
    user = auth.user_for(request.cookies.get(COOKIE))
    if not user:
        if path.startswith("/api/"):
            return JSONResponse({"error": "Faça login novamente."}, status_code=401)
        return RedirectResponse("/login", status_code=303)
    request.state.user = user
    return await call_next(request)


def set_session_cookie(resp: JSONResponse, email: str, remember: bool) -> None:
    token, ttl = auth.new_session(email, remember)
    resp.set_cookie(COOKIE, token, max_age=ttl if remember else None, httponly=True, samesite="lax", path="/")


@app.get("/login")
async def login_page(request: Request):
    if auth.user_for(request.cookies.get(COOKIE)):
        return RedirectResponse("/", status_code=303)
    return FileResponse(STATIC_DIR / "login.html")


@app.get("/api/auth/state")
async def auth_state(request: Request):
    return {"hasUsers": auth.has_users(), "user": auth.user_for(request.cookies.get(COOKIE))}


@app.post("/api/auth/login")
async def auth_login(payload: dict):
    try:
        u = auth.check_password(payload.get("email"), payload.get("password"))
    except PermissionError as exc:
        return JSONResponse({"error": str(exc)}, status_code=429)
    if not u:
        await asyncio.sleep(0.6)
        return JSONResponse({"error": "E-mail ou senha incorretos."}, status_code=401)
    if not auth.licensed(u):
        return JSONResponse({"error": NO_LICENSE_MSG, "noLicense": True}, status_code=403)
    resp = JSONResponse({"ok": True, "user": auth.public(u)})
    set_session_cookie(resp, u["email"], bool(payload.get("remember")))
    return resp


@app.post("/api/auth/signup")
async def auth_signup(payload: dict):
    """Cria a PRIMEIRA conta (administrador). Depois disso, novas contas são criadas por um administrador."""
    if auth.has_users():
        return JSONResponse({"error": "Peça a um administrador para criar a sua conta."}, status_code=403)
    name, email, pw = payload.get("name", ""), payload.get("email", ""), payload.get("password", "")
    err = auth.validate(name, email, pw)
    if err:
        return JSONResponse({"error": err}, status_code=400)
    user = auth.create_user(name, email, pw, role="admin")
    for meta in state.index.values():          # quadros migrados ficam com o primeiro administrador
        if not meta.get("owner"):
            meta["owner"] = meta.get("updatedBy") or user["email"]
            meta["updatedBy"] = meta["updatedBy"] or user["email"]
    boards.save_index(state.index)
    resp = JSONResponse({"ok": True, "user": user})
    set_session_cookie(resp, user["email"], True)
    return resp


@app.post("/api/auth/logout")
async def auth_logout(request: Request):
    auth.end_session(request.cookies.get(COOKIE))
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(COOKIE, path="/")
    return resp


@app.get("/api/auth/me")
async def auth_me(request: Request):
    return request.state.user


@app.post("/api/auth/password")
async def auth_password(request: Request, payload: dict):
    me = request.state.user
    try:
        ok = auth.check_password(me["email"], payload.get("current"))
    except PermissionError as exc:
        return JSONResponse({"error": str(exc)}, status_code=429)
    if not ok:
        return JSONResponse({"error": "Senha atual incorreta."}, status_code=400)
    if len(payload.get("password") or "") < 6:
        return JSONResponse({"error": "A nova senha precisa ter pelo menos 6 caracteres."}, status_code=400)
    auth.set_password(me["email"], payload["password"])
    return {"ok": True}


def _require_admin(request: Request):
    if request.state.user.get("role") != "admin":
        return JSONResponse({"error": "Somente administradores."}, status_code=403)
    return None


@app.get("/api/auth/users")
async def auth_users(request: Request):
    return _require_admin(request) or auth.list_users()


@app.get("/api/auth/licenses")
async def auth_licenses(request: Request):
    """Licenças: total, em uso e disponíveis (ex.: 8/10)."""
    return _require_admin(request) or auth.licenses()


@app.put("/api/auth/licenses")
async def auth_set_licenses(request: Request, payload: dict):
    if denied := _require_admin(request):
        return denied
    try:
        return auth.set_license_total(int(payload.get("total")))
    except (TypeError, ValueError):
        return JSONResponse({"error": "Informe um número."}, status_code=400)
    except LicenseError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


@app.post("/api/auth/users/{email}/license")
async def auth_user_license(request: Request, email: str, payload: dict):
    """Dá ou tira a licença de um usuário. Sem licença ele não consegue entrar."""
    if denied := _require_admin(request):
        return denied
    email = email.lower()
    if email not in auth.users:
        return JSONResponse({"error": "Usuário não encontrado."}, status_code=404)
    on = bool(payload.get("licensed"))
    if not on and email == request.state.user["email"]:
        return JSONResponse({"error": "Você não pode tirar a sua própria licença."}, status_code=400)
    try:
        lic = auth.set_licensed(email, on)
    except LicenseError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    if not on:                                   # quem estava com o quadro aberto é desconectado
        for ws, info in list(state.client_info.items()):
            if info["user"]["email"] == email:
                try:
                    await ws.send_json({"type": "logout", "error": NO_LICENSE_MSG})
                    await ws.close(code=4403)
                except Exception:  # noqa: BLE001
                    pass
    return lic


@app.post("/api/auth/users")
async def auth_add_user(request: Request, payload: dict):
    denied = _require_admin(request)
    if denied:
        return denied
    name, email, pw = payload.get("name", ""), payload.get("email", ""), payload.get("password", "")
    err = auth.validate(name, email, pw)
    if err:
        return JSONResponse({"error": err}, status_code=400)
    try:
        return auth.create_user(name, email, pw, role="admin" if payload.get("admin") else "user",
                                licensed=payload.get("licensed", True) is not False)
    except (ValueError, LicenseError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


@app.delete("/api/auth/users/{email}")
async def auth_del_user(request: Request, email: str):
    denied = _require_admin(request)
    if denied:
        return denied
    if email.lower() == request.state.user["email"]:
        return JSONResponse({"error": "Você não pode excluir a própria conta."}, status_code=400)
    auth.delete_user(email.lower())
    return {"ok": True}


# --------------------------------------------------------------------------- #
# Agendador / Webhook – API
# --------------------------------------------------------------------------- #
@app.get("/api/triggers")
async def get_triggers(request: Request):
    me = request.state.user
    return {nid: v for nid, v in triggers.status().items() if access_of(state.node_board.get(nid), me)}


@app.post("/api/triggers/{nid}/run")
async def run_trigger_now(request: Request, nid: str):
    node = state.node_map.get(nid)
    if not node:
        return JSONResponse({"error": "Salve o quadro antes de executar (aguarde 1 segundo)."}, status_code=404)
    if not can_edit(access_of(state.node_board.get(nid), request.state.user)):
        return JSONResponse({"error": "Você tem acesso só de visualização a este quadro."}, status_code=403)
    asyncio.create_task(triggers.fire(nid, ndata(node).get("target") or ndata(node).get("onReceive") or "downstream"))
    return {"ok": True}


@app.api_route("/hook/{token}", methods=["GET", "POST", "PUT", "PATCH"])
async def webhook_in(token: str, request: Request):
    """Recebe a chamada de outro sistema e (opcionalmente) dispara o fluxo do quadro."""
    node = next((n for n in state.all_nodes() if ndata(n).get("kind") == "webhook" and ndata(n).get("hookToken") == token), None)
    if not node:
        return JSONResponse({"ok": False, "error": "Webhook não encontrado."}, status_code=404)
    d = ndata(node)
    if d.get("enabled") is False:
        return JSONResponse({"ok": False, "error": "Webhook desativado."}, status_code=423)
    raw = (await request.body()).decode("utf-8", errors="replace")
    try:
        body = json.loads(raw) if raw.strip() else {}
    except ValueError:
        body = raw
    query = dict(request.query_params)
    values = {**(body if isinstance(body, dict) else {}), **query,
              "body": body, "query": query, "method": request.method,
              "receivedAt": datetime.now().isoformat(timespec="seconds")}
    store_vars(node["id"], values)
    result = _result("online", f"RECEBIDO · {request.method}", detail=f"Chamada recebida de {request.client.host if request.client else '?'}")
    result["response"] = raw[:1500] or json.dumps(query, ensure_ascii=False)
    result["vars"] = {k: mask(v) for k, v in values.items() if k not in ("body", "query")}
    state.node_results[node["id"]] = result
    await state.broadcast({"type": "node", "nodeId": node["id"], "result": result})
    action = d.get("onReceive") or "downstream"
    if action == "none":
        return {"ok": True, "message": "Dados recebidos (fluxo não executado)."}
    if d.get("waitResult"):
        res = await triggers.fire(node["id"], action)
        return {"ok": True, "status": (res or {}).get("status"), "summary": (res or {}).get("summary"), "steps": (res or {}).get("steps", [])}
    asyncio.create_task(triggers.fire(node["id"], action))
    return {"ok": True, "message": "Recebido. Fluxo iniciado."}


@app.get("/")
async def home():
    return FileResponse(STATIC_DIR / "home.html")


@app.get("/board/{bid}")
async def board_page(request: Request, bid: str):
    if not access_of(bid, request.state.user):
        return RedirectResponse("/", status_code=303)
    return FileResponse(STATIC_DIR / "index.html")


# --------------------------------------------------------------------------- #
# Quadros e compartilhamento
#   meta["owner"]  → e-mail do dono ("Meus projetos")
#   meta["shares"] → {e-mail: "view" | "edit"}  ("Projetos compartilhados")
# --------------------------------------------------------------------------- #
ROLE_NAMES = {"owner": "Dono", "edit": "Pode editar", "view": "Pode visualizar", "admin": "Administrador"}


def access_of(bid: str | None, user: dict | None) -> str | None:
    """'owner' | 'edit' | 'view' | 'admin' (administrador fora do quadro) | None (sem acesso)."""
    meta = state.index.get(bid or "")
    if not meta or not user:
        return None
    email = user["email"]
    if not meta.get("owner") or meta["owner"] == email:
        return "owner"
    role = (meta.get("shares") or {}).get(email)
    if role in ("edit", "view"):
        return role
    return "admin" if user.get("role") == "admin" else None


def can_edit(access: str | None) -> bool:
    return access in ("owner", "edit", "admin")


def denied(access: str | None, need: str = "view") -> JSONResponse | None:
    if not access:
        return JSONResponse({"error": "Quadro não encontrado ou sem acesso."}, status_code=404)
    if need == "edit" and not can_edit(access):
        return JSONResponse({"error": "Você tem acesso só de visualização a este quadro."}, status_code=403)
    if need == "owner" and access not in ("owner", "admin"):
        return JSONResponse({"error": "Só o dono do quadro ou um administrador pode fazer isso."}, status_code=403)
    return None


def user_brief(email: str) -> dict:
    u = auth.users.get(email) or {}
    return {"email": email, "name": u.get("name") or email}


def board_public(meta: dict, me: dict) -> dict:
    d = state.boards.get(meta["id"], {})
    owner = auth.users.get(meta.get("owner") or "", {})
    by = auth.users.get(meta.get("updatedBy") or "", {})
    shares = meta.get("shares") or {}
    return {"id": meta["id"], "name": meta["name"], "color": meta.get("color"),
            "owner": owner.get("name") or "—", "ownerEmail": meta.get("owner") or "",
            "updated": meta.get("updated"), "updatedBy": by.get("name") or "",
            "created": meta.get("created"), "opened": (meta.get("opened") or {}).get(me["email"]),
            "starred": me["email"] in (meta.get("starred") or []),
            "access": access_of(meta["id"], me),
            "shares": [{**user_brief(e), "role": r} for e, r in shares.items() if e in auth.users],
            "online": len({(i.get("user") or {}).get("email") for i in state.client_info.values() if i.get("bid") == meta["id"]}),
            "nodes": sum(1 for n in d.get("nodes", []) if n.get("type") == "device")}


def _touch(bid: str, me: dict, opened: bool = False, changed: bool = False) -> None:
    meta = state.index[bid]
    if not meta.get("owner"):                 # quadro migrado: o primeiro a abrir vira o dono
        meta["owner"] = me["email"]
    if opened:
        meta.setdefault("opened", {})[me["email"]] = time.time()
    if changed:
        meta["updated"], meta["updatedBy"] = time.time(), me["email"]
    boards.save_index(state.index)


@app.get("/api/boards")
async def list_boards(request: Request):
    me = request.state.user
    out = [board_public(m, me) for m in state.index.values() if access_of(m["id"], me)]
    return sorted(out, key=lambda b: max(b["opened"] or 0, b["updated"] or 0), reverse=True)


@app.post("/api/boards")
async def create_board(request: Request, payload: dict):
    me = request.state.user
    bid = boards.new_id()
    tpl = boards.template(payload.get("template") or "")
    now = time.time()
    color = boards.ICON_COLORS[len(state.index) % len(boards.ICON_COLORS)]
    state.index[bid] = {"id": bid, "name": (payload.get("name") or "Quadro sem título").strip()[:120], "owner": me["email"],
                        "created": now, "updated": now, "updatedBy": me["email"], "color": color, "starred": [], "opened": {},
                        "shares": {}}
    state.boards[bid] = {"nodes": tpl["nodes"], "edges": tpl["edges"], "viewport": None}
    state.save(bid)
    boards.save_index(state.index)
    state.reindex()
    return board_public(state.index[bid], me)


@app.patch("/api/boards/{bid}")
async def update_board(request: Request, bid: str, payload: dict):
    me = request.state.user
    acc = access_of(bid, me)
    if "name" in payload and (err := denied(acc, "edit")):
        return err
    if err := denied(acc):
        return err
    meta = state.index[bid]
    if "name" in payload and (payload["name"] or "").strip():
        meta["name"] = payload["name"].strip()[:120]
        meta["updated"], meta["updatedBy"] = time.time(), me["email"]
        await state.broadcast({"type": "board", "bid": bid, "name": meta["name"]}, bid=bid)
    if "starred" in payload:
        stars = set(meta.get("starred") or [])
        stars.add(me["email"]) if payload["starred"] else stars.discard(me["email"])
        meta["starred"] = sorted(stars)
    boards.save_index(state.index)
    return board_public(meta, me)


@app.post("/api/boards/{bid}/duplicate")
async def duplicate_board(request: Request, bid: str):
    me = request.state.user
    if err := denied(access_of(bid, me)):
        return err
    src = json.loads(json.dumps(state.boards[bid]))
    # ids novos para não misturar resultados/variáveis com o original
    remap = {n["id"]: boards.new_id("n") for n in src.get("nodes", [])}
    for n in src.get("nodes", []):
        n["id"] = remap[n["id"]]
        if ndata(n).get("hookToken"):
            n["data"]["hookToken"] = boards.secrets.token_urlsafe(18)
    for e in src.get("edges", []):
        e["id"], e["source"], e["target"] = boards.new_id("e"), remap.get(e["source"], e["source"]), remap.get(e["target"], e["target"])
    txt = json.dumps(src)
    for old, new in remap.items():
        txt = txt.replace(f'"{old}"', f'"{new}"')
    nid = boards.new_id()
    now = time.time()
    state.index[nid] = {**state.index[bid], "id": nid, "name": f"{state.index[bid]['name']} (cópia)", "owner": me["email"],
                        "created": now, "updated": now, "updatedBy": me["email"], "starred": [], "opened": {},
                        "shares": {}, "views": {}}
    state.boards[nid] = json.loads(txt)
    state.save(nid)
    boards.save_index(state.index)
    state.reindex()
    return board_public(state.index[nid], me)


@app.delete("/api/boards/{bid}")
async def delete_board(request: Request, bid: str):
    me = request.state.user
    if bid not in state.index:
        return {"ok": True}
    if err := denied(access_of(bid, me), "owner"):
        return err
    state.index.pop(bid)
    state.boards.pop(bid, None)
    boards.save_index(state.index)
    boards.delete_files(bid)
    spaces.forget_board(bid)
    state.reindex()
    await state.broadcast({"type": "access", "bid": bid, "email": "*", "access": None}, bid=bid)
    return {"ok": True}


@app.post("/api/boards/{bid}/leave")
async def leave_board(request: Request, bid: str):
    """Tira um quadro compartilhado da sua lista (remove o seu acesso)."""
    me = request.state.user
    meta = state.index.get(bid)
    if meta and (meta.get("shares") or {}).pop(me["email"], None):
        boards.save_index(state.index)
        await broadcast_presence(bid)
    return {"ok": True}


# --------------------------------------------------------------------------- #
# Espaços (como no Miro): cada pessoa organiza os quadros em espaços e grupos
# --------------------------------------------------------------------------- #
spaces = Spaces()


def _visible_boards(me: dict) -> set[str]:
    return {bid for bid in state.index if access_of(bid, me)}


@app.get("/api/spaces")
async def list_spaces(request: Request):
    me = request.state.user
    return spaces.view(me["email"], _visible_boards(me))


@app.post("/api/spaces")
async def create_space(request: Request, payload: dict):
    """payload: {kind: 'space' | 'group', name, group?}"""
    me = request.state.user
    item = spaces.create(me["email"], "group" if payload.get("kind") == "group" else "space", payload.get("name") or "", payload.get("group"))
    return {"item": item, **spaces.view(me["email"], _visible_boards(me))}


@app.patch("/api/spaces/{item_id}")
async def update_space(request: Request, item_id: str, payload: dict):
    me = request.state.user
    try:
        spaces.update(me["email"], item_id, payload)
    except KeyError:
        return JSONResponse({"error": "Espaço não encontrado."}, status_code=404)
    return spaces.view(me["email"], _visible_boards(me))


@app.delete("/api/spaces/{item_id}")
async def delete_space(request: Request, item_id: str):
    me = request.state.user
    spaces.delete(me["email"], item_id)
    return spaces.view(me["email"], _visible_boards(me))


@app.post("/api/spaces/board")
async def space_board(request: Request, payload: dict):
    """Coloca um quadro num espaço (ou tira, com space = null)."""
    me = request.state.user
    bid = payload.get("board") or ""
    if not access_of(bid, me):
        return JSONResponse({"error": "Quadro não encontrado."}, status_code=404)
    try:
        spaces.put_board(me["email"], payload.get("space"), bid)
    except KeyError:
        return JSONResponse({"error": "Espaço não encontrado."}, status_code=404)
    return spaces.view(me["email"], _visible_boards(me))


@app.get("/api/users/directory")
async def users_directory(request: Request):
    """Pessoas com conta (para escolher com quem compartilhar)."""
    return [{"name": u["name"], "email": u["email"]} for u in auth.list_users()]


@app.get("/api/boards/{bid}/shares")
async def get_shares(request: Request, bid: str):
    me = request.state.user
    acc = access_of(bid, me)
    if err := denied(acc):
        return err
    meta = state.index[bid]
    online = {(i.get("user") or {}).get("email") for i in state.client_info.values() if i.get("bid") == bid}
    people = [{**user_brief(e), "role": r, "online": e in online}
              for e, r in sorted((meta.get("shares") or {}).items()) if e in auth.users]
    return {"owner": {**user_brief(meta.get("owner") or ""), "online": meta.get("owner") in online},
            "shares": people, "access": acc, "canManage": can_edit(acc), "board": meta["name"]}


@app.post("/api/boards/{bid}/shares")
async def set_share(request: Request, bid: str, payload: dict):
    """Convida / muda a permissão / remove. payload: {email, role: 'view' | 'edit' | ''}."""
    me = request.state.user
    if err := denied(access_of(bid, me), "edit"):
        return err
    meta = state.index[bid]
    email = (payload.get("email") or "").strip().lower()
    role = payload.get("role") or ""
    if email not in auth.users:
        return JSONResponse({"error": "Não existe conta com esse e-mail. Um administrador cria a conta em Usuários."}, status_code=400)
    if email == meta.get("owner"):
        return JSONResponse({"error": "Essa pessoa é a dona do quadro."}, status_code=400)
    if role not in ("view", "edit", ""):
        return JSONResponse({"error": "Permissão inválida."}, status_code=400)
    shares = meta.setdefault("shares", {})
    if role:
        shares[email] = role
    else:
        shares.pop(email, None)
    boards.save_index(state.index)
    await state.broadcast({"type": "access", "bid": bid, "email": email, "access": role or None}, bid=bid)
    for info in state.client_info.values():          # quem perdeu o acesso sai do quadro na hora
        if info.get("bid") == bid and info["user"]["email"] == email:
            info["access"] = role or None
            if not role:
                info["bid"] = None
    if not role:
        await broadcast_presence(bid)
    return await get_shares(request, bid)


@app.get("/api/boards/{bid}/diagram")
async def get_diagram(request: Request, bid: str):
    me = request.state.user
    if err := denied(access_of(bid, me)):
        return err
    _touch(bid, me, opened=True)
    d = state.boards[bid]
    ids = {n["id"] for n in d.get("nodes", [])}
    eids = {e["id"] for e in d.get("edges", [])}
    view = (state.index[bid].get("views") or {}).get(me["email"]) or d.get("viewport")
    return {**d, "viewport": view, "board": board_public(state.index[bid], me),
            "results": {k: v for k, v in state.results.items() if k in eids},
            "nodeResults": {k: v for k, v in state.node_results.items() if k in ids}}


def _after_change(bid: str, me: dict) -> None:
    # se a configuração de teste de uma conexão mudou, testa de novo imediatamente
    for edge in state.boards[bid].get("edges", []):
        sig = json.dumps((edge.get("data") or {}).get("check"), sort_keys=True)
        if state.signatures.get(edge["id"]) != sig:
            state.signatures[edge["id"]] = sig
            state.last_run[edge["id"]] = 0
    state.reindex()
    meta = state.index[bid]
    if time.time() - (meta.get("updated") or 0) > 5 or meta.get("updatedBy") != me["email"]:
        _touch(bid, me, changed=True)          # grava o índice no máx. a cada 5 s durante a edição
    else:
        meta["updated"] = time.time()


def apply_patch(bid: str, patch: dict, me: dict) -> dict:
    """Aplica só o que mudou (nós/conexões incluídos, alterados ou apagados).
    Duas pessoas mexendo em elementos diferentes não sobrescrevem uma à outra."""
    d = state.boards[bid]
    out: dict = {}
    for key in ("nodes", "edges"):
        part = patch.get(key) or {}
        items = d.setdefault(key, [])
        dels = {i for i in part.get("del") or [] if isinstance(i, str)}
        puts = [x for x in part.get("put") or [] if isinstance(x, dict) and isinstance(x.get("id"), str)]
        if not dels and not puts:
            continue
        if dels:
            items[:] = [x for x in items if x.get("id") not in dels]
        pos = {x["id"]: i for i, x in enumerate(items)}
        for it in puts:
            if it["id"] in pos:
                items[pos[it["id"]]] = it
            else:
                pos[it["id"]] = len(items)
                items.append(it)
        out[key] = {"put": puts, "del": sorted(dels)}
    if isinstance(patch.get("viewport"), dict):
        state.index[bid].setdefault("views", {})[me["email"]] = patch["viewport"]
        d["viewport"] = patch["viewport"]
        if not out:
            boards.save_index(state.index)
    if out:
        _after_change(bid, me)
    state.save_soon(bid)
    return out


@app.post("/api/boards/{bid}/patch")
async def patch_diagram(request: Request, bid: str, patch: dict):
    """Mesma coisa que a mensagem 'patch' do WebSocket (usado quando o WebSocket está desconectado)."""
    me = request.state.user
    if err := denied(access_of(bid, me), "edit"):
        return err
    changed = apply_patch(bid, patch, me)
    if changed:
        cid = request.headers.get("x-client-id")
        exclude = next((ws for ws, i in state.client_info.items() if i.get("cid") == cid), None)
        await state.broadcast({"type": "patch", "bid": bid, "from": cid, "by": me["name"], **changed}, bid=bid, exclude=exclude)
    return {"ok": True}


@app.put("/api/boards/{bid}/diagram")
async def put_diagram(request: Request, bid: str, diagram: dict):
    """Substitui o quadro inteiro (importar .json)."""
    me = request.state.user
    if err := denied(access_of(bid, me), "edit"):
        return err
    new = {"nodes": diagram.get("nodes", []), "edges": diagram.get("edges", []), "viewport": diagram.get("viewport")}
    changed = json.dumps({k: new[k] for k in ("nodes", "edges")}, sort_keys=True) != \
        json.dumps({k: state.boards[bid].get(k, []) for k in ("nodes", "edges")}, sort_keys=True)
    state.boards[bid] = new
    state.save(bid)
    if changed:
        _after_change(bid, me)
        await state.broadcast({"type": "diagram", "bid": bid, "nodes": new["nodes"], "edges": new["edges"], "by": me["name"]}, bid=bid)
    else:
        state.reindex()
    return {"ok": True}


# --------------------------------------------------------------------------- #
# Repositório de arquivos (nó)
# --------------------------------------------------------------------------- #
def _repo_node(request: Request, nid: str, need: str = "view"):
    node = state.node_map.get(nid)
    if not node or not is_store(node):
        return None, JSONResponse({"error": "Repositório não encontrado (aguarde 1 segundo para o quadro salvar)."}, status_code=404)
    return node, denied(access_of(state.node_board.get(nid), request.state.user), need)


def _repo_error(exc: Exception) -> JSONResponse:
    if isinstance(exc, repository.RepoError):
        return JSONResponse({"error": str(exc)}, status_code=400)
    return JSONResponse({"error": f"{type(exc).__name__}: {exc}"}, status_code=500)


@app.get("/api/repo/{nid}/files")
async def repo_files(request: Request, nid: str):
    node, err = _repo_node(request, nid)
    if err:
        return err
    if ndata(node).get("kind") == "storage" and not (ndata(node).get("folder") or "").strip():
        return {"folder": "", "kind": "local", "exists": False, "files": [], "total": 0, "size": 0, "noPath": True}
    try:
        return await asyncio.to_thread(repository.list_files, await resolved_store(node))
    except Exception as exc:  # noqa: BLE001
        return _repo_error(exc)


@app.get("/api/repo/{nid}/download")
async def repo_download(request: Request, nid: str, name: str):
    node, err = _repo_node(request, nid)
    if err:
        return err
    try:
        fname, content = await asyncio.to_thread(repository.download, await resolved_store(node), name)
    except Exception as exc:  # noqa: BLE001
        return _repo_error(exc)
    if isinstance(content, Path):
        return FileResponse(content, filename=fname)
    return Response(content, media_type="application/octet-stream",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(fname)}"})


@app.delete("/api/repo/{nid}/files")
async def repo_delete(request: Request, nid: str, name: str):
    node, err = _repo_node(request, nid, "edit")
    if err:
        return err
    try:
        node = await resolved_store(node)
        await asyncio.to_thread(repository.delete_file, node, name)
        return await asyncio.to_thread(repository.list_files, node)
    except Exception as exc:  # noqa: BLE001
        return _repo_error(exc)


@app.post("/api/repo/{nid}/open")
async def repo_open(request: Request, nid: str):
    """Abre a pasta no Explorer do computador onde o app.py roda."""
    node, err = _repo_node(request, nid, "edit")
    if err:
        return err
    try:
        return {"ok": True, "folder": await asyncio.to_thread(repository.open_folder, await resolved_store(node))}
    except Exception as exc:  # noqa: BLE001
        return _repo_error(exc)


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
    return Ctx(payload.get("nodes") or state.all_nodes(), payload.get("edges") or state.all_edges())


@app.post("/api/node/run")
async def node_run(payload: dict):
    """Executa o código Python / a query PostgreSQL de um nó (botão 'Executar')."""
    ctx = payload_ctx(payload)
    node = payload.get("node") or {}
    ctx.nodes[node.get("id")] = node
    try:
        return await run_node(node, ctx)
    except Exception as exc:  # noqa: BLE001 – sempre devolve uma resposta ao navegador
        import traceback
        traceback.print_exc()
        return _result("error", "ERRO", detail=f"Erro no servidor: {type(exc).__name__}: {exc}")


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


def presence(bid: str) -> list[dict]:
    seen, out = set(), []
    for info in state.client_info.values():
        if info.get("bid") != bid or info["cid"] in seen:
            continue
        seen.add(info["cid"])
        out.append({"cid": info["cid"], "name": info["user"]["name"], "email": info["user"]["email"], "access": info.get("access")})
    return out


async def broadcast_presence(bid: str) -> None:
    await state.broadcast({"type": "presence", "bid": bid, "users": presence(bid)}, bid=bid)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    """Status ao vivo + colaboração (como no Miro):
       join   → entra em um quadro (recebe os resultados e quem está online)
       patch  → alterações no quadro, repassadas a quem está com ele aberto
       cursor → posição do mouse / seleção, repassada aos outros"""
    user = auth.user_for(ws.cookies.get(COOKIE))
    if not user:
        await ws.close(code=4401)
        return
    await ws.accept()
    info = {"cid": uuid.uuid4().hex[:10], "user": user, "bid": None, "access": None}
    state.clients.add(ws)
    state.client_info[ws] = info
    try:
        while True:
            text = await ws.receive_text()
            if text == "ping":
                continue
            try:
                msg = json.loads(text)
            except ValueError:
                continue
            kind, bid = msg.get("type"), msg.get("bid")
            if kind == "join":
                acc = access_of(bid, user)
                if not acc:
                    await ws.send_json({"type": "access", "bid": bid, "email": user["email"], "access": None})
                    continue
                old = info["bid"]
                info.update(bid=bid, access=acc, cid=str(msg.get("cid") or info["cid"])[:40])
                d = state.boards.get(bid) or {}
                ids = {n["id"] for n in d.get("nodes", [])}
                eids = {e["id"] for e in d.get("edges", [])}
                await ws.send_json({"type": "snapshot", "bid": bid, "you": info["cid"], "access": acc,
                                    "results": {k: v for k, v in state.results.items() if k in eids},
                                    "nodeResults": {k: v for k, v in state.node_results.items() if k in ids}})
                if old and old != bid:
                    await broadcast_presence(old)
                await broadcast_presence(bid)
            elif kind == "patch" and bid and bid == info["bid"]:
                acc = access_of(bid, user)
                info["access"] = acc
                if not can_edit(acc):
                    await ws.send_json({"type": "error", "bid": bid, "error": "Você tem acesso só de visualização a este quadro."})
                    continue
                changed = apply_patch(bid, msg, user)
                if changed:
                    await state.broadcast({"type": "patch", "bid": bid, "from": info["cid"], "by": user["name"], **changed},
                                          bid=bid, exclude=ws)
            elif kind == "cursor" and info["bid"]:
                await state.broadcast({"type": "cursor", "bid": info["bid"], "cid": info["cid"], "name": user["name"],
                                       "email": user["email"], "x": msg.get("x"), "y": msg.get("y"),
                                       "sel": (msg.get("sel") or [])[:50]}, bid=info["bid"], exclude=ws)
    except WebSocketDisconnect:
        pass
    finally:
        state.clients.discard(ws)
        state.client_info.pop(ws, None)
        if info["bid"]:
            try:
                await broadcast_presence(info["bid"])
            except Exception:  # noqa: BLE001
                pass


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


if __name__ == "__main__":
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=False)
