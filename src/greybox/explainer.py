"""
AI explanation layer. Takes the DETERMINISTIC facts from analyzer.py
and asks Claude to explain the module in plain English, citing the
actual facts found - never inventing behavior the static analysis
didn't observe. If no API key is present, uses an honestly-labeled
mock so the tool is still runnable and truthful about what's real.
"""
import os
import re

try:
    import anthropic
    HAS_SDK = True
except ImportError:
    HAS_SDK = False


# Basic patterns for common secret shapes. This is a first pass, not a
# comprehensive secret scanner - catches obvious hardcoded cases (API
# keys, AWS keys, generic password/token assignments, DB connection
# strings) but is NOT a substitute for a real secrets-scanning tool
# before running this on genuinely sensitive proprietary code. See
# SECURITY.md.
_SECRET_PATTERNS = [
    (re.compile(r'sk-[a-zA-Z0-9]{20,}'), '[REDACTED_API_KEY]'),
    (re.compile(r'AKIA[0-9A-Z]{16}'), '[REDACTED_AWS_KEY]'),
    (re.compile(r'(?i)(mongodb|postgres|mysql|redis)://[^\s"\']+'), '[REDACTED_CONNECTION_STRING]'),
]

_ASSIGNMENT_PATTERN = re.compile(
    r'(?i)(password|passwd|pwd|secret|token|api_key|apikey)\s*([=:])\s*["\']([^"\']{4,})["\']'
)


def redact_secrets(source):
    """Best-effort redaction of obvious hardcoded secrets before source
    is sent to the API. Legacy code is exactly where these hide as
    forgotten hardcoded values."""
    redacted = source
    for pattern, replacement in _SECRET_PATTERNS:
        redacted = pattern.sub(replacement, redacted)
    redacted = _ASSIGNMENT_PATTERN.sub(
        lambda m: f'{m.group(1)}{m.group(2)}"[REDACTED]"', redacted
    )
    return redacted


def _build_prompt(facts, source_snippet):
    return f"""You are analyzing an undocumented legacy code module for a
modernization assessment. Use ONLY the facts and code below - do not
invent behavior. If something is genuinely ambiguous, say so explicitly
rather than guessing confidently.

Module: {facts.name}
Functions found: {facts.functions}
Cross-module imports: {facts.imports_from}
Magic numbers found (undocumented constants): {facts.magic_numbers}
Branch/conditional count: {facts.branch_count}
Bare except (swallows errors silently): {facts.has_bare_except}
TODO/warning comments found: {facts.todo_comments}

Source:
{source_snippet}

Respond in this exact format. Keep each section tight — a few bullet
points, not an essay:
SUMMARY: <2-3 plain English sentences on what this module does>
RISKS: <bullet list of specific ambiguous or risky behaviors, citing line evidence>
UNCERTAIN_ABOUT: <what you genuinely cannot determine from this code alone>
"""


# ---------------------------------------------------------------------------
# Which AI service (if any) explains a module. The structural analysis and the
# confidence score never use AI, so every option here only affects the
# plain-English explanation.
#
#   GREYBOX_AI_PROVIDER = auto (default) | none | anthropic | openai-compatible
#                         | azure-openai | bedrock
#   auto  = anthropic if ANTHROPIC_API_KEY is set, otherwise none
#   none  = no AI call at all; a clearly labelled placeholder is written
#   GREYBOX_OFFLINE=1 (or --offline) forces none, and blocks network sockets.
#
#   openai-compatible (vLLM, Ollama, LiteLLM, any gateway in the customer's
#   network):  GREYBOX_AI_BASE_URL, GREYBOX_AI_MODEL, optional GREYBOX_AI_API_KEY
#   azure-openai: GREYBOX_AZURE_ENDPOINT, GREYBOX_AZURE_DEPLOYMENT,
#                 GREYBOX_AZURE_API_KEY, optional GREYBOX_AZURE_API_VERSION
#   bedrock (Claude on AWS): GREYBOX_BEDROCK_REGION, GREYBOX_BEDROCK_MODEL;
#                 needs `pip install "anthropic[bedrock]"` and AWS credentials.
#                 NOT yet tested against a real Bedrock account.
# ---------------------------------------------------------------------------
import json as _json
import urllib.request as _urlreq
import urllib.error as _urlerr

PROVIDERS = ("auto", "none", "anthropic", "openai-compatible", "azure-openai", "bedrock")


def resolve_provider(api_key=None):
    """Return the provider name that will actually be used."""
    if os.environ.get("GREYBOX_OFFLINE", "").lower() in ("1", "true", "yes"):
        return "none"
    choice = os.environ.get("GREYBOX_AI_PROVIDER", "auto").strip().lower() or "auto"
    if choice not in PROVIDERS:
        raise ValueError(f"GREYBOX_AI_PROVIDER must be one of {', '.join(PROVIDERS)} (got {choice!r})")
    if choice == "auto":
        return "anthropic" if (api_key or os.environ.get("ANTHROPIC_API_KEY")) else "none"
    return choice


