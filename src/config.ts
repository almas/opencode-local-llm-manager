import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type {
  ImportProbedModelsInput,
  LocalModelSummary,
  LocalProviderSummary,
  ProbeEndpointOutput,
  ProbedModel,
  UpsertModelInput,
  UpsertProviderInput,
} from "./rpc"

export const OPENAI_COMPATIBLE_PKG = "@opencode/ai/providers/openai-compatible"
export const DEFAULT_CONFIG_PATH = join(homedir(), ".config", "opencode", "opencode.json")

export const DEFAULT_REASONING_VARIANTS = [
  { id: "low", settings: { reasoningEffort: "low" } },
  { id: "medium", settings: { reasoningEffort: "medium" } },
  { id: "high", settings: { reasoningEffort: "high" } },
  { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
] as const

export interface OpenCodeConfigDoc {
  $schema?: string
  providers?: Record<string, Record<string, unknown>>
  provider?: Record<string, Record<string, unknown>>
  model?: string | { providerID: string; model: string }
  agents?: Record<string, Record<string, unknown>>
  agent?: Record<string, Record<string, unknown>>
  [key: string]: unknown
}

const positiveInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined

const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined

export function computeLimits(
  context: number,
  inputOverride?: number,
  outputOverride?: number,
): { context: number; input: number; output: number } {
  const ctx = positiveInt(context) ?? 32768
  const defaultOutput = Math.min(32768, Math.max(1024, Math.floor(ctx / 4)))
  const output = positiveInt(outputOverride) ?? defaultOutput
  const safeOutput = Math.min(output, Math.max(1024, ctx - 1024))
  const defaultInput = Math.max(1024, ctx - safeOutput)
  const input = positiveInt(inputOverride) ?? defaultInput
  return { context: ctx, input: Math.min(input, ctx), output: safeOutput }
}

const LOCAL_ID_PATTERN = /^(local|strata|ollama|lmstudio|lm-studio|llama|llamacpp|llama-cpp|vllm|kobold|koboldcpp|tabby|textgen|mlx)([-_].*)?$/i

export function isLocalUrl(urlString: string | undefined): boolean {
  if (!urlString || typeof urlString !== "string") return false
  let host = ""
  try {
    const u = new URL(urlString)
    host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  } catch {
    return false
  }
  if (!host) return false
  if (
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "host.docker.internal" ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".internal")
  ) {
    return true
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host)) return true // Tailscale / CGNAT
  return false
}

export function isLocalProvider(
  id: string,
  baseURL: string | undefined,
  configuredLocalIds: ReadonlySet<string>,
  integrationID?: string,
): boolean {
  if (configuredLocalIds.has(id)) return true
  if (isLocalUrl(baseURL)) return true
  if (!integrationID && LOCAL_ID_PATTERN.test(id)) return true
  return false
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "")
}

export function validateProviderId(id: string): string {
  const clean = id.trim()
  if (!clean || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(clean)) {
    throw new Error("Provider ID must start with a letter/digit and contain only letters, digits, '.', '_', or '-'.")
  }
  return clean
}

