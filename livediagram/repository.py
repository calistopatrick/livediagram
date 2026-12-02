"""
Nós "Repositório de arquivos" e "Armazenamento": guardam os arquivos gerados pelos nós
anteriores (ex.: o Python que exporta uma query para .txt/.csv) num CAMINHO e mostram a
lista para baixar pelo navegador.

O caminho pode ser:
    Pasta local / rede   C:\\Exportacoes\\Equipe     \\\\servidor\\relatorios
    Azure Blob Storage   https://conta.blob.core.windows.net/container/pasta   (+ token SAS)
    AWS S3               s3://bucket/pasta                                      (+ access key / secret, ou credenciais do ambiente)
    S3 compatível        s3://bucket/pasta + endpoint (Google Cloud Storage com chave HMAC, MinIO, Cloudflare R2…)
                         gs://bucket/pasta já usa o endpoint do Google.

Campos do nó (data):
    tech      tipo de armazenamento (ver TECHS)
    folder    o caminho (vazio no Repositório → <app>/repositorio/<nome do nó>)
    source    'auto' (nó anterior mais próximo que informou arquivo) | <id de um nó> | 'none' (só lista o caminho)
    mode      'copy' | 'move'
    conflict  'version' (mantém os dois, adiciona data/hora) | 'replace'
    byDate    subpastas AAAA-MM-DD
    pattern   filtro da lista ("*.txt;*.csv")
    keep      mantém só os N mais recentes (0 = todos)
    sas                                     (Azure)
    accessKey, secretKey, region, endpoint  (S3)
"""
from __future__ import annotations

import fnmatch
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import quote, urlsplit

import httpx

BASE_DIR = Path(__file__).parent
DEFAULT_ROOT = BASE_DIR / "repositorio"
FILE_KEYS = ("arquivos", "arquivo", "files", "file", "paths", "path", "caminhos", "caminho", "filepath", "filename")
MAX_LIST = 300

LOCAL_TECHS = ("", "Pasta local", "File Share (SMB/NFS)", "NAS", "SAN", "Backup")
CLOUD_TECHS = {"Azure Blob Storage": "azure", "Blob Storage": "azure", "AWS S3": "s3", "S3": "s3",
               "S3 compatível (GCS, MinIO, R2)": "s3"}


class RepoError(Exception):
    """Erro com mensagem para o usuário."""


def slug(text: str) -> str:
    t = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^\w.-]+", "-", t).strip("-").lower() or "repositorio"


def backend_kind(d: dict) -> str:
    folder = (d.get("folder") or "").strip().lower()
    if folder.startswith(("s3://", "gs://")):
        return "s3"
    if ".blob.core.windows.net" in folder:
        return "azure"
    return CLOUD_TECHS.get(d.get("tech") or "", "local")


def _match(name: str, pattern: str) -> bool:
    pats = [p.strip() for p in re.split(r"[;,\s]+", pattern or "") if p.strip()]
    base = name.rsplit("/", 1)[-1].lower()
    return not pats or any(fnmatch.fnmatch(base, p.lower()) for p in pats)


def _stamped(name: str, i: int = 0) -> str:
    stem, dot, ext = name.rpartition(".")
    if not dot:
        stem, ext = name, ""
    s = datetime.now().strftime("%Y%m%d_%H%M%S") + (f"_{i}" if i else "")
    return f"{stem}_{s}" + (f".{ext}" if ext else "")


