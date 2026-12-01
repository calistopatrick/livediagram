"""
Testes de conectividade usados pelas conexões (arestas) do diagrama.

Cada função devolve um dicionário padronizado:
    {
        "status":  "online" | "warning" | "offline" | "error",
        "label":   texto curto exibido na linha (ex.: "200 OK · 34 ms"),
        "code":    código HTTP (ou None),
        "latency": latência em ms (ou None),
        "detail":  mensagem detalhada,
        "checked_at": timestamp unix,
    }
"""
from __future__ import annotations

import asyncio
import platform
import re
import shutil
import time
from urllib.parse import urlparse

import httpx

SYSTEM = platform.system().lower()  # 'windows', 'linux', 'darwin'
_LATENCY_RE = re.compile(r"(?:time|tempo)\s*[=<]\s*([\d.,]+)\s*ms", re.IGNORECASE)
_HTTP_REASON = {
    200: "OK", 201: "Created", 202: "Accepted", 204: "No Content",
    301: "Moved", 302: "Found", 304: "Not Modified",
    400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
    405: "Method Not Allowed", 408: "Timeout", 429: "Too Many Requests",
    500: "Internal Error", 502: "Bad Gateway", 503: "Unavailable", 504: "Gateway Timeout",
}


def _result(status: str, label: str, *, code=None, latency=None, detail="") -> dict:
    return {
        "status": status,
        "label": label,
        "code": code,
        "latency": round(latency, 1) if latency is not None else None,
        "detail": detail,
        "checked_at": time.time(),
    }


def _clean_host(host: str) -> str:
    """Aceita 'http://10.0.0.1:8080/x' ou '10.0.0.1:22' e devolve só o host."""
    host = (host or "").strip()
    if "://" in host:
        host = urlparse(host).hostname or ""
    elif host.count(":") == 1:  # host:porta (não é IPv6)
        host = host.split(":")[0]
    return host.strip("[]/ ")


# --------------------------------------------------------------------------- #
# PING (ICMP) – usa o comando "ping" do sistema operacional
# --------------------------------------------------------------------------- #
async def check_ping(host: str, timeout: float = 2.0) -> dict:
    host = _clean_host(host)
    if not host:
        return _result("error", "SEM HOST", detail="Informe um IP/host no nó de destino ou na conexão.")

    if not shutil.which("ping"):
        # Ambiente sem ping (ex.: container mínimo) → cai para TCP na porta 80/443
        tcp = await check_tcp(host, 443, timeout)
        if tcp["status"] != "online":
            tcp = await check_tcp(host, 80, timeout)
        tcp["detail"] = "Comando ping indisponível; usado teste TCP. " + tcp["detail"]
        return tcp

    if SYSTEM == "windows":
        cmd = ["ping", "-n", "1", "-w", str(int(timeout * 1000)), host]
    elif SYSTEM == "darwin":
        cmd = ["ping", "-c", "1", "-t", str(max(1, int(timeout))), host]
    else:
        cmd = ["ping", "-c", "1", "-W", str(max(1, int(timeout))), host]

    start = time.perf_counter()
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
        )
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout + 2)
    except asyncio.TimeoutError:
        return _result("offline", "PING TIMEOUT", detail=f"{host} não respondeu em {timeout}s")
    except Exception as exc:  # noqa: BLE001
        return _result("error", "ERRO PING", detail=str(exc))

    elapsed = (time.perf_counter() - start) * 1000
    text = out.decode(errors="ignore")
    match = _LATENCY_RE.search(text)
    latency = float(match.group(1).replace(",", ".")) if match else elapsed

    # No Windows o ping pode retornar 0 com "Host de destino inacessível"; TTL= confirma resposta real.
    ok = proc.returncode == 0 and ("ttl=" in text.lower() if SYSTEM == "windows" else True)
    if ok:
        return _result("online", f"PING {latency:.0f} ms", latency=latency, detail=f"{host} respondeu")
    return _result("offline", "OFFLINE", detail=f"{host} não respondeu ao ping")


