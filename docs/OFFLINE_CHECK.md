# Offline check: prove nothing goes out

Two layers. Use both if your security team asks.

## Layer 1: built-in block

```
greybox ./your-repo -o report.md --offline
```

This forces the AI provider to `none` and makes every internet socket connection and hostname lookup in the process raise an error. If greybox or a library it uses tried to call out, the run fails and says so. Automated tests (`tests/test_offline_and_providers.py`) check this, including a full report with sockets blocked.

Limit: it runs inside the same process, so it does not stop malicious code. It guards against mistakes.

## Layer 2: no network at all

```
docker run --rm --network none -v "$PWD:/code" python:3.12 \
  sh -c "pip install --no-index -e /code 2>/dev/null || true; cd /code && python -m greybox ./your-repo --offline -o report.md"
```

**Not run by us (no Docker daemon here).** Install the dependencies (`anthropic`, `javalang`, `esprima`) into a wheel folder first, since `--network none` also blocks pip. Success means a report is written with the container having no network device. As an extra check, run `tcpdump` or your firewall log on the host during a normal run and confirm no connections.

## What this does not prove

- That the AI explanations are good: offline they are labelled placeholders.
- That the web scanner is offline: test it the same way, `docker run --network none`, once the image is built.
