# opencode-local-llm-manager

OpenCode Desktop plugin for managing Local LLM providers & models comfortably through a native GUI, plus a one-click **Disable All Cloud Providers** (Local-Only Mode) toggle.

## Features

- **Native Settings Page (`Settings → Local LLM`) & Titlebar Quick Button (`Local LLM`)**
- **One-Click "Disable All Cloud Providers"** button (and per-provider cloud switches) — hides OpenAI, Google, Hugging Face, OpenCode, and other cloud providers immediately without deleting credentials, and can be re-enabled in one click.
- **Easy Local Provider Management**: presets for Strata (`:8001` / `:8003`), Ollama (`:11434`), llama.cpp (`:8080`), LM Studio (`:1234`), and vLLM (`:8000`), plus live **Test Connection**.
- **One-Click Model Discovery**: probes `<baseURL>/models` (with Ollama `/api/tags` fallback) to auto-detect running models, context length, and vision support, then imports selected models with one click.
- **Full Model Editor**: context size presets (`32K`–`1M`), automatic input/output split, tool calling, vision, reasoning effort variants (`low` / `medium` / `high` / `xhigh`), enable/disable switch, and Set Default.
- **OpenCode v2 Schema Safe**: writes clean v2 `providers` entries (`@opencode/ai/providers/openai-compatible` + `settings`) with automatic backups in `~/.config/opencode/.backups/local-llm-manager/`.
- **Slash Command**: `/local-llm`, `/local-llm cloud off`, `/local-llm cloud on`.

## Development

```bash
npm run typecheck
npm run build
npm test
```