# --------------------------------------------------------------------------- #
# TCP – testa se uma porta está aberta (SSH 22, Postgres 5432, etc.)
# --------------------------------------------------------------------------- #
async def check_tcp(host: str, port: int | str, timeout: float = 3.0) -> dict:
    host = _clean_host(host)
    try:
        port = int(port)
    except (TypeError, ValueError):
        return _result("error", "PORTA?", detail="Porta inválida")
    if not host:
        return _result("error", "SEM HOST", detail="Informe um IP/host")

    start = time.perf_counter()
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout)
        latency = (time.perf_counter() - start) * 1000
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:  # noqa: BLE001
            pass
        return _result("online", f"TCP :{port} {latency:.0f} ms", latency=latency,
                       detail=f"Porta {port} aberta em {host}")
    except asyncio.TimeoutError:
        return _result("offline", f"TCP :{port} TIMEOUT", detail=f"Sem resposta de {host}:{port}")
    except OSError as exc:
        return _result("offline", f"TCP :{port} FECHADA", detail=str(exc))


# --------------------------------------------------------------------------- #
# HTTP – faz uma requisição e mostra o status code (200, 404, 500...)
# --------------------------------------------------------------------------- #
BODY_CONTENT_TYPES = {
    "json": "application/json",
    "xml": "text/xml; charset=utf-8",
    "form": "application/x-www-form-urlencoded",
    "text": "text/plain; charset=utf-8",
}


def build_request_parts(req: dict | None) -> dict:
    """Converte a config de requisição (auth/headers/body) em kwargs do httpx."""
    req = req or {}
    headers: dict[str, str] = {}
    params: dict[str, str] = {}
    auth = None

    for h in req.get("headers") or []:
        key = (h.get("key") or "").strip()
        if key and h.get("enabled", True) is not False:
            headers[key] = h.get("value") or ""

    a = req.get("auth") or {}
    kind = (a.get("type") or "none").lower()
    if kind == "bearer" and a.get("token"):
        token = str(a["token"]).strip()
        if token.lower().startswith("bearer "):   # evita "Bearer Bearer eyJ…"
            token = token[7:].strip()
        headers.setdefault("Authorization", f"Bearer {token}")
    elif kind == "basic" and (a.get("username") or a.get("password")):
        auth = (a.get("username") or "", a.get("password") or "")
    elif kind == "apikey" and a.get("keyName"):
        if (a.get("keyIn") or "header") == "query":
            params[a["keyName"]] = a.get("keyValue") or ""
        else:
            headers.setdefault(a["keyName"], a.get("keyValue") or "")

    content = None
    body_type = (req.get("bodyType") or "none").lower()
    if body_type != "none" and req.get("body"):
        content = req["body"].encode("utf-8")
        if not any(k.lower() == "content-type" for k in headers):
            headers["Content-Type"] = BODY_CONTENT_TYPES.get(body_type, "text/plain")

    return {"headers": headers, "params": params, "auth": auth, "content": content}


async def check_http(url: str, method: str = "GET", timeout: float = 5.0,
                     expected: str = "", verify_ssl: bool = True, request: dict | None = None) -> dict:
    url = (url or "").strip()
    if not url:
        return _result("error", "SEM URL", detail="Informe a URL na conexão ou no nó de destino")
    if " " in url:
        return _result("error", "URL INVÁLIDA", detail=f"A URL tem espaços: {url!r}. Informe só o endereço (https://…).")
    if "://" not in url:
        url = "http://" + url

    parts = build_request_parts(request)
    method = (method or "GET").upper()
    start = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=timeout, verify=verify_ssl, follow_redirects=False) as client:
            resp = await client.request(method, url, headers=parts["headers"], params=parts["params"] or None,
                                        auth=parts["auth"], content=parts["content"])
    except httpx.TimeoutException:
        return _result("offline", "TIMEOUT", detail=f"{url} não respondeu em {timeout}s")
    except httpx.HTTPError as exc:
        return _result("offline", "OFFLINE", detail=f"{type(exc).__name__}: {exc}")

    latency = (time.perf_counter() - start) * 1000
    code = resp.status_code
    label = f"{code} {_HTTP_REASON.get(code, resp.reason_phrase or '')}".strip() + f" · {latency:.0f} ms"

    if expected.strip():
        status = "online" if _matches_expected(code, expected) else "offline"
    elif code < 400:
        status = "online"
    elif code < 500:
        status = "warning"
    else:
        status = "offline"
    out = _result(status, label, code=code, latency=latency, detail=f"{method} {url} → {code}")
    try:
        body = resp.text
    except Exception:  # noqa: BLE001
        body = ""
    out["response"] = body[:1500]
    # campos internos (removidos antes de enviar ao navegador): usados para extrair o token
    out["_body"] = body[:200_000]
    out["_headers"] = dict(resp.headers)
    return out


