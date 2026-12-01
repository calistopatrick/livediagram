"""
Variáveis entre nós do fluxo.

Um nó pode *produzir* variáveis:
  • API / serviço  → extraídas da resposta (ex.: token = access_token do JSON)
  • Python          → o dicionário `output` definido no código
  • PostgreSQL      → as colunas da primeira linha do resultado

Outros nós/conexões *usam* essas variáveis escrevendo {{nome}} em qualquer campo
(URL, headers, token, body, query). Formatos aceitos:
  {{token}}                    → procura nos nós anteriores (o mais próximo vence)
  {{API - Autenticação.token}} → de um nó específico (pelo nome ou id)
  {{env.MINHA_SENHA}}          → variável de ambiente do sistema
"""
from __future__ import annotations

import json
import os
import re

TEMPLATE_RE = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")
TOKEN_KEYS = ("access_token", "accesstoken", "token", "id_token", "idtoken", "jwt",
              "auth_token", "authtoken", "bearer", "bearertoken", "accessjwt")
_PATH_RE = re.compile(r"[^.\[\]]+|\[(\d+)\]")


# --------------------------------------------------------------------------- #
# Extração
# --------------------------------------------------------------------------- #
def json_path(data, path: str):
    """'data.token', 'result[0].id', '$.access_token' → valor (ou None)."""
    path = (path or "").strip()
    if path.startswith("$"):
        path = path[1:].lstrip(".")
    cur = data
    for m in _PATH_RE.finditer(path):
        if cur is None:
            return None
        if m.group(1) is not None:                       # [n]
            idx = int(m.group(1))
            cur = cur[idx] if isinstance(cur, list) and -len(cur) <= idx < len(cur) else None
        else:
            key = m.group(0)
            if isinstance(cur, dict):
                if key in cur:
                    cur = cur[key]
                else:                                    # ignora maiúsculas/minúsculas
                    cur = next((v for k, v in cur.items() if k.lower() == key.lower()), None)
            elif isinstance(cur, list) and key.isdigit():
                i = int(key)
                cur = cur[i] if i < len(cur) else None
            else:
                return None
    return cur


def find_token(data, depth: int = 0):
    """Procura automaticamente um token no JSON (access_token, token, jwt…)."""
    if depth > 6:
        return None
    if isinstance(data, dict):
        for k, v in data.items():
            if k.lower().replace("-", "_") in TOKEN_KEYS and isinstance(v, str) and len(v) >= 8:
                return v
        for v in data.values():
            found = find_token(v, depth + 1)
            if found:
                return found
    elif isinstance(data, list):
        for v in data[:20]:
            found = find_token(v, depth + 1)
            if found:
                return found
    return None


def extract_from_http(body: str, headers: dict, rules: list | None, auto_token: bool = True) -> dict:
    """Aplica as regras [{name, path}] na resposta HTTP.
    path pode ser um caminho JSON ou 'header:Nome-Do-Header'."""
    try:
        data = json.loads(body) if body and body.lstrip()[:1] in "{[" else None
    except ValueError:
        data = None
    lower_headers = {k.lower(): v for k, v in (headers or {}).items()}
    out: dict = {}
    for rule in rules or []:
        name = (rule.get("name") or "").strip()
        path = (rule.get("path") or "").strip()
        if not name:
            continue
        if path.lower().startswith("header:"):
            val = lower_headers.get(path[7:].strip().lower())
        elif path:
            val = json_path(data, path) if data is not None else None
        else:
            val = find_token(data) if data is not None else None
        if val is not None:
            out[name] = val
    if auto_token and "token" not in out:
        tok = find_token(data) if data is not None else None
        if not tok:   # alguns serviços devolvem o token em um header
            for h in ("authorization", "x-auth-token", "x-access-token", "token"):
                if lower_headers.get(h):
                    tok = lower_headers[h]
                    break
        if not tok and body and re.fullmatch(r"\s*\"?[\w-]+\.[\w-]+\.[\w-]+\"?\s*", body):
            tok = body.strip().strip('"')        # resposta é o próprio JWT
        if tok:
            if isinstance(tok, str) and tok.lower().startswith("bearer "):
                tok = tok[7:].strip()
            out["token"] = tok
    return out


# --------------------------------------------------------------------------- #
# Substituição de {{variáveis}}
# --------------------------------------------------------------------------- #
def template_names(obj) -> set[str]:
    names: set[str] = set()
    if isinstance(obj, str):
        names.update(m.group(1) for m in TEMPLATE_RE.finditer(obj))
    elif isinstance(obj, dict):
        for v in obj.values():
            names |= template_names(v)
    elif isinstance(obj, list):
        for v in obj:
            names |= template_names(v)
    return names


def render(obj, values: dict):
    """Troca {{nome}} pelos valores resolvidos. Desconhecidos ficam como estão."""
    if isinstance(obj, str):
        def sub(m):
            key = m.group(1)
            if key not in values:
                return m.group(0)
            v = values[key]
            return v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, default=str)
        return TEMPLATE_RE.sub(sub, obj)
    if isinstance(obj, dict):
        return {k: render(v, values) for k, v in obj.items()}
    if isinstance(obj, list):
        return [render(v, values) for v in obj]
    return obj


def split_name(name: str) -> tuple[str | None, str]:
    """'API Auth.token' → ('API Auth', 'token'); 'token' → (None, 'token')."""
    if name.startswith("env."):
        return "env", name[4:]
    if "." in name:
        node, var = name.rsplit(".", 1)
        return node.strip(), var.strip()
    return None, name.strip()


def env_value(var: str):
    return os.environ.get(var)


def mask(value) -> str:
    s = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    if len(s) <= 16:
        return s
    return f"{s[:10]}…{s[-4:]} ({len(s)} caracteres)"