export function validateModelId(id: string): string {
  const clean = id.trim()
  if (!clean) {
    throw new Error("Model ID cannot be empty.")
  }
  return clean
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/**
 * Merges legacy OpenCode v1 `provider` (singular) into v2 `providers` (plural)
 * so existing settings are never lost if a user hand-edited v1 fields.
 */
export function normalizeConfigDoc(raw: unknown): OpenCodeConfigDoc {
  const doc: OpenCodeConfigDoc = { ...asRecord(raw) }
  const legacyProviders = asRecord(doc.provider)
  const v2Providers = { ...asRecord(doc.providers) } as Record<string, Record<string, unknown>>

  for (const [pid, legacyRaw] of Object.entries(legacyProviders)) {
    const legacy = asRecord(legacyRaw)
    const existing = asRecord(v2Providers[pid])
    const legacyOpts = asRecord(legacy.options)
    const existingSettings = asRecord(existing.settings)
    const mergedSettings = { ...legacyOpts, ...existingSettings }
    const pkg =
      nonEmptyStr(existing.package) ??
      (legacy.npm === "@ai-sdk/openai-compatible" ? OPENAI_COMPATIBLE_PKG : nonEmptyStr(legacy.npm)) ??
      OPENAI_COMPATIBLE_PKG

    const legacyModels = asRecord(legacy.models)
    const existingModels = asRecord(existing.models)
    const mergedModels: Record<string, unknown> = {}
    const allModelIds = new Set([...Object.keys(legacyModels), ...Object.keys(existingModels)])
    for (const mid of allModelIds) {
      mergedModels[mid] = {
        ...asRecord(legacyModels[mid]),
        ...asRecord(existingModels[mid]),
      }
    }

    v2Providers[pid] = {
      ...existing,
      name: nonEmptyStr(existing.name) ?? nonEmptyStr(legacy.name) ?? pid,
      package: pkg,
      ...(Object.keys(mergedSettings).length > 0 ? { settings: mergedSettings } : {}),
      models: mergedModels,
    }
  }

  if (Object.keys(v2Providers).length > 0) {
    doc.providers = v2Providers
  }
  if ("provider" in doc) {
    delete doc.provider
  }
  return doc
}

export function readOpenCodeConfig(configPath = DEFAULT_CONFIG_PATH): OpenCodeConfigDoc {
  if (!existsSync(configPath)) {
    return { $schema: "https://opencode.ai/config.json", providers: {} }
  }
  const text = readFileSync(configPath, "utf8")
  const parsed = JSON.parse(text) as unknown
  return normalizeConfigDoc(parsed)
}

function pruneBackups(backupDir: string, maxKeep = 10) {
  try {
    const entries = readdirSync(backupDir)
      .filter((name) => name.startsWith("opencode-") && name.endsWith(".json"))
      .sort()
    if (entries.length <= maxKeep) return
    for (const old of entries.slice(0, entries.length - maxKeep)) {
      try {
        unlinkSync(join(backupDir, old))
      } catch {
        /* ignore cleanup failures */
      }
    }
  } catch {
    /* ignore */
  }
}

export function writeOpenCodeConfig(doc: OpenCodeConfigDoc, configPath = DEFAULT_CONFIG_PATH): void {
  const normalized = normalizeConfigDoc(doc)
  if (!normalized.$schema) {
    normalized.$schema = "https://opencode.ai/config.json"
  }
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })

  if (existsSync(configPath)) {
    const backupDir = join(dir, ".backups", "local-llm-manager")
    try {
      mkdirSync(backupDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, "-")
      copyFileSync(configPath, join(backupDir, `opencode-${stamp}.json`))
      pruneBackups(backupDir, 10)
    } catch {
      /* backup failure should not block config save */
    }
  }

  const tmpPath = `${configPath}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8")
  renameSync(tmpPath, configPath)
}

export function getDefaultModelString(doc: OpenCodeConfigDoc): string {
  if (typeof doc.model === "string") return doc.model
  if (doc.model && typeof doc.model === "object") {
    const p = nonEmptyStr(doc.model.providerID)
    const m = nonEmptyStr(doc.model.model)
    if (p && m) return `${p}/${m}`
  }
  return ""
}

export function extractLocalProviders(doc: OpenCodeConfigDoc): LocalProviderSummary[] {
  const providers = asRecord(doc.providers)
  const out: LocalProviderSummary[] = []

  for (const [id, rawProvider] of Object.entries(providers)) {
    const p = asRecord(rawProvider)
    const settings = asRecord(p.settings)
    const baseURL = nonEmptyStr(settings.baseURL) ?? ""
    const pkg = nonEmptyStr(p.package) ?? OPENAI_COMPATIBLE_PKG

    // Treat any provider configured in opencode.json with a local URL, local id, or openai-compatible custom baseURL as manageable here
    const isManageable = isLocalUrl(baseURL) || LOCAL_ID_PATTERN.test(id) || (pkg === OPENAI_COMPATIBLE_PKG && baseURL.length > 0)
    if (!isManageable) continue

    const timeoutRaw = settings.timeout
    const timeoutDisabled = timeoutRaw === false || timeoutRaw === undefined
    const timeoutMs = typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) ? timeoutRaw : 600000
    const headerTimeout = positiveInt(settings.headerTimeout) ?? 600000
    const chunkTimeout = positiveInt(settings.chunkTimeout) ?? 600000

    const modelsMap = asRecord(p.models)
    const models: LocalModelSummary[] = []
    for (const [mid, rawModel] of Object.entries(modelsMap)) {
      const m = asRecord(rawModel)
      const limit = asRecord(m.limit)
      const caps = asRecord(m.capabilities)
      const inputMods = Array.isArray(caps.input) ? caps.input.map(String) : ["text"]
      const computed = computeLimits(
        positiveInt(limit.context) ?? 32768,
        positiveInt(limit.input),
        positiveInt(limit.output),
      )
      models.push({
        id: mid,
        name: nonEmptyStr(m.name) ?? mid,
        context: computed.context,
        input: computed.input,
        output: computed.output,
        tools: caps.tools !== false,
        vision: inputMods.includes("image"),
        reasoningVariants: Array.isArray(m.variants) && m.variants.length > 0,
        disabled: m.disabled === true,
      })
    }

    out.push({
      id,
      name: nonEmptyStr(p.name) ?? id,
      package: pkg,
      baseURL,
      apiKey: typeof settings.apiKey === "string" ? settings.apiKey : "local",
      timeoutDisabled,
      timeoutMs,
      headerTimeout,
      chunkTimeout,
      models,
    })
  }

  return out
}

export function upsertProviderInConfig(doc: OpenCodeConfigDoc, input: UpsertProviderInput): OpenCodeConfigDoc {
  const id = validateProviderId(input.id)
  const baseURL = normalizeBaseUrl(input.baseURL)
  if (!baseURL) throw new Error("Base URL is required (e.g. http://127.0.0.1:8001/v1).")

  const next: OpenCodeConfigDoc = structuredClone(normalizeConfigDoc(doc))
  if (!next.providers) next.providers = {}

  const existing = asRecord(next.providers[id])
  const existingSettings = asRecord(existing.settings)
  const timeoutDisabled = input.timeoutDisabled !== false
  const settings: Record<string, unknown> = {
    ...existingSettings,
    baseURL,
    apiKey: input.apiKey !== undefined ? input.apiKey : (existingSettings.apiKey ?? "local"),
    timeout: timeoutDisabled ? false : (positiveInt(input.timeoutMs) ?? 600000),
    headerTimeout: positiveInt(input.headerTimeout) ?? positiveInt(existingSettings.headerTimeout) ?? 600000,
    chunkTimeout: positiveInt(input.chunkTimeout) ?? positiveInt(existingSettings.chunkTimeout) ?? 600000,
  }

  next.providers[id] = {
    ...existing,
    name: nonEmptyStr(input.name) ?? id,
    package: nonEmptyStr(input.package) ?? nonEmptyStr(existing.package) ?? OPENAI_COMPATIBLE_PKG,
    settings,
    models: asRecord(existing.models),
  }
  return next
}

export function deleteProviderFromConfig(doc: OpenCodeConfigDoc, providerID: string): OpenCodeConfigDoc {
  const next: OpenCodeConfigDoc = structuredClone(normalizeConfigDoc(doc))
  if (next.providers && providerID in next.providers) {
    delete next.providers[providerID]
  }
  return next
}

export function upsertModelInConfig(doc: OpenCodeConfigDoc, input: UpsertModelInput): OpenCodeConfigDoc {
  const providerID = validateProviderId(input.providerID)
  const modelID = validateModelId(input.modelID)

  const next: OpenCodeConfigDoc = structuredClone(normalizeConfigDoc(doc))
  if (!next.providers || !next.providers[providerID]) {
    throw new Error(`Provider "${providerID}" does not exist.`)
  }

  const provider = asRecord(next.providers[providerID])
  const models = { ...asRecord(provider.models) }
  const existing = asRecord(models[modelID])
  const limits = computeLimits(input.context, input.input, input.output)

  const capabilities: Record<string, unknown> = {
    ...asRecord(existing.capabilities),
    tools: input.tools !== false,
  }
  if (input.vision) {
    capabilities.input = ["text", "image"]
  } else {
    delete capabilities.input
  }

  const modelEntry: Record<string, unknown> = {
    ...existing,
    name: nonEmptyStr(input.name) ?? modelID,
    capabilities,
    limit: limits,
  }

  if (input.reasoningVariants) {
    modelEntry.variants = Array.isArray(existing.variants) && existing.variants.length > 0
      ? existing.variants
      : structuredClone(DEFAULT_REASONING_VARIANTS)
  } else {
    delete modelEntry.variants
  }

  if (input.disabled === true) {
    modelEntry.disabled = true
  } else {
    delete modelEntry.disabled
  }

  models[modelID] = modelEntry
  next.providers[providerID] = { ...provider, models }
  return next
}

export function deleteModelFromConfig(
  doc: OpenCodeConfigDoc,
  providerID: string,
  modelID: string,
): OpenCodeConfigDoc {
  const next: OpenCodeConfigDoc = structuredClone(normalizeConfigDoc(doc))
  if (!next.providers || !next.providers[providerID]) return next
  const provider = asRecord(next.providers[providerID])
  const models = { ...asRecord(provider.models) }
  delete models[modelID]
  next.providers[providerID] = { ...provider, models }
  return next
}

export function importModelsIntoConfig(
  doc: OpenCodeConfigDoc,
  input: ImportProbedModelsInput,
): OpenCodeConfigDoc {
  let next = doc
  for (const m of input.models) {
    next = upsertModelInConfig(next, {
      providerID: input.providerID,
      modelID: m.id,
      name: m.name ?? m.id,
      context: m.context,
      tools: input.tools !== false,
      vision: m.vision === true,
      reasoningVariants: input.reasoningVariants !== false,
      disabled: false,
    })
  }
  return next
}

export function setDefaultModelInConfig(doc: OpenCodeConfigDoc, model: string): OpenCodeConfigDoc {
  const clean = model.trim()
  if (!clean.includes("/")) {
    throw new Error("Default model must be in 'providerID/modelID' format.")
  }
  const next: OpenCodeConfigDoc = structuredClone(normalizeConfigDoc(doc))
  next.model = clean
  return next
}

export function parseOpenAiModelsPayload(payload: unknown, existingIds: ReadonlySet<string>): ProbedModel[] {
  const data = (payload as { data?: unknown })?.data
  if (!Array.isArray(data)) return []
  const seen = new Set<string>()
  const out: ProbedModel[] = []
  for (const item of data) {
    const rec = asRecord(item)
    const id = nonEmptyStr(rec.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const meta = asRecord(rec.meta)
    const arch = asRecord(rec.architecture)
    const inputMods = Array.isArray(arch.input_modalities) ? arch.input_modalities.map(String) : []
    const context =
      positiveInt(rec.context_length) ??
      positiveInt(rec.max_context_length) ??
      positiveInt(rec.max_model_len) ??
      positiveInt(meta.n_ctx) ??
      32768
    out.push({
      id,
      context,
      vision: inputMods.includes("image"),
      alreadyAdded: existingIds.has(id),
    })
  }
  return out
}

export async function probeEndpoint(
  baseURL: string,
  apiKey: string | undefined,
  existingIds: ReadonlySet<string>,
  timeoutMs = 5000,
): Promise<ProbeEndpointOutput> {
  const cleanBase = normalizeBaseUrl(baseURL)
  if (!cleanBase) return { ok: false, error: "Base URL is empty.", models: [] }

  const headers: Record<string, string> = { accept: "application/json" }
  if (apiKey && apiKey.trim().length > 0) {
    headers.authorization = `Bearer ${apiKey.trim()}`
  }

  try {
    const res = await fetch(`${cleanBase}/models`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.ok) {
      const payload = (await res.json()) as unknown
      return { ok: true, models: parseOpenAiModelsPayload(payload, existingIds) }
    }
    // Retry without auth header if server rejected dummy key with 401/403
    if ((res.status === 401 || res.status === 403) && headers.authorization) {
      const retry = await fetch(`${cleanBase}/models`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (retry.ok) {
        const payload = (await retry.json()) as unknown
        return { ok: true, models: parseOpenAiModelsPayload(payload, existingIds) }
      }
    }
    // Ollama native fallback (/api/tags) when baseURL ends with /v1
    if (cleanBase.endsWith("/v1")) {
      const ollamaRoot = cleanBase.slice(0, -3)
      const ollamaRes = await fetch(`${ollamaRoot}/api/tags`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      }).catch(() => null)
      if (ollamaRes && ollamaRes.ok) {
        const body = (await ollamaRes.json()) as { models?: Array<{ name?: string }> }
        const list = Array.isArray(body?.models) ? body.models : []
        const models: ProbedModel[] = list
          .map((m) => nonEmptyStr(m?.name))
          .filter((id): id is string => Boolean(id))
          .map((id) => ({ id, context: 32768, vision: false, alreadyAdded: existingIds.has(id) }))
        return { ok: true, models }
      }
    }
    return { ok: false, error: `HTTP ${res.status} from ${cleanBase}/models`, models: [] }
  } catch (e) {
    const msg = e instanceof Error ? (e.name === "TimeoutError" ? "Connection timed out" : e.message) : String(e)
    return { ok: false, error: msg, models: [] }
  }
}