# --------------------------------------------------------------------------- #
# Verificação leve ("cURL" / health check) – confirma que a API está no ar e
# aceitando conexões SEM executar a chamada real (sem body, sem token, sem POST).
#   mode = "connect" → só DNS + TCP + TLS (nenhuma requisição HTTP é feita)
#   mode = "head"    → além disso envia um HEAD sem autenticação
# --------------------------------------------------------------------------- #
async def check_light(url: str, mode: str = "connect", timeout: float = 5.0, verify_ssl: bool = True) -> dict:
    url = (url or "").strip()
    if not url:
        return _result("error", "SEM URL", detail="Informe a URL na conexão ou no nó de destino")
    if "://" not in url:
        url = "https://" + url
    parsed = urlparse(url)
    host = parsed.hostname or ""
    https = parsed.scheme == "https"
    port = parsed.port or (443 if https else 80)
    if not host:
        return _result("error", "URL?", detail=f"URL inválida: {url}")

    loop = asyncio.get_running_loop()
    steps = []
    t0 = time.perf_counter()
    try:
        await asyncio.wait_for(loop.getaddrinfo(host, port), timeout=timeout)
    except Exception as exc:  # noqa: BLE001
        return _result("offline", "DNS FALHOU", detail=f"Não foi possível resolver {host}: {exc}")
    t_dns = (time.perf_counter() - t0) * 1000
    steps.append(f"DNS {t_dns:.0f} ms")

    ssl_ctx = None
    if https:
        import ssl
        ssl_ctx = ssl.create_default_context()
        if not verify_ssl:
            ssl_ctx.check_hostname = False
            ssl_ctx.verify_mode = ssl.CERT_NONE
    t1 = time.perf_counter()
    try:
        _, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port, ssl=ssl_ctx, server_hostname=host if https else None),
            timeout=timeout)
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:  # noqa: BLE001
            pass
    except asyncio.TimeoutError:
        return _result("offline", "TIMEOUT", detail=f"{host}:{port} não respondeu em {timeout}s ({', '.join(steps)})")
    except OSError as exc:
        what = "TLS" if https and "SSL" in type(exc).__name__.upper() + str(exc).upper() else "TCP"
        return _result("offline", f"{what} FALHOU", detail=f"{host}:{port} – {exc}")
    t_conn = (time.perf_counter() - t1) * 1000
    steps.append(f"{'TCP+TLS' if https else 'TCP'} {t_conn:.0f} ms")
    total = (time.perf_counter() - t0) * 1000

    if mode != "head":
        return _result("online", f"UP · {total:.0f} ms", latency=total,
                       detail=f"{host}:{port} aceitando conexões ({', '.join(steps)}). Nenhuma requisição HTTP enviada.")

    t2 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=timeout, verify=verify_ssl, follow_redirects=False) as client:
            resp = await client.head(url)
    except httpx.HTTPError as exc:
        return _result("warning", f"UP · HEAD falhou", latency=total,
                       detail=f"Conexão OK ({', '.join(steps)}), mas o HEAD falhou: {type(exc).__name__}")
    t_head = (time.perf_counter() - t2) * 1000
    total = (time.perf_counter() - t0) * 1000
    code = resp.status_code
    steps.append(f"HEAD {code} {t_head:.0f} ms")
    # Sem token um 401/403/405 é esperado: o servidor está no ar e respondendo.
    status = "online" if code < 500 else "warning"
    return _result(status, f"UP · HEAD {code} · {total:.0f} ms", code=code, latency=total,
                   detail=f"{host} respondeu ({', '.join(steps)}). 401/403/405 sem token são normais aqui.")


