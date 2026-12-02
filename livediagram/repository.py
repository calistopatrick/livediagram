"""
Nó "Repositório de arquivos": guarda os arquivos gerados pelos nós anteriores
(ex.: o Python que exporta o resultado de uma query para .txt/.csv) em uma pasta
e mostra a lista para baixar pelo navegador.

Campos do nó (data):
    {
      "folder":   "C:\\exportacoes\\equipe",   # vazio → <app>/repositorio/<nome do nó>
      "mode":     "copy" | "move" | "list",    # copiar, mover ou só listar a pasta
      "conflict": "version" | "replace",       # arquivo com mesmo nome: mantém os dois ou substitui
      "byDate":   true,                        # organiza em subpastas AAAA-MM-DD
      "pattern":  "*.txt;*.csv",               # filtro da lista (vazio = todos)
      "keep":     50                           # mantém só os N mais recentes (0 = todos)
    }

De onde vêm os arquivos: das variáveis dos nós anteriores — no Python,
`output = {"arquivo": r"C:\\...\\equipe.txt"}` (ou "arquivos": [...], "file", "path", "caminho").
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
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).parent
DEFAULT_ROOT = BASE_DIR / "repositorio"
FILE_KEYS = ("arquivos", "arquivo", "files", "file", "paths", "path", "caminhos", "caminho", "filepath", "filename")
MAX_LIST = 300


def slug(text: str) -> str:
    t = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^\w.-]+", "-", t).strip("-").lower() or "repositorio"


def folder_for(node: dict) -> Path:
    d = (node or {}).get("data") or {}
    raw = (d.get("folder") or "").strip().strip('"')
    if raw:
        p = Path(os.path.expandvars(os.path.expanduser(raw)))
        return p if p.is_absolute() else (BASE_DIR / p)
    return DEFAULT_ROOT / slug(d.get("label") or node.get("id") or "")


def _as_paths(value) -> list[str]:
    if isinstance(value, str):
        parts = [v.strip() for v in re.split(r"[\n;]", value) if v.strip()] if ("\n" in value or ";" in value) else [value.strip()]
        return [p for p in parts if p]
    if isinstance(value, (list, tuple)):
        out = []
        for v in value:
            if isinstance(v, str):
                out.append(v.strip())
            elif isinstance(v, dict):                       # [{"arquivo": "..."}]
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
    # nenhuma variável com nome conhecido: procura qualquer texto que seja um arquivo existente
    for label, values in upstream_vars:
        found = []
        for v in values.values():
            if isinstance(v, str) and len(v) < 400 and ("/" in v or "\\" in v):
                path = _resolve(v)
                if path.is_file() and path not in found:
                    found.append(path)
        if found:
            return found, label, []
    return [], None, []


def _unique(dest: Path) -> Path:
    if not dest.exists():
        return dest
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    cand = dest.with_name(f"{dest.stem}_{stamp}{dest.suffix}")
    i = 2
    while cand.exists():
        cand = dest.with_name(f"{dest.stem}_{stamp}_{i}{dest.suffix}")
        i += 1
    return cand


def store(node: dict, sources: list[Path]) -> list[Path]:
    d = node.get("data") or {}
    mode = d.get("mode") or "copy"
    root = folder_for(node)
    target_dir = root / datetime.now().strftime("%Y-%m-%d") if d.get("byDate") else root
    target_dir.mkdir(parents=True, exist_ok=True)
    saved = []
    for src in sources:
        dest = target_dir / src.name
        try:
            if dest.resolve() == src.resolve():          # o Python já gravou direto na pasta do repositório
                saved.append(dest)
                continue
        except OSError:
            pass
        if d.get("conflict") != "replace":
            dest = _unique(dest)
        if mode == "move":
            shutil.move(str(src), str(dest))
        else:
            shutil.copy2(str(src), str(dest))
        saved.append(dest)
    return saved


def _match(name: str, pattern: str) -> bool:
    pats = [p.strip() for p in re.split(r"[;,\s]+", pattern or "") if p.strip()]
    return not pats or any(fnmatch.fnmatch(name.lower(), p.lower()) for p in pats)


def list_files(node: dict) -> dict:
    d = node.get("data") or {}
    root = folder_for(node)
    if not root.exists():
        return {"folder": str(root), "exists": False, "files": [], "total": 0, "size": 0}
    items = []
    for p in root.rglob("*"):
        if p.is_file() and _match(p.name, d.get("pattern") or ""):
            try:
                st = p.stat()
            except OSError:
                continue
            items.append({"name": p.relative_to(root).as_posix(), "size": st.st_size, "modified": st.st_mtime})
    items.sort(key=lambda x: x["modified"], reverse=True)
    return {"folder": str(root), "exists": True, "files": items[:MAX_LIST], "total": len(items),
            "size": sum(i["size"] for i in items)}


def prune(node: dict) -> int:
    """Mantém só os N arquivos mais recentes (campo keep)."""
    try:
        keep = int((node.get("data") or {}).get("keep") or 0)
    except (TypeError, ValueError):
        keep = 0
    if keep <= 0:
        return 0
    root = folder_for(node)
    files = sorted((p for p in root.rglob("*") if p.is_file() and _match(p.name, (node.get("data") or {}).get("pattern") or "")),
                   key=lambda p: p.stat().st_mtime, reverse=True)
    removed = 0
    for p in files[keep:]:
        try:
            p.unlink()
            removed += 1
        except OSError:
            pass
    return removed


def safe_path(node: dict, name: str) -> Path | None:
    """Caminho de um arquivo DENTRO da pasta do repositório (bloqueia ../ e caminhos absolutos)."""
    root = folder_for(node).resolve()
    try:
        p = (root / name).resolve()
        p.relative_to(root)
    except (ValueError, OSError):
        return None
    return p if p.is_file() else None


def open_folder(node: dict) -> str:
    root = folder_for(node)
    root.mkdir(parents=True, exist_ok=True)
    if sys.platform.startswith("win"):
        os.startfile(str(root))  # type: ignore[attr-defined]  # noqa: S606
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(root)])  # noqa: S603, S607
    else:
        subprocess.Popen(["xdg-open", str(root)])  # noqa: S603, S607
    return str(root)


def human_size(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} GB"


def run(node: dict, upstream_vars: list[tuple[str, dict]]) -> dict:
    """Executa o nó no fluxo. Devolve dados para montar o resultado (status, label, detail, vars)."""
    d = node.get("data") or {}
    mode = d.get("mode") or "copy"
    start = time.perf_counter()
    root = folder_for(node)
    saved: list[Path] = []
    origin, missing = None, []
    if mode != "list":
        sources, origin, missing = files_from_vars(upstream_vars)
        if not sources:
            why = (f"O nó '{origin}' citou {', '.join(missing[:3])}, mas o arquivo não existe."
                   if missing else
                   "Nenhum nó anterior informou um arquivo. No Python use output = {\"arquivo\": caminho}.")
            return {"status": "error", "label": "SEM ARQUIVO", "detail": why, "folder": str(root),
                    "elapsed": (time.perf_counter() - start) * 1000}
        saved = store(node, sources)
    removed = prune(node)
    listing = list_files(node)
    elapsed = (time.perf_counter() - start) * 1000
    if mode == "list":
        label = f"REPO · {listing['total']} arquivo(s)"
        detail = f"Pasta {root} · {listing['total']} arquivo(s), {human_size(listing['size'])}."
    else:
        verb = "movido(s)" if mode == "move" else "salvo(s)"
        label = f"REPO · {len(saved)} {verb}"
        detail = (f"{len(saved)} arquivo(s) de '{origin}' {verb} em {saved[0].parent if saved else root}: "
                  + ", ".join(p.name for p in saved[:5]) + (" …" if len(saved) > 5 else "")
                  + f" · {listing['total']} no repositório ({human_size(listing['size'])})")
    if removed:
        detail += f" · {removed} antigo(s) apagado(s) (manter {d.get('keep')})"
    if missing:
        detail += f" · não encontrado(s): {', '.join(missing[:3])}"
    newest = saved[-1] if saved else (root / listing["files"][0]["name"] if listing["files"] else None)
    vars_ = {"pasta": str(root), "total_arquivos": listing["total"],
             "arquivos": [str(p) for p in saved] if saved else [str(root / f["name"]) for f in listing["files"][:20]]}
    if newest:
        vars_["arquivo"] = str(newest)
    return {"status": "online", "label": label, "detail": detail, "folder": str(root), "vars": vars_,
            "saved": [p.name for p in saved], "elapsed": elapsed, "listing": listing}
