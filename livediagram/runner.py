"""
Execução de código e queries a partir dos nós do diagrama.

  • run_python(code, ctx)   → roda o código em um processo Python separado
  • run_postgres(cfg)       → executa uma query no PostgreSQL (driver pg8000)

Ambos devolvem o mesmo formato de resultado dos testes (status/label/detail…)
mais "vars" (variáveis para os próximos nós) e a saída da execução.
"""
from __future__ import annotations

import datetime as _dt
import decimal
import json
import os
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

from checks import _result

BASE_DIR = Path(__file__).parent
MAX_OUTPUT = 20_000
MAX_ROWS = 500

# Script "casca": disponibiliza `ctx` (variáveis dos nós anteriores) e,
# ao final, grava o dicionário `output` para os próximos nós.
_WRAPPER = r'''
import json, os, sys
ctx = json.loads(os.environ.get("LIVEDIAGRAM_CTX") or "{}")
_g = {"__name__": "__main__", "ctx": ctx}
_code = open(sys.argv[1], encoding="utf-8").read()
try:
    exec(compile(_code, "codigo.py", "exec"), _g)
finally:
    _out = _g.get("output")
    if _out is not None:
        if not isinstance(_out, dict):
            _out = {"output": _out}
        try:
            with open(sys.argv[2], "w", encoding="utf-8") as f:
                json.dump(_out, f, ensure_ascii=False, default=str)
        except Exception as e:
            print("[livediagram] output não pôde ser salvo:", e, file=sys.stderr)
'''