# --------------------------------------------------------------------------- #
# Backends: nomes são relativos ao caminho configurado, com "/" (ex.: "2026-12-02/equipe.txt")
# --------------------------------------------------------------------------- #
class LocalStore:
    kind = "local"

    def __init__(self, node: dict):
        d = node.get("data") or {}
        raw = (d.get("folder") or "").strip().strip('"')
        if raw:
            p = Path(os.path.expandvars(os.path.expanduser(raw)))
            self.root = p if p.is_absolute() else (BASE_DIR / p)
        else:
            self.root = DEFAULT_ROOT / slug(d.get("label") or node.get("id") or "")
        self.where = str(self.root)

    def list(self) -> list[dict]:
        if not self.root.exists():
            return []
        out = []
        for p in self.root.rglob("*"):
            if p.is_file():
                try:
                    st = p.stat()
                except OSError:
                    continue
                out.append({"name": p.relative_to(self.root).as_posix(), "size": st.st_size, "modified": st.st_mtime})
        return out

    @property
    def exists_root(self) -> bool:
        return self.root.exists()

    def exists(self, name: str) -> bool:
        return (self.root / name).exists()

    def put(self, src: Path, name: str, move: bool) -> None:
        dest = self.root / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            if dest.resolve() == src.resolve():          # o Python já gravou direto na pasta
                return
        except OSError:
            pass
        (shutil.move if move else shutil.copy2)(str(src), str(dest))

    def safe(self, name: str) -> Path:
        root = self.root.resolve()
        try:
            p = (root / name).resolve()
            p.relative_to(root)
        except (ValueError, OSError):
            raise RepoError("Arquivo fora do caminho do repositório.") from None
        if not p.is_file():
            raise RepoError("Arquivo não encontrado.")
        return p

    def delete(self, name: str) -> None:
        self.safe(name).unlink()

    def path_of(self, name: str) -> str:
        return str(self.root / name)


class AzureStore:
    """Azure Blob Storage com token SAS (sem SDK: REST direto)."""
    kind = "azure"

    def __init__(self, node: dict):
        d = node.get("data") or {}
        url = (d.get("folder") or "").strip()
        parts = urlsplit(url)
        segs = [s for s in parts.path.split("/") if s]
        if parts.scheme not in ("http", "https") or not segs:
            raise RepoError("Caminho do Azure inválido. Use https://<conta>.blob.core.windows.net/<container>/<pasta>")
        self.account_url = f"{parts.scheme}://{parts.netloc}"
        self.container = segs[0]
        self.prefix = "/".join(segs[1:])
        sas = (d.get("sas") or "").strip() or (parts.query or "")
        self.sas = sas.lstrip("?")
        if not self.sas:
            raise RepoError("Informe o token SAS do container (com permissões de leitura, escrita, lista e exclusão).")
        self.where = f"{self.account_url}/{self.container}/{self.prefix}".rstrip("/")
        self.client = httpx.Client(timeout=60)
        self.headers = {"x-ms-version": "2021-08-06"}

    def _key(self, name: str) -> str:
        return f"{self.prefix}/{name}" if self.prefix else name

    def _url(self, name: str) -> str:
        return f"{self.account_url}/{self.container}/{quote(self._key(name), safe='/')}?{self.sas}"

    def _check(self, r: httpx.Response, what: str) -> None:
        if r.status_code >= 300:
            code = re.search(r"<Code>(.*?)</Code>", r.text or "")
            raise RepoError(f"Azure recusou {what}: HTTP {r.status_code}{' ' + code.group(1) if code else ''}")

    @property
    def exists_root(self) -> bool:
        return True

    def list(self) -> list[dict]:
        out, marker = [], ""
        pre = f"{self.prefix}/" if self.prefix else ""
        while True:
            url = (f"{self.account_url}/{self.container}?restype=container&comp=list&prefix={quote(pre)}"
                   + (f"&marker={quote(marker)}" if marker else "") + f"&{self.sas}")
            r = self.client.get(url, headers=self.headers)
            self._check(r, "a lista de arquivos")
            root = ET.fromstring(r.content)
            for b in root.iter("Blob"):
                name = b.findtext("Name") or ""
                props = b.find("Properties")
                size = int(props.findtext("Content-Length") or 0) if props is not None else 0
                lm = props.findtext("Last-Modified") if props is not None else None
                out.append({"name": name[len(pre):], "size": size,
                            "modified": parsedate_to_datetime(lm).timestamp() if lm else 0})
            marker = root.findtext("NextMarker") or ""
            if not marker:
                return out

    def exists(self, name: str) -> bool:
        return self.client.head(self._url(name), headers=self.headers).status_code == 200

    def put(self, src: Path, name: str, move: bool) -> None:
        with open(src, "rb") as f:
            r = self.client.put(self._url(name), content=f.read(),
                                headers={**self.headers, "x-ms-blob-type": "BlockBlob", "Content-Type": "application/octet-stream"})
        self._check(r, f"o envio de {name}")
        if move:
            src.unlink()

    def delete(self, name: str) -> None:
        self._check(self.client.delete(self._url(name), headers=self.headers), f"a exclusão de {name}")

    def read(self, name: str) -> bytes:
        r = self.client.get(self._url(name), headers=self.headers)
        self._check(r, f"o download de {name}")
        return r.content

    def path_of(self, name: str) -> str:
        return f"{self.account_url}/{self.container}/{self._key(name)}"


