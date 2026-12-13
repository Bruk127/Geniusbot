Certificate PDFs land here at runtime (`cert_dir` in `config.json`).

Not shipped in the checkout — the upstream repo holds 313 of them (~1.85 GB).
Pull them only if you actually need the artefacts:

```bash
git sparse-checkout set digitalamhara/certs
```