def _run_python_sync(code: str, ctx: dict, timeout: float) -> dict:
    tmp = Path(tempfile.gettempdir())
    rid = uuid.uuid4().hex
    code_file, out_file, wrap_file = tmp / f"ld_{rid}.py", tmp / f"ld_{rid}.json", tmp / f"ld_{rid}_wrap.py"
    code_file.write_text(code, encoding="utf-8")
    wrap_file.write_text(_WRAPPER, encoding="utf-8")
    env = {**os.environ, "LIVEDIAGRAM_CTX": json.dumps(ctx, ensure_ascii=False, default=str),
           "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
    start = time.perf_counter()
    try:
        proc = subprocess.run([sys.executable, "-u", str(wrap_file), str(code_file), str(out_file)],
                              capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=timeout, cwd=str(BASE_DIR), env=env)
        elapsed = (time.perf_counter() - start) * 1000
        output = None
        if out_file.exists():
            try:
                output = json.loads(out_file.read_text(encoding="utf-8"))
            except ValueError:
                output = None
        return {"code": proc.returncode, "stdout": proc.stdout, "stderr": proc.stderr,
                "elapsed": elapsed, "output": output, "timeout": False}
    except subprocess.TimeoutExpired as exc:
        return {"code": None, "stdout": (exc.stdout or "") if isinstance(exc.stdout, str) else "",
                "stderr": "", "elapsed": timeout * 1000, "output": None, "timeout": True}
    finally:
        for f in (code_file, out_file, wrap_file):
            try:
                f.unlink()
            except OSError:
                pass


async def run_python(code: str, ctx: dict, timeout: float = 30) -> dict:
    import asyncio
    if not (code or "").strip():
        return _result("error", "SEM CÓDIGO", detail="Escreva o código Python no nó.")
    r = await asyncio.to_thread(_run_python_sync, code, ctx, timeout)
    stdout = (r["stdout"] or "")[-MAX_OUTPUT:]
    stderr = (r["stderr"] or "")[-MAX_OUTPUT:]
    if r["timeout"]:
        res = _result("offline", "PY TIMEOUT", latency=r["elapsed"], detail=f"O código passou de {timeout:.0f}s e foi interrompido.")
    elif r["code"] == 0:
        res = _result("online", f"PY OK · {r['elapsed']:.0f} ms", latency=r["elapsed"], detail="Código executado sem erros.")
    else:
        last = (stderr.strip().splitlines() or ["erro"])[-1]
        res = _result("offline", "PY ERRO", latency=r["elapsed"], detail=last)
    res.update(stdout=stdout, stderr=stderr, exitCode=r["code"], vars=r["output"] or {})
    return res


# --------------------------------------------------------------------------- #
# JavaScript (Node.js) – mesmo esquema do Python: `ctx` entra, `output` sai
# --------------------------------------------------------------------------- #
_JS_HEAD = """const ctx = JSON.parse(process.env.LIVEDIAGRAM_CTX || "{}");
var output;
function __ldSave() {
  if (output === undefined) return;
  const out = (output !== null && typeof output === "object" && !Array.isArray(output)) ? output : { output };
  try { require("fs").writeFileSync(process.argv[2], JSON.stringify(out)); }
  catch (e) { console.error("[livediagram] output não pôde ser salvo:", e.message); }
}
(async () => {
"""
_JS_TAIL = """
})().then(__ldSave).catch((e) => { console.error(e && e.stack ? e.stack : String(e)); __ldSave(); process.exitCode = 1; });
"""


def _run_js_sync(code: str, ctx: dict, timeout: float) -> dict:
    import shutil
    node = shutil.which("node")
    if not node:
        return {"missing": True}
    tmp = Path(tempfile.gettempdir())
    rid = uuid.uuid4().hex
    js_file, out_file = tmp / f"ld_{rid}.cjs", tmp / f"ld_{rid}.json"
    js_file.write_text(_JS_HEAD + code + _JS_TAIL, encoding="utf-8")
    env = {**os.environ, "LIVEDIAGRAM_CTX": json.dumps(ctx, ensure_ascii=False, default=str)}
    start = time.perf_counter()
    try:
        proc = subprocess.run([node, str(js_file), str(out_file)], capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout, cwd=str(BASE_DIR), env=env)
        elapsed = (time.perf_counter() - start) * 1000
        output = None
        if out_file.exists():
            try:
                output = json.loads(out_file.read_text(encoding="utf-8"))
            except ValueError:
                output = None
        stderr = proc.stderr.replace(str(js_file), "codigo.js")
        return {"code": proc.returncode, "stdout": proc.stdout, "stderr": stderr,
                "elapsed": elapsed, "output": output, "timeout": False}
    except subprocess.TimeoutExpired:
        return {"code": None, "stdout": "", "stderr": "", "elapsed": timeout * 1000, "output": None, "timeout": True}
    finally:
        for f in (js_file, out_file):
            try:
                f.unlink()
            except OSError:
                pass


async def run_javascript(code: str, ctx: dict, timeout: float = 30) -> dict:
    import asyncio
    if not (code or "").strip():
        return _result("error", "SEM CÓDIGO", detail="Escreva o código JavaScript no nó.")
    r = await asyncio.to_thread(_run_js_sync, code, ctx, timeout)
    if r.get("missing"):
        res = _result("error", "SEM NODE.JS", detail="Node.js não encontrado. Instale em https://nodejs.org e abra o terminal de novo.")
        res.update(stdout="", stderr="", vars={})
        return res
    stdout, stderr = (r["stdout"] or "")[-MAX_OUTPUT:], (r["stderr"] or "")[-MAX_OUTPUT:]
    if r["timeout"]:
        res = _result("offline", "JS TIMEOUT", latency=r["elapsed"], detail=f"O código passou de {timeout:.0f}s e foi interrompido.")
    elif r["code"] == 0:
        res = _result("online", f"JS OK · {r['elapsed']:.0f} ms", latency=r["elapsed"], detail="Código executado sem erros.")
    else:
        lines = [l for l in stderr.strip().splitlines() if l.strip()]
        last = next((l for l in lines if "Error" in l), lines[-1] if lines else "erro")
        res = _result("offline", "JS ERRO", latency=r["elapsed"], detail=last.strip())
    res.update(stdout=stdout, stderr=stderr, exitCode=r["code"], vars=r["output"] or {})
    return res


# --------------------------------------------------------------------------- #
# PostgreSQL
# --------------------------------------------------------------------------- #
def _jsonable(v):
    if isinstance(v, (str, int, float, bool)) or v is None:
        return v
    if isinstance(v, decimal.Decimal):
        return float(v)
    if isinstance(v, (_dt.date, _dt.datetime, _dt.time)):
        return v.isoformat()
    if isinstance(v, (bytes, bytearray, memoryview)):
        return bytes(v).hex()
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    if isinstance(v, dict):
        return {k: _jsonable(x) for k, x in v.items()}
    return str(v)


def _split_host(host: str, port) -> tuple[str, int]:
    """Aceita 'localhost', 'localhost:5432' ou 'postgres://usuario@host:5432/db' no campo Host."""
    h = (host or "").strip()
    if "://" in h:
        from urllib.parse import urlparse
        u = urlparse(h)
        return u.hostname or "localhost", int(u.port or port or 5432)
    if h.count(":") == 1:
        h, _, p = h.partition(":")
        if p.strip().isdigit():
            return h.strip() or "localhost", int(p)
    try:
        return h or "localhost", int(port or 5432)
    except (TypeError, ValueError):
        return h or "localhost", 5432


def _explain(text: str, host: str, port: int, ssl_on: bool) -> str:
    """Traduz os erros mais comuns de conexão (inclusive Postgres no Docker)."""
    low = text.lower()
    if "refuses ssl" in low:
        return ("O servidor não aceita SSL (o Postgres padrão do Docker vem sem SSL). "
                "No nó, deixe o campo SSL vazio.")
    if "can't create a connection" in low or "connection refused" in low or "timed out" in low:
        return (f"Não consegui conectar em {host}:{port}. Verifique: 1) o container está rodando (docker ps); "
                f"2) a porta foi publicada (docker run -p {port}:5432 … ou 'ports: - \"{port}:5432\"' no compose); "
                "3) se o app NÃO roda no Docker, use host 'localhost' ou '127.0.0.1' (o nome do container só funciona dentro da rede do Docker).")
    if "password authentication failed" in low or "28p01" in low:
        return "Usuário ou senha incorretos (veja POSTGRES_USER / POSTGRES_PASSWORD do container)."
    if "does not exist" in low and "database" in low:
        return text + " — confira o campo Database (padrão do Docker: postgres ou o valor de POSTGRES_DB)."
    if "getaddrinfo" in low or "name or service not known" in low or "nodename nor servname" in low:
        return f"Host '{host}' não encontrado. Use 'localhost' para um container com a porta publicada."
    return text


def _run_postgres_sync(cfg: dict) -> dict:
    try:
        import pg8000.native as pg
    except Exception as exc:  # noqa: BLE001
        return {"error": f"Driver do PostgreSQL não instalado ({type(exc).__name__}). No terminal rode:  pip install pg8000",
                "missing": True}
    host, port = _split_host(cfg.get("host"), cfg.get("port"))
    conn = None
    start = time.perf_counter()
    try:
        ssl_ctx = None
        if cfg.get("ssl"):
            import ssl
            ssl_ctx = ssl.create_default_context()
            if cfg.get("ssl") == "noverify":
                ssl_ctx.check_hostname = False
                ssl_ctx.verify_mode = ssl.CERT_NONE
        timeout = float(cfg.get("timeout") or 30)
        conn = pg.Connection(user=cfg.get("user") or "postgres", password=cfg.get("password") or None,
                             host=host, port=port,
                             database=cfg.get("database") or None, timeout=min(timeout, 10),
                             ssl_context=ssl_ctx, application_name="livediagram")
        conn.run(f"SET statement_timeout = {int(float(cfg.get('timeout') or 30) * 1000)}")
        readonly = cfg.get("readonly", True)
        if readonly:
            conn.run("START TRANSACTION READ ONLY")
        rows = conn.run(cfg["query"])
        cols = [c["name"] for c in (conn.columns or [])]
        affected = conn.row_count
        if readonly:
            conn.run("ROLLBACK")
        elapsed = (time.perf_counter() - start) * 1000
        rows = rows or []
        return {"columns": cols, "rows": [[_jsonable(v) for v in r] for r in rows[:MAX_ROWS]],
                "total": len(rows), "affected": affected, "elapsed": elapsed}
    except Exception as exc:  # noqa: BLE001
        msg = exc.args[0] if exc.args and isinstance(exc.args[0], dict) else None
        if msg:   # erro do servidor PostgreSQL: {'S': 'ERROR', 'M': 'mensagem', ...}
            text = msg.get("M", str(exc))
            if msg.get("H"):
                text += f" (dica: {msg['H']})"
        else:
            text = f"{type(exc).__name__}: {exc}"
        return {"error": _explain(text, host, port, bool(cfg.get("ssl"))), "elapsed": (time.perf_counter() - start) * 1000}
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass


async def run_postgres(cfg: dict) -> dict:
    import asyncio
    if not (cfg.get("query") or "").strip():
        return _result("error", "SEM QUERY", detail="Escreva a query no nó do banco.")
    if not cfg.get("host"):
        return _result("error", "SEM HOST", detail="Informe o host do banco no nó.")
    r = await asyncio.to_thread(_run_postgres_sync, cfg)
    if "error" in r:
        res = _result("error" if r.get("missing") else "offline", "SQL ERRO", latency=r.get("elapsed"), detail=r["error"])
        res.update(columns=[], rows=[], vars={})
        return res
    n = r["total"]
    if r["columns"]:
        label = f"SQL {n} linha{'s' if n != 1 else ''} · {r['elapsed']:.0f} ms"
        detail = f"{n} linha(s) retornada(s)" + (f" (mostrando {MAX_ROWS})" if n > MAX_ROWS else "")
    else:
        label = f"SQL OK · {r['elapsed']:.0f} ms"
        detail = f"Comando executado ({r['affected']} linha(s) afetada(s))"
    if cfg.get("readonly", True):
        detail += " · somente leitura"
    res = _result("online", label, latency=r["elapsed"], detail=detail)
    first = dict(zip(r["columns"], r["rows"][0])) if r["rows"] else {}
    res.update(columns=r["columns"], rows=r["rows"], total=n,
               vars={**first, "rows": [dict(zip(r["columns"], row)) for row in r["rows"][:100]], "rowcount": n})
    return res