class S3Store:
    """AWS S3 e compatíveis (Google Cloud Storage com chave HMAC, MinIO, Cloudflare R2…). Usa boto3."""
    kind = "s3"

    def __init__(self, node: dict):
        d = node.get("data") or {}
        raw = (d.get("folder") or "").strip()
        m = re.match(r"^(s3|gs)://([^/]+)/?(.*)$", raw, re.I)
        if not m:
            raise RepoError("Caminho do S3 inválido. Use s3://<bucket>/<pasta>")
        scheme, self.bucket, self.prefix = m.group(1).lower(), m.group(2), m.group(3).strip("/")
        endpoint = (d.get("endpoint") or "").strip() or ("https://storage.googleapis.com" if scheme == "gs" else None)
        try:
            import boto3  # noqa: PLC0415
        except ImportError:
            raise RepoError("Para S3 instale o boto3:  pip install boto3") from None
        from botocore.config import Config  # noqa: PLC0415
        self.s3 = boto3.client("s3", endpoint_url=endpoint, region_name=(d.get("region") or "").strip() or None,
                               config=Config(connect_timeout=8, read_timeout=60, retries={"max_attempts": 2}),
                               aws_access_key_id=(d.get("accessKey") or "").strip() or None,
                               aws_secret_access_key=(d.get("secretKey") or "").strip() or None)
        self.where = f"{scheme}://{self.bucket}/{self.prefix}".rstrip("/")

    def _key(self, name: str) -> str:
        return f"{self.prefix}/{name}" if self.prefix else name

    def _call(self, what, fn, *a, **kw):
        try:
            return fn(*a, **kw)
        except RepoError:
            raise
        except Exception as exc:  # noqa: BLE001
            msg = getattr(exc, "response", {}).get("Error", {}).get("Code") if hasattr(exc, "response") else None
            raise RepoError(f"S3 recusou {what}: {msg or type(exc).__name__}: {exc}") from None

    @property
    def exists_root(self) -> bool:
        return True

    def list(self) -> list[dict]:
        pre = f"{self.prefix}/" if self.prefix else ""
        out = []

        def run():
            for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=pre):
                for o in page.get("Contents", []):
                    if not o["Key"].endswith("/"):
                        out.append({"name": o["Key"][len(pre):], "size": o["Size"], "modified": o["LastModified"].timestamp()})
        self._call("a lista de arquivos", run)
        return out

    def exists(self, name: str) -> bool:
        try:
            self.s3.head_object(Bucket=self.bucket, Key=self._key(name))
            return True
        except Exception:  # noqa: BLE001
            return False

    def put(self, src: Path, name: str, move: bool) -> None:
        self._call(f"o envio de {name}", self.s3.upload_file, str(src), self.bucket, self._key(name))
        if move:
            src.unlink()

    def delete(self, name: str) -> None:
        self._call(f"a exclusão de {name}", self.s3.delete_object, Bucket=self.bucket, Key=self._key(name))

    def read(self, name: str) -> bytes:
        return self._call(f"o download de {name}", lambda: self.s3.get_object(Bucket=self.bucket, Key=self._key(name))["Body"].read())

    def path_of(self, name: str) -> str:
        return f"{self.where}/{name}"


