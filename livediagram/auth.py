"""
Login do Live Diagram: usuários, senhas e sessões.

  • users.json     → usuários (senha guardada só como hash PBKDF2, nunca em texto)
  • sessions.json  → sessões ativas (guarda só o hash do token do cookie)
  • licencas.json  → total de licenças. Cada usuário criado usa uma licença; quem fica
                     sem licença não consegue entrar.

Os dois arquivos ficam fora do Git (.gitignore). Para recomeçar do zero
(ex.: esqueceu a senha do único administrador), apague o users.json.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import time
from pathlib import Path

BASE_DIR = Path(__file__).parent
USERS_FILE = BASE_DIR / "users.json"
SESSIONS_FILE = BASE_DIR / "sessions.json"
LICENSE_FILE = BASE_DIR / "licencas.json"
DEFAULT_LICENSES = 10
NO_LICENSE_MSG = "Não há licença disponível para o seu perfil. Fale com um administrador."


class LicenseError(Exception):
    """Sem licença (ao criar usuário, ao entrar ou ao reduzir o total)."""
COOKIE = "ld_session"
ITERATIONS = 200_000
SESSION_SHORT = 12 * 3600          # sem "lembrar de mim"
SESSION_LONG = 30 * 24 * 3600      # com "lembrar de mim"
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _hash_password(password: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS).hex()


def _token_key(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _read(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _write(path: Path, data) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


class Auth:
    def __init__(self) -> None:
        self.users: dict[str, dict] = _read(USERS_FILE, {})
        self.sessions: dict[str, dict] = _read(SESSIONS_FILE, {})
        self.failures: dict[str, list[float]] = {}   # e-mail → horários de tentativas erradas
        lic = _read(LICENSE_FILE, {})
        # instalação antiga: todos os usuários já existentes ficam com licença
        self.license_total = int(lic.get("total") or max(DEFAULT_LICENSES, len(self.users)))
        if not LICENSE_FILE.exists():
            _write(LICENSE_FILE, {"total": self.license_total})
        self._prune()

    # ------------------------------------------------------------------ licenças
    @staticmethod
    def licensed(u: dict | None) -> bool:
        return bool(u) and u.get("licensed", True) is not False

    def licenses(self) -> dict:
        used = sum(1 for u in self.users.values() if self.licensed(u))
        return {"total": self.license_total, "used": used, "available": max(0, self.license_total - used)}

    def set_license_total(self, total: int) -> dict:
        used = self.licenses()["used"]
        if total < used:
            raise LicenseError(f"Há {used} usuário(s) com licença. Remova licenças antes de reduzir o total para {total}.")
        if total > 100000:
            raise LicenseError("Total de licenças inválido.")
        self.license_total = total
        _write(LICENSE_FILE, {"total": total})
        return self.licenses()

    def set_licensed(self, email: str, on: bool) -> dict:
        u = self.users[email]
        if on and not self.licensed(u) and self.licenses()["available"] <= 0:
            lic = self.licenses()
            raise LicenseError(f"Sem licenças disponíveis ({lic['used']}/{lic['total']} em uso).")
        u["licensed"] = bool(on)
        _write(USERS_FILE, self.users)
        if not on:                               # derruba as sessões abertas: precisa entrar de novo
            self.sessions = {k: v for k, v in self.sessions.items() if v["email"] != email}
            _write(SESSIONS_FILE, self.sessions)
        return self.licenses()

    # ------------------------------------------------------------------ usuários
    def has_users(self) -> bool:
        return bool(self.users)

    @staticmethod
    def validate(name: str, email: str, password: str) -> str | None:
        if not (name or "").strip():
            return "Informe o seu nome."
        if not EMAIL_RE.match((email or "").strip()):
            return "E-mail inválido."
        if len(password or "") < 6:
            return "A senha precisa ter pelo menos 6 caracteres."
        return None

    def create_user(self, name: str, email: str, password: str, role: str = "user", licensed: bool = True) -> dict:
        email = email.strip().lower()
        if email in self.users:
            raise ValueError("Já existe uma conta com esse e-mail.")
        if licensed and self.licenses()["available"] <= 0:
            lic = self.licenses()
            raise LicenseError(f"Sem licenças disponíveis ({lic['used']}/{lic['total']} em uso). "
                               "Aumente o total ou tire a licença de alguém.")
        salt = secrets.token_bytes(16)
        self.users[email] = {"name": name.strip(), "email": email, "role": role, "licensed": bool(licensed),
                             "salt": salt.hex(), "hash": _hash_password(password, salt), "created": time.time()}
        _write(USERS_FILE, self.users)
        return self.public(self.users[email])

    def delete_user(self, email: str) -> None:
        self.users.pop(email.strip().lower(), None)
        self.sessions = {k: v for k, v in self.sessions.items() if v["email"] != email}
        _write(USERS_FILE, self.users)
        _write(SESSIONS_FILE, self.sessions)

    def set_password(self, email: str, password: str) -> None:
        u = self.users[email]
        salt = secrets.token_bytes(16)
        u["salt"], u["hash"] = salt.hex(), _hash_password(password, salt)
        _write(USERS_FILE, self.users)

    def check_password(self, email: str, password: str) -> dict | None:
        email = (email or "").strip().lower()
        now = time.time()
        recent = [t for t in self.failures.get(email, []) if now - t < 300]
        if len(recent) >= 5:
            raise PermissionError("Muitas tentativas. Aguarde 5 minutos e tente de novo.")
        u = self.users.get(email)
        ok = bool(u) and hmac.compare_digest(_hash_password(password or "", bytes.fromhex(u["salt"])), u["hash"])
        if not ok:
            self.failures[email] = recent + [now]
            return None
        self.failures.pop(email, None)
        return u

    @classmethod
    def public(cls, u: dict) -> dict:
        return {"name": u["name"], "email": u["email"], "role": u.get("role", "user"), "licensed": cls.licensed(u)}

    def list_users(self) -> list[dict]:
        return [self.public(u) for u in sorted(self.users.values(), key=lambda x: x.get("created", 0))]

    # ------------------------------------------------------------------ sessões
    def new_session(self, email: str, remember: bool) -> tuple[str, int]:
        token = secrets.token_urlsafe(32)
        ttl = SESSION_LONG if remember else SESSION_SHORT
        self.sessions[_token_key(token)] = {"email": email, "expires": time.time() + ttl}
        self._prune()
        _write(SESSIONS_FILE, self.sessions)
        return token, ttl

    def user_for(self, token: str | None) -> dict | None:
        if not token:
            return None
        s = self.sessions.get(_token_key(token))
        if not s or s["expires"] < time.time():
            return None
        u = self.users.get(s["email"])
        return self.public(u) if u and self.licensed(u) else None

    def end_session(self, token: str | None) -> None:
        if token and self.sessions.pop(_token_key(token), None):
            _write(SESSIONS_FILE, self.sessions)

    def _prune(self) -> None:
        now = time.time()
        self.sessions = {k: v for k, v in self.sessions.items() if v.get("expires", 0) > now}
