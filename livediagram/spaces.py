"""
Espaços (como no Miro): cada pessoa organiza os quadros que vê em espaços, e os espaços em grupos.

spaces.json:
    {
      "<e-mail>": {
        "groups": {"g-…": {"id", "name", "collapsed": false, "created"}},
        "spaces": {"s-…": {"id", "name", "color", "group": "g-…" | null, "boards": ["<id do quadro>", …], "created"}}
      }
    }

Cada quadro fica em no máximo um espaço de cada pessoa. Excluir um espaço não exclui os quadros;
excluir um grupo deixa os espaços dele soltos.
"""
from __future__ import annotations

import json
import secrets
import time
from pathlib import Path

FILE = Path(__file__).parent / "spaces.json"
COLORS = ["#4262ff", "#16a34a", "#f59e0b", "#db2777", "#7c3aed", "#0891b2", "#dc2626", "#475569"]


class Spaces:
    def __init__(self) -> None:
        try:
            self.data: dict = json.loads(FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.data = {}

    def _save(self) -> None:
        tmp = FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(FILE)

    def of(self, email: str) -> dict:
        return self.data.setdefault(email, {"groups": {}, "spaces": {}})

    def view(self, email: str, visible_boards: set[str]) -> dict:
        mine = self.of(email)
        spaces = sorted(mine["spaces"].values(), key=lambda x: x.get("created", 0))
        groups = sorted(mine["groups"].values(), key=lambda x: x.get("created", 0))
        return {"groups": groups,
                "spaces": [{**sp, "boards": [b for b in sp.get("boards", []) if b in visible_boards]} for sp in spaces]}

    def create(self, email: str, kind: str, name: str, group: str | None = None) -> dict:
        mine = self.of(email)
        name = (name or "").strip()[:80]
        if kind == "group":
            gid = "g-" + secrets.token_hex(4)
            mine["groups"][gid] = {"id": gid, "name": name or "Novo grupo", "collapsed": False, "created": time.time()}
            self._save()
            return mine["groups"][gid]
        sid = "s-" + secrets.token_hex(4)
        color = COLORS[len(mine["spaces"]) % len(COLORS)]
        mine["spaces"][sid] = {"id": sid, "name": name or "Novo espaço", "color": color,
                               "group": group if group in mine["groups"] else None, "boards": [], "created": time.time()}
        self._save()
        return mine["spaces"][sid]

    def update(self, email: str, item_id: str, patch: dict) -> dict:
        mine = self.of(email)
        if item_id in mine["groups"]:
            g = mine["groups"][item_id]
            if (patch.get("name") or "").strip():
                g["name"] = patch["name"].strip()[:80]
            if "collapsed" in patch:
                g["collapsed"] = bool(patch["collapsed"])
            self._save()
            return g
        sp = mine["spaces"].get(item_id)
        if not sp:
            raise KeyError(item_id)
        if (patch.get("name") or "").strip():
            sp["name"] = patch["name"].strip()[:80]
        if patch.get("color") in COLORS:
            sp["color"] = patch["color"]
        if "group" in patch:
            sp["group"] = patch["group"] if patch["group"] in mine["groups"] else None
        self._save()
        return sp

    def delete(self, email: str, item_id: str) -> None:
        mine = self.of(email)
        if mine["groups"].pop(item_id, None):
            for sp in mine["spaces"].values():
                if sp.get("group") == item_id:
                    sp["group"] = None
        else:
            mine["spaces"].pop(item_id, None)
        self._save()

    def put_board(self, email: str, space_id: str | None, bid: str) -> None:
        """Coloca o quadro no espaço (tirando de qualquer outro). space_id None = tira de todos."""
        mine = self.of(email)
        if space_id and space_id not in mine["spaces"]:
            raise KeyError(space_id)
        for sp in mine["spaces"].values():
            if bid in sp.get("boards", []):
                sp["boards"].remove(bid)
        if space_id:
            mine["spaces"][space_id].setdefault("boards", []).append(bid)
        self._save()

    def forget_board(self, bid: str) -> None:
        changed = False
        for mine in self.data.values():
            for sp in mine.get("spaces", {}).values():
                if bid in sp.get("boards", []):
                    sp["boards"].remove(bid)
                    changed = True
        if changed:
            self._save()