# --------------------------------------------------------------------------- #
# Gera o comando cURL equivalente à requisição configurada
# --------------------------------------------------------------------------- #
def _sh_quote(s: str) -> str:
    return "'" + str(s).replace("'", "'\"'\"'") + "'"


def build_curl(url: str, method: str = "GET", request: dict | None = None, verify_ssl: bool = True,
               timeout: float = 10, light: bool = False) -> str:
    url = (url or "").strip()
    if url and "://" not in url:
        url = "http://" + url
    if light:   # health check: só cabeçalhos, sem body e sem autenticação
        return f"curl -sS -I --max-time {int(timeout)}{'' if verify_ssl else ' -k'} {_sh_quote(url)}"
    parts = build_request_parts(request)
    if parts["params"]:
        from urllib.parse import urlencode
        url += ("&" if "?" in url else "?") + urlencode(parts["params"])
    lines = [f"curl -sS -X {(method or 'GET').upper()} {_sh_quote(url)}"]
    if not verify_ssl:
        lines.append("-k")
    lines.append(f"--max-time {int(timeout)}")
    for k, v in parts["headers"].items():
        lines.append(f"-H {_sh_quote(f'{k}: {v}')}")
    if parts["auth"]:
        lines.append(f"-u {_sh_quote(':'.join(parts['auth']))}")
    if parts["content"]:
        lines.append(f"--data-raw {_sh_quote(parts['content'].decode('utf-8'))}")
    return " \\\n  ".join(lines)


def _matches_expected(code: int, expected: str) -> bool:
    """expected aceita '200', '200,204', '2xx', '2xx,301'."""
    for part in expected.replace(" ", "").split(","):
        if not part:
            continue
        if part.lower().endswith("xx") and part[0].isdigit():
            if str(code)[0] == part[0]:
                return True
        elif part.isdigit() and int(part) == code:
            return True
    return False


async def run_check(cfg: dict) -> dict:
    """Despacha um teste conforme cfg['type'] ∈ {ping, tcp, http, curl}."""
    kind = (cfg.get("type") or "").lower()
    timeout = float(cfg.get("timeout") or 3)
    if kind == "ping":
        return await check_ping(cfg.get("host", ""), timeout)
    if kind == "tcp":
        return await check_tcp(cfg.get("host", ""), cfg.get("port"), timeout)
    if kind == "http":
        return await check_http(cfg.get("url", ""), cfg.get("method", "GET"), timeout,
                                cfg.get("expected", ""), bool(cfg.get("verify_ssl", True)),
                                cfg.get("request"))
    if kind == "curl" and not (cfg.get("url") or "").strip() and cfg.get("host"):
        # nó sem URL (ex.: servidor só com IP) → testa a porta, se houver, ou faz ping
        if cfg.get("port"):
            res = await check_tcp(cfg["host"], cfg["port"], timeout)
        else:
            res = await check_ping(cfg["host"], timeout)
        res["detail"] = "Nó sem URL: " + ("porta TCP testada. " if cfg.get("port") else "usado ping. ") + res["detail"]
        return res
    if kind == "curl":
        return await check_light(cfg.get("url", ""), cfg.get("lightMode") or "connect",
                                 float(cfg.get("timeout") or 5), bool(cfg.get("verify_ssl", True)))
    return _result("error", "SEM TESTE", detail=f"Tipo de teste desconhecido: {kind!r}")
