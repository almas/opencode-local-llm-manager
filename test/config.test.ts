import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  OPENAI_COMPATIBLE_PKG,
  computeLimits,
  deleteModelFromConfig,
  deleteProviderFromConfig,
  extractLocalProviders,
  importModelsIntoConfig,
  isLocalProvider,
  isLocalUrl,
  normalizeConfigDoc,
  parseOpenAiModelsPayload,
  readOpenCodeConfig,
  setDefaultModelInConfig,
  upsertModelInConfig,
  upsertProviderInConfig,
  writeOpenCodeConfig,
} from "../src/config"

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("local-llm-manager config helpers", () => {
  it("detects local vs cloud URLs and providers accurately", () => {
    expect(isLocalUrl("http://127.0.0.1:8001/v1")).toBe(true)
    expect(isLocalUrl("http://localhost:11434/v1")).toBe(true)
    expect(isLocalUrl("http://192.168.1.50:8080/v1")).toBe(true)
    expect(isLocalUrl("http://10.0.0.5:8000/v1")).toBe(true)
    expect(isLocalUrl("http://gpu-box.local:8001/v1")).toBe(true)
    expect(isLocalUrl("https://api.openai.com/v1")).toBe(false)
    expect(isLocalUrl("https://generativelanguage.googleapis.com/v1beta")).toBe(false)
    expect(isLocalUrl("https://router.huggingface.co/v1")).toBe(false)

    const configured = new Set(["my-custom-box"])
    expect(isLocalProvider("my-custom-box", "https://example.com/v1", configured)).toBe(true)
    expect(isLocalProvider("local", "http://127.0.0.1:8001/v1", configured)).toBe(true)
    expect(isLocalProvider("openai", "https://api.openai.com/v1", configured, "openai")).toBe(false)
    expect(isLocalProvider("google", "https://generativelanguage.googleapis.com/v1beta", configured, "google")).toBe(false)
    expect(isLocalProvider("opencode", "https://opencode.ai/inference/openai/v1", configured, "opencode")).toBe(false)
  })

  it("migrates legacy v1 provider + v2 providers into clean v2 schema without losing package or variants", () => {
    const legacyMixed = {
      provider: {
        local: {
          npm: "@ai-sdk/openai-compatible",
          name: "Strata Local",
          options: { baseURL: "http://127.0.0.1:8001/v1", apiKey: "local", timeout: false },
          models: {
            "deepseek-v4.1-flash": {
              name: "deepseek-v4.1-flash",
              limit: { context: 1048576, input: 786432, output: 32768 },
            },
          },
        },
      },
      providers: {
        local: {
          models: {
            "deepseek-v4.1-flash": {
              variants: [{ id: "high", settings: { reasoningEffort: "high" } }],
            },
          },
        },
      },
    }

    const normalized = normalizeConfigDoc(legacyMixed)
    expect(normalized.provider).toBeUndefined()
    const providers = extractLocalProviders(normalized)
    expect(providers).toHaveLength(1)
    expect(providers[0].id).toBe("local")
    expect(providers[0].package).toBe(OPENAI_COMPATIBLE_PKG)
    expect(providers[0].baseURL).toBe("http://127.0.0.1:8001/v1")
    expect(providers[0].models[0]).toMatchObject({
      id: "deepseek-v4.1-flash",
      context: 1048576,
      input: 786432,
      output: 32768,
      reasoningVariants: true,
    })
  })

  it("supports full provider and model CRUD + atomic persistence", () => {
    const dir = mkdtempSync(join(tmpdir(), "local-llm-mgr-"))
    tempDirs.push(dir)
    const cfgPath = join(dir, "opencode.json")
    writeFileSync(cfgPath, JSON.stringify({ $schema: "https://opencode.ai/config.json" }), "utf8")

    let doc = readOpenCodeConfig(cfgPath)
    doc = upsertProviderInConfig(doc, {
      id: "ollama",
      name: "Ollama Local",
      baseURL: "http://127.0.0.1:11434/v1/",
      apiKey: "ollama",
    })
    doc = upsertModelInConfig(doc, {
      providerID: "ollama",
      modelID: "qwen3:32b",
      name: "Qwen 3 32B",
      context: 65536,
      tools: true,
      vision: true,
      reasoningVariants: true,
    })
    doc = setDefaultModelInConfig(doc, "ollama/qwen3:32b")
    writeOpenCodeConfig(doc, cfgPath)

    const reloaded = readOpenCodeConfig(cfgPath)
    const providers = extractLocalProviders(reloaded)
    expect(providers).toHaveLength(1)
    expect(providers[0].baseURL).toBe("http://127.0.0.1:11434/v1")
    expect(providers[0].models[0]).toMatchObject({
      id: "qwen3:32b",
      name: "Qwen 3 32B",
      context: 65536,
      input: 49152,
      output: 16384,
      tools: true,
      vision: true,
      reasoningVariants: true,
      disabled: false,
    })
    expect(reloaded.model).toBe("ollama/qwen3:32b")

    doc = importModelsIntoConfig(reloaded, {
      providerID: "ollama",
      reasoningVariants: false,
      models: [{ id: "llama3.3:70b", context: 131072, vision: false }],
    })
    expect(extractLocalProviders(doc)[0].models).toHaveLength(2)

    doc = deleteModelFromConfig(doc, "ollama", "qwen3:32b")
    expect(extractLocalProviders(doc)[0].models.map((m) => m.id)).toEqual(["llama3.3:70b"])

    doc = deleteProviderFromConfig(doc, "ollama")
    expect(extractLocalProviders(doc)).toHaveLength(0)
  })

  it("parses OpenAI /v1/models payloads including context_length and vision modalities", () => {
    const payload = {
      object: "list",
      data: [
        {
          id: "deepseek-v4.1-flash",
          context_length: 1048576,
          architecture: { input_modalities: ["text", "image"] },
        },
        {
          id: "swift-1.5-iq3_s",
          meta: { n_ctx: 131072 },
        },
      ],
    }
    const parsed = parseOpenAiModelsPayload(payload, new Set(["swift-1.5-iq3_s"]))
    expect(parsed).toEqual([
      { id: "deepseek-v4.1-flash", context: 1048576, vision: true, alreadyAdded: false },
      { id: "swift-1.5-iq3_s", context: 131072, vision: false, alreadyAdded: true },
    ])
  })

  it("computes sensible default limits from context length", () => {
    expect(computeLimits(32768)).toEqual({ context: 32768, input: 24576, output: 8192 })
    expect(computeLimits(131072)).toEqual({ context: 131072, input: 98304, output: 32768 })
    expect(computeLimits(1048576)).toEqual({ context: 1048576, input: 1015808, output: 32768 })
  })
})