def _post_json(url, headers, payload, timeout=60):
    req = _urlreq.Request(url, data=_json.dumps(payload).encode(), method="POST",
                          headers={"Content-Type": "application/json", **headers})
    try:
        with _urlreq.urlopen(req, timeout=timeout) as r:
            return _json.loads(r.read().decode())
    except _urlerr.HTTPError as e:
        body = e.read().decode(errors="ignore")[:200]
        raise RuntimeError(f"AI endpoint returned {e.code}: {body}")


def _chat_text(data):
    return (data.get("choices") or [{}])[0].get("message", {}).get("content", "") or ""


def explain_module(facts, source_snippet, api_key=None, model="claude-sonnet-4-6"):
    provider = resolve_provider(api_key)

    if provider == "none":
        return _mock_explain(facts)

    safe_source = redact_secrets(source_snippet)
    prompt = _build_prompt(facts, safe_source)

    if provider == "anthropic":
        api_key = api_key or os.environ.get("ANTHROPIC_API_KEY")
        if not api_key or not HAS_SDK:
            return _mock_explain(facts)
        client = anthropic.Anthropic(api_key=api_key)
        resp = client.messages.create(
            model=model, max_tokens=1024,
            messages=[{"role": "user", "content": prompt}],
        )
        text = "".join(b.text for b in resp.content if b.type == "text")
        return {"source": "live_claude_api", "text": text}

    if provider == "openai-compatible":
        base = os.environ.get("GREYBOX_AI_BASE_URL", "").rstrip("/")
        mdl = os.environ.get("GREYBOX_AI_MODEL", "")
        if not base or not mdl:
            raise ValueError("openai-compatible needs GREYBOX_AI_BASE_URL and GREYBOX_AI_MODEL")
        key = os.environ.get("GREYBOX_AI_API_KEY", "")
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        data = _post_json(f"{base}/chat/completions", headers, {
            "model": mdl, "max_tokens": 1024,
            "messages": [{"role": "user", "content": prompt}],
        })
        return {"source": "live_openai_compatible_endpoint", "text": _chat_text(data)}

    if provider == "azure-openai":
        endpoint = os.environ.get("GREYBOX_AZURE_ENDPOINT", "").rstrip("/")
        deployment = os.environ.get("GREYBOX_AZURE_DEPLOYMENT", "")
        key = os.environ.get("GREYBOX_AZURE_API_KEY", "")
        version = os.environ.get("GREYBOX_AZURE_API_VERSION", "2024-06-01")
        if not (endpoint and deployment and key):
            raise ValueError("azure-openai needs GREYBOX_AZURE_ENDPOINT, GREYBOX_AZURE_DEPLOYMENT and GREYBOX_AZURE_API_KEY")
        url = f"{endpoint}/openai/deployments/{deployment}/chat/completions?api-version={version}"
        data = _post_json(url, {"api-key": key}, {
            "max_tokens": 1024, "messages": [{"role": "user", "content": prompt}],
        })
        return {"source": "live_azure_openai", "text": _chat_text(data)}

    if provider == "bedrock":
        if not HAS_SDK or not hasattr(anthropic, "AnthropicBedrock"):
            raise RuntimeError('bedrock needs the Anthropic SDK with Bedrock support: pip install "anthropic[bedrock]"')
        mdl = os.environ.get("GREYBOX_BEDROCK_MODEL", "")
        region = os.environ.get("GREYBOX_BEDROCK_REGION", "")
        if not mdl or not region:
            raise ValueError("bedrock needs GREYBOX_BEDROCK_MODEL and GREYBOX_BEDROCK_REGION")
        client = anthropic.AnthropicBedrock(aws_region=region)
        resp = client.messages.create(
            model=mdl, max_tokens=1024,
            messages=[{"role": "user", "content": prompt}],
        )
        text = "".join(b.text for b in resp.content if b.type == "text")
        return {"source": "live_bedrock", "text": text}

    return _mock_explain(facts)


def _mock_explain(facts):
    """Honest stand-in: shows exactly what WOULD be sent and a realistic
    shape of response, clearly labeled as not a real API call."""
    return {
        "source": "MOCK - no AI service configured, this is illustrative only",
        "text": (
            f"SUMMARY: [Would be generated by Claude from the {len(facts.functions)} "
            f"functions and {len(facts.magic_numbers)} undocumented constants found in "
            f"{facts.name}.]\n"
            f"RISKS: [Would cite the specific magic numbers {facts.magic_numbers} and "
            f"flag the bare except ({facts.has_bare_except}) as silently hiding failures.]\n"
            f"UNCERTAIN_ABOUT: [Would flag the TODO comments as unresolved business logic "
            f"risk: {facts.todo_comments}]"
        ),
    }