def store_for(node: dict):
    kind = backend_kind(node.get("data") or {})
    return {"azure": AzureStore, "s3": S3Store}.get(kind, LocalStore)(node)


# --------------------------------------------------------------------------- #
# De onde vêm os arquivos
# --------------------------------------------------------------------------- #
def _as_paths(value) -> list[str]:
    if isinstance(value, str):
        parts = [v.strip() for v in re.split(r"[\n;]", value)] if ("\n" in value or ";" in value) else [value.strip()]
        return [p for p in parts if p]
    if isinstance(value, (list, tuple)):
        out = []
        for v in value:
            if isinstance(v, str):
                out.append(v.strip())
            elif isinstance(v, dict):
                out += [str(v[k]) for k in FILE_KEYS if isinstance(v.get(k), str)][:1]
        return [p for p in out if p]
    return []


def _resolve(p: str) -> Path:
    path = Path(os.path.expandvars(os.path.expanduser(p.strip().strip('"'))))
    return path if path.is_absolute() else (BASE_DIR / path)   # o Python roda com a pasta do app como diretório atual


def files_from_vars(upstream_vars: list[tuple[str, dict]]) -> tuple[list[Path], str | None, list[str]]:
    """upstream_vars: [(nome do nó, variáveis)] do mais próximo ao mais distante.
    Devolve (arquivos existentes, nó de origem, caminhos citados que não existem)."""
    for label, values in upstream_vars:
        found, missing = [], []
        for key in FILE_KEYS:
            for p in _as_paths(values.get(key)):
                path = _resolve(p)
                if path.is_file():
                    if path not in found:
                        found.append(path)
                else:
                    missing.append(p)
        if found or missing:
            return found, label, missing
    for label, values in upstream_vars:        # sem nome conhecido: qualquer texto que seja um arquivo existente
        found = []
        for v in values.values():
            if isinstance(v, str) and len(v) < 400 and ("/" in v or "\\" in v):
                path = _resolve(v)
                if path.is_file() and path not in found:
                    found.append(path)
        if found:
            return found, label, []
    return [], None, []


# --------------------------------------------------------------------------- #
# Operações
# --------------------------------------------------------------------------- #
def human_size(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} GB"


def list_files(node: dict) -> dict:
    d = node.get("data") or {}
    st = store_for(node)
    items = [i for i in st.list() if _match(i["name"], d.get("pattern") or "")]
    items.sort(key=lambda x: (x["modified"], x["name"]), reverse=True)
    return {"folder": st.where, "kind": st.kind, "exists": st.exists_root, "files": items[:MAX_LIST], "total": len(items),
            "size": sum(i["size"] for i in items)}


def store(node: dict, sources: list[Path], st=None) -> list[str]:
    d = node.get("data") or {}
    st = st or store_for(node)
    sub = datetime.now().strftime("%Y-%m-%d") + "/" if d.get("byDate") else ""
    saved = []
    for src in sources:
        name = sub + src.name
        if d.get("conflict") != "replace" and st.exists(name):
            i, cand = 0, sub + _stamped(src.name)
            while st.exists(cand):
                i += 1
                cand = sub + _stamped(src.name, i)
            name = cand
        st.put(src, name, move=d.get("mode") == "move")
        saved.append(name)
    return saved


def prune(node: dict, st=None, protect: set[str] | None = None) -> int:
    d = node.get("data") or {}
    try:
        keep = int(d.get("keep") or 0)
    except (TypeError, ValueError):
        keep = 0
    if keep <= 0:
        return 0
    st = st or store_for(node)
    protect = protect or set()
    files = sorted((i for i in st.list() if _match(i["name"], d.get("pattern") or "")),
                   key=lambda i: (i["name"] in protect, i["modified"], i["name"]), reverse=True)   # os que acabaram de chegar ficam
    removed = 0
    for f in files[keep:]:
        try:
            st.delete(f["name"])
            removed += 1
        except Exception:  # noqa: BLE001
            pass
    return removed


def delete_file(node: dict, name: str) -> None:
    store_for(node).delete(name)


