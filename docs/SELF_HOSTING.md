# Self-hosting greybox

Goal: your code never has to leave your network. This file says what works, what does not, and how to run it. It only claims what has been tested.

## Option 1: command-line tool (most mature)

```
pip install -e .
greybox ./your-repo -o report.md
greybox ./your-repo -o report.md --offline      # no AI, all internet connections blocked
```

Scores, the dependency graph and the "risky and untested" check never use AI.

## Choosing the AI model (explanations only)

Set `GREYBOX_AI_PROVIDER` (default `auto`: Anthropic if `ANTHROPIC_API_KEY` is set, otherwise none).

| Provider | Settings | Tested? |
|---|---|---|
| `none` | nothing; a clearly labelled placeholder is written | Yes |
| `anthropic` | `ANTHROPIC_API_KEY` | Same code path as before |
| `openai-compatible` (vLLM, Ollama, LiteLLM, an internal gateway) | `GREYBOX_AI_BASE_URL`, `GREYBOX_AI_MODEL`, optional `GREYBOX_AI_API_KEY` | Against a fake local server only |
| `azure-openai` | `GREYBOX_AZURE_ENDPOINT`, `GREYBOX_AZURE_DEPLOYMENT`, `GREYBOX_AZURE_API_KEY`, optional `GREYBOX_AZURE_API_VERSION` | Against a fake local server only (URL and header checked) |
| `bedrock` (CLI only) | `pip install "anthropic[bedrock]"`, `GREYBOX_BEDROCK_REGION`, `GREYBOX_BEDROCK_MODEL`, AWS credentials | **Never run against AWS** |

`GREYBOX_OFFLINE=1` forces `none`. What is sent to a model: the module's source (first ~6,000 characters in the web scanner), with pattern-based secret masking (it can miss things), plus measured facts.

## Option 2: web scanner in your network (early)

Same pages and analysis code as the hosted demo, served by `demo/selfhost/server.js`.

```
cd demo/selfhost
docker compose up --build          # image NOT yet built or tested by us
# or without Docker:
cd demo/selfhost && npm install && NODE_PATH=$PWD/node_modules node server.js
```

What it does: serves the site, accepts ZIP uploads at `/api/scan-zip`, serves the pages, the diagram library and ZIP library from the container, and removes analytics. Routes that fetch from GitHub, GitLab or Bitbucket return 403 unless `GREYBOX_ALLOW_OUTBOUND=true`. `GREYBOX_OFFLINE=1` turns AI off (and keeps outbound routes off).

Tested here: server start, ZIP scan, outbound routes blocked, vendor files served, path traversal rejected, offline/provider logic in the shared analysis code.

## What is not done

- Docker image: Dockerfile written, not built (no Docker daemon was available).
- No login. Put it behind your own proxy or SSO. Do not expose it to the internet as is.
- No TLS, rate limiting or audit log in the server.
- ZIP upload limit is 4.5 MB (set for the hosted demo); not yet configurable.
- The diagram on report pages is drawn from the container copy of Mermaid; not checked in a real browser here.
- No SOC 2, penetration test, SBOM or signed releases.
