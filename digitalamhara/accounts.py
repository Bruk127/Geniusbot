#!/usr/bin/env python3
"""Account-format resolver for the digitalamhara rig.

One place that turns any of the site's account shapes into a login pair.
The rig used to hardcode `nigus_micheal{n}_@gmail.com` in parallel.py; the
school hands out accounts in several patterns (and older batches are bare
addresses), so the pattern now lives in config.json under `account_format`
and every entry point resolves through here.

Accepted inputs, per token:

    nigus:396                 pool ref    -> pool template for that batch
    nigus_micheal396_@gmail.com  literal   -> used verbatim, password = itself
    arsemaabera95@gmail.com   literal   -> used verbatim, password = itself
    396                       bare n    -> default template
    {"email": ..., "password": ...}  mapping -> passed through

Template grammar: `{n}` is the account number, `{prefix}`/`{suffix}` optional.
A template without `{n}` is a constant (useful for one-off shared logins).

Password rule: `account_format.password`, default `{email}`. Anything else
template-expands with `email`, `n`, `label`, `local`, `domain` in scope.

CLI:
    python3 accounts.py expand 396 606 hotie:651
    python3 accounts.py expand --pool hotie 651 652
    python3 accounts.py list
    python3 accounts.py expand --pool nigus 1 2 3 --out numbers.txt --check
"""
from __future__ import annotations

import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "config.json")

LEGACY_TEMPLATE = "nigus_micheal{n}_@gmail.com"
POOL_REF = re.compile(r"^([A-Za-z][A-Za-z0-9_.-]*):(\d+)$")
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def load_config(path: str = CONFIG_PATH) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _format_config(cfg: dict | None = None) -> dict:
    cfg = cfg if cfg is not None else load_config()
    fmt = cfg.get("account_format") or {}
    return {
        "default": fmt.get("default") or LEGACY_TEMPLATE,
        "password": fmt.get("password") or "{email}",
        "pools": fmt.get("pools") or {},
    }


def _render(template: str, **fields) -> str:
    try:
        return template.format(**fields)
    except KeyError as e:
        raise SystemExit(f"account template {template!r} needs unknown field {e}")


def _password(fmt: dict, email: str, n: int | None, label: str) -> str:
    local, _, domain = email.partition("@")
    return _render(
        fmt["password"],
        email=email,
        n="" if n is None else n,
        label=label,
        local=local,
        domain=domain,
    )


def label_for(account_or_email) -> str:
    """Certificate filename stem: local part, trailing underscores trimmed."""
    email = account_or_email
    if isinstance(account_or_email, dict):
        email = account_or_email.get("email", "")
    if isinstance(email, int):
        return str(email)
    if "@" in str(email):
        return str(email).split("@", 1)[0].rstrip("_")
    return str(email).rstrip("_")


def expand(token, pool: str | None = None, cfg: dict | None = None) -> dict:
    """Resolve one token to {'email', 'password', 'number', 'label', 'pool'}."""
    fmt = _format_config(cfg)

    if isinstance(token, dict):
        email = token["email"]
        pw = token.get("password") or _password(fmt, email, None, label_for(email))
        return {"email": email, "password": pw, "number": None,
                "label": label_for(email), "pool": None}

    if isinstance(token, int):
        token = str(token)
    token = str(token).strip()
    if not token:
        raise SystemExit("empty account token")

    used_pool, number = None, None
    m = POOL_REF.match(token)
    if m:
        used_pool, number = m.group(1), int(m.group(2))
        template = fmt["pools"].get(used_pool)
        if not template:
            known = ", ".join(sorted(fmt["pools"])) or "(none configured)"
            raise SystemExit(f"unknown pool {used_pool!r} — pools: {known}")
    elif token.isdigit():
        number = int(token)
        used_pool = pool
        template = fmt["pools"].get(pool, fmt["default"]) if pool else fmt["default"]
        if pool and pool not in fmt["pools"]:
            known = ", ".join(sorted(fmt["pools"])) or "(none configured)"
            raise SystemExit(f"unknown pool {pool!r} — pools: {known}")
    elif EMAIL.match(token):
        return {"email": token,
                "password": _password(fmt, token, None, label_for(token)),
                "number": None, "label": label_for(token), "pool": None}
    else:
        raise SystemExit(f"cannot read account token {token!r} "
                         "(want 396, pool:396, or a full email)")

    email = _render(template, n=number, prefix="", suffix="")
    if not EMAIL.match(email):
        raise SystemExit(f"template {template!r} produced {email!r}, not an email")
    return {"email": email,
            "password": _password(fmt, email, number, label_for(email)),
            "number": number, "label": label_for(email), "pool": used_pool}


def expand_many(tokens, pool: str | None = None, cfg: dict | None = None) -> list[dict]:
    seen, out = set(), []
    for t in tokens:
        acc = expand(t, pool=pool, cfg=cfg)
        if acc["email"] in seen:
            print(f"[accounts] duplicate skipped: {acc['email']}", file=sys.stderr)
            continue
        seen.add(acc["email"])
        out.append(acc)
    return out


def read_numbers_file(path: str) -> list[str]:
    """One token per line; blank lines and # comments ignored."""
    tokens = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.split("#", 1)[0].strip()
            if line:
                tokens.append(line)
    return tokens


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__.strip())
        return 0

    cmd = argv[0]
    rest = argv[1:]

    if cmd == "list":
        fmt = _format_config()
        print(f"default: {fmt['default']}")
        print(f"password: {fmt['password']}")
        for name, tpl in sorted(fmt["pools"].items()):
            try:
                sample = _render(tpl, n=100, prefix="", suffix="")
            except SystemExit:
                sample = "(template needs fields)"
            print(f"  {name:14} {tpl:34} -> {sample}")
        return 0

    if cmd != "expand":
        print(f"unknown command {cmd!r}; see --help", file=sys.stderr)
        return 2

    pool, out_path, check = None, None, False
    tokens: list[str] = []
    i = 0
    while i < len(rest):
        a = rest[i]
        if a == "--pool" and i + 1 < len(rest):
            pool = rest[i + 1]; i += 2; continue
        if a == "--out" and i + 1 < len(rest):
            out_path = rest[i + 1]; i += 2; continue
        if a == "--check":
            check = True; i += 1; continue
        if a == "--numbers-file" and i + 1 < len(rest):
            tokens.extend(read_numbers_file(rest[i + 1])); i += 2; continue
        tokens.append(a); i += 1

    if not tokens:
        print("nothing to expand", file=sys.stderr)
        return 2

    accounts = expand_many(tokens, pool=pool)
    lines = [acc["email"] for acc in accounts]
    if out_path:
        with open(out_path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        print(f"wrote {len(lines)} accounts -> {out_path}")
    for acc in accounts:
        print(f"{acc['email']}\t{acc['password']}\tlabel={acc['label']}")

    if check:
        import requests
        cfg = load_config()
        base = cfg["site"].rstrip("/")
        bad = 0
        for acc in accounts:
            try:
                r = requests.post(f"{base}/login/token.php",
                                  data={"username": acc["email"],
                                        "password": acc["password"],
                                        "service": "moodle_mobile_app"},
                                  timeout=cfg.get("http_timeout", 90), verify=False)
                ok = "token" in r.text
                print(f"[check] {acc['email']}: {'LOGIN OK' if ok else 'no token'}")
                bad += 0 if ok else 1
            except Exception as e:
                print(f"[check] {acc['email']}: {e!r}")
                bad += 1
        return 1 if bad else 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