def download(node: dict, name: str) -> tuple[str, Path | bytes]:
    """('arquivo.txt', Path local) ou ('arquivo.txt', bytes da nuvem)."""
    st = store_for(node)
    if isinstance(st, LocalStore):
        p = st.safe(name)
        return p.name, p
    if name.startswith("/") or ".." in name.split("/"):
        raise RepoError("Nome de arquivo inválido.")
    return name.rsplit("/", 1)[-1], st.read(name)


def open_folder(node: dict) -> str:
    st = store_for(node)
    if not isinstance(st, LocalStore):
        raise RepoError("Só dá para abrir no Explorer um caminho local ou de rede.")
    st.root.mkdir(parents=True, exist_ok=True)
    if sys.platform.startswith("win"):
        os.startfile(str(st.root))  # type: ignore[attr-defined]  # noqa: S606
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(st.root)])  # noqa: S603, S607
    else:
        subprocess.Popen(["xdg-open", str(st.root)])  # noqa: S603, S607
    return str(st.root)


def source_mode(d: dict) -> str:
    """'none' | 'auto' | <id do nó>."""
    if d.get("mode") == "list":                # versão anterior: "Só listar a pasta"
        return "none"
    return d.get("source") or "auto"


def run(node: dict, upstream_vars: list[tuple[str, dict]], origin_label: str | None = None) -> dict:
    """Executa o nó no fluxo. upstream_vars já filtrado pelo app conforme o campo 'source'."""
    d = node.get("data") or {}
    start = time.perf_counter()
    try:
        st = store_for(node)
        saved: list[str] = []
        missing: list[str] = []
        origin = None
        src_mode = source_mode(d)
        if src_mode != "none":
            sources, origin, missing = files_from_vars(upstream_vars)
            if not sources:
                if missing:
                    why = f"O nó '{origin}' citou {', '.join(missing[:3])}, mas o arquivo não existe."
                elif src_mode != "auto":
                    why = (f"O nó '{origin_label or src_mode}' não informou nenhum arquivo (ou ainda não executou). "
                           "No Python use output = {\"arquivo\": caminho}.")
                else:
                    why = "Nenhum nó anterior informou um arquivo. No Python use output = {\"arquivo\": caminho}."
                return {"status": "error", "label": "SEM ARQUIVO", "detail": why, "folder": st.where,
                        "elapsed": (time.perf_counter() - start) * 1000}
            saved = store(node, sources, st)
        removed = prune(node, st, set(saved))
        listing = list_files(node)
    except RepoError as exc:
        return {"status": "error", "label": "REPO ERRO", "detail": str(exc), "elapsed": (time.perf_counter() - start) * 1000}
    elapsed = (time.perf_counter() - start) * 1000
    where = listing["folder"]
    if src_mode == "none":
        label = f"REPO · {listing['total']} arquivo(s)"
        detail = f"{where} · {listing['total']} arquivo(s), {human_size(listing['size'])}."
    else:
        verb = "movido(s)" if d.get("mode") == "move" else "salvo(s)"
        label = f"REPO · {len(saved)} {verb}"
        detail = (f"{len(saved)} arquivo(s) de '{origin}' {verb} em {where}: "
                  + ", ".join(saved[:5]) + (" …" if len(saved) > 5 else "")
                  + f" · {listing['total']} no caminho ({human_size(listing['size'])})")
    if removed:
        detail += f" · {removed} antigo(s) apagado(s) (manter {d.get('keep')})"
    if missing:
        detail += f" · não encontrado(s): {', '.join(missing[:3])}"
    newest = saved[-1] if saved else (listing["files"][0]["name"] if listing["files"] else None)
    vars_ = {"pasta": where, "total_arquivos": listing["total"],
             "arquivos": [st.path_of(n) for n in saved] if saved else [st.path_of(f["name"]) for f in listing["files"][:20]]}
    if newest:
        vars_["arquivo"] = st.path_of(newest)
    return {"status": "online", "label": label, "detail": detail, "folder": where, "vars": vars_,
            "saved": saved, "elapsed": elapsed, "listing": listing}
