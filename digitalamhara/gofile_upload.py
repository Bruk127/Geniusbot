#!/usr/bin/env python3
"""Upload named cert PDFs to gofile and append rows to GOFILE_LINKS.md.

Skips anything already present in the links file. No browsing, no auth:
servers endpoint -> multipart upload -> downloadPage.
"""
import json
import os
import sys
import time

import requests

HERE = os.path.dirname(os.path.abspath(__file__))
CERTS = os.path.join(HERE, "certs")
LINKS = os.path.join(CERTS, "GOFILE_LINKS.md")


def existing():
    names = set()
    with open(LINKS, encoding="utf-8") as f:
        for line in f:
            if line.startswith("| `"):
                names.add(line.split("`")[1])
    return names


def server():
    r = requests.get("https://api.gofile.io/servers", timeout=30).json()
    return r["data"]["servers"][0]["name"]


def upload(path, srv):
    with open(path, "rb") as fh:
        r = requests.post(f"https://{srv}.gofile.io/contents/uploadfile",
                          files={"file": (os.path.basename(path), fh, "application/pdf")},
                          timeout=300).json()
    if r.get("status") != "ok":
        raise RuntimeError(f"gofile: {r}")
    return r["data"]["downloadPage"]


def main(names):
    done = existing()
    srv = None
    rows = []
    for name in names:
        if name in done:
            print(f"[skip] {name} already linked", flush=True)
            continue
        path = os.path.join(CERTS, name)
        if not os.path.exists(path):
            print(f"[miss] {name} not on disk", flush=True)
            continue
        if srv is None:
            srv = server()
        for attempt in range(3):
            try:
                page = upload(path, srv)
                break
            except Exception as e:
                if attempt == 2:
                    print(f"[FAIL] {name}: {e}", flush=True)
                    page = None
                else:
                    time.sleep(3)
        if not page:
            continue
        rows.append(f"| `{name}` | {page} | {os.path.getsize(path)} |\n")
        print(f"[up] {name} -> {page}", flush=True)
    if rows:
        with open(LINKS, "a", encoding="utf-8") as f:
            f.writelines(rows)
        print(f"[links] appended {len(rows)} rows", flush=True)
    else:
        print("[links] nothing new", flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])
