import { Effect } from "effect"
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_REASONING_VARIANTS,
  OPENAI_COMPATIBLE_PKG,
  deleteModelFromConfig,
  deleteProviderFromConfig,
  extractLocalProviders,
  getDefaultModelString,
  importModelsIntoConfig,
  isLocalProvider,
  probeEndpoint,
  readOpenCodeConfig,
  setDefaultModelInConfig,
  upsertModelInConfig,
  upsertProviderInConfig,
  writeOpenCodeConfig,
} from "./config"
import {
  LocalLlmRpc,
  type CloudProviderSummary,
  type ImportProbedModelsInput,
  type LocalModelSummary,
  type ManagerState,
  type ProbeEndpointInput,
  type UpsertModelInput,
  type UpsertProviderInput,
} from "./rpc"

/**
 * local-llm-manager — OpenCode plugin for comfortable Local LLM provider & model
 * management via Desktop GUI, plus a one-click "Disable All Cloud Providers" toggle.
 */

const CLOUD_STATE_KEY = "local-llm-manager/cloud-state"

interface CloudState {
  disableAllCloud: boolean
  disabledCloudIds: string[]
  knownActiveCloudIds: string[]
}

interface CloudSnapshotEntry {
  id: string
  name: string
  baseURL: string
  modelCount: number
  integrationID: string
}

function normalizeCloudState(raw: unknown): CloudState {
  const src = raw && typeof raw === "object" ? (raw as Partial<CloudState>) : {}
  const ids = Array.isArray(src.disabledCloudIds)
    ? Array.from(new Set(src.disabledCloudIds.filter((x): x is string => typeof x === "string" && x.length > 0)))
    : []
  const known = Array.isArray(src.knownActiveCloudIds)
    ? Array.from(new Set(src.knownActiveCloudIds.filter((x): x is string => typeof x === "string" && x.length > 0)))
    : []
  return {
    disableAllCloud: src.disableAllCloud === true,
    disabledCloudIds: ids,
    knownActiveCloudIds: known,
  }
}

function toRuntimeModelInfo(providerID: string, m: LocalModelSummary): Model.Info {
  const info = Model.Info.default(providerID as Provider.ID, m.id as Model.ID) as Record<string, unknown>
  info.name = m.name || m.id
  info.limit = {
    context: m.context,
    input: m.input,
    output: m.output,
  }
  info.capabilities = {
    tools: m.tools,
    input: m.vision ? ["text", "image"] : ["text"],
    output: ["text"],
  }
  info.variants = m.reasoningVariants
    ? DEFAULT_REASONING_VARIANTS.map((v) => ({
        id: v.id as Model.VariantID,
        settings: { ...v.settings },
      }))
    : []
  info.status = "active"
  info.enabled = !m.disabled
  return info as unknown as Model.Info
}

const plugin = Plugin.define({
  id: "local-llm-manager",
  effect: (ctx: Context) =>
    Effect.gen(function* () {
      const configPath =
        typeof ctx.options?.configPath === "string" && ctx.options.configPath.length > 0
          ? ctx.options.configPath
          : DEFAULT_CONFIG_PATH

      let cloudState: CloudState = { disableAllCloud: false, disabledCloudIds: [], knownActiveCloudIds: [] }
      const storedCloud = yield* ctx.storage.get(CLOUD_STATE_KEY).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (storedCloud) {
        cloudState = normalizeCloudState(storedCloud)
      }

      const cloudSnapshot = new Map<string, CloudSnapshotEntry>()
      const activeCloudIds = new Set<string>(cloudState.knownActiveCloudIds)
      const deletedLocalIds = new Set<string>()

      const saveCloudState = (next: CloudState) =>
        Effect.gen(function* () {
          cloudState = normalizeCloudState({
            ...next,
            knownActiveCloudIds: Array.from(activeCloudIds),
          })
          yield* ctx.storage
            .set(CLOUD_STATE_KEY, {
              disableAllCloud: cloudState.disableAllCloud,
              disabledCloudIds: cloudState.disabledCloudIds,
              knownActiveCloudIds: cloudState.knownActiveCloudIds,
            })
            .pipe(Effect.catch(() => Effect.void))
        })

      const refreshActiveCloudIds = () =>
        Effect.gen(function* () {
          const listed = yield* ctx.provider.list().pipe(Effect.catch(() => Effect.succeed(undefined)))
          if (!listed || !Array.isArray(listed.data)) return
          const doc = readOpenCodeConfig(configPath)
          const localIds = new Set(extractLocalProviders(doc).map((p) => p.id))
          let changed = false
          for (const p of listed.data) {
            const settings = (p.settings ?? {}) as Record<string, unknown>
            const baseURL = typeof settings.baseURL === "string" ? settings.baseURL : ""
            const integrationID = typeof p.integrationID === "string" ? p.integrationID : ""
            if (!isLocalProvider(p.id, baseURL, localIds, integrationID || undefined)) {
              if (!activeCloudIds.has(p.id)) {
                activeCloudIds.add(p.id)
                changed = true
              }
            }
          }
          if (changed) {
            yield* saveCloudState(cloudState)
          }
        })

      const buildState = (): ManagerState => {
        const doc = readOpenCodeConfig(configPath)
        const localProviders = extractLocalProviders(doc)
        const localIds = new Set(localProviders.map((p) => p.id))

        const allCloud = Array.from(cloudSnapshot.values()).filter((entry) => !localIds.has(entry.id))
        const relevantIds = new Set<string>([...activeCloudIds, ...cloudState.disabledCloudIds])
        const featuredCloud = allCloud.filter(
          (entry) => relevantIds.has(entry.id) || (relevantIds.size === 0 && Boolean(entry.integrationID)),
        )

        const cloudProviders: CloudProviderSummary[] = featuredCloud
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((entry) => {
            const individuallyDisabled = cloudState.disabledCloudIds.includes(entry.id)
            return {
              ...entry,
              individuallyDisabled,
              disabled: cloudState.disableAllCloud || individuallyDisabled,
            }
          })

        return {
          configPath,
          defaultModel: getDefaultModelString(doc),
          disableAllCloud: cloudState.disableAllCloud,
          disabledCloudIds: [...cloudState.disabledCloudIds],
          catalogCloudCount: allCloud.length,
          localProviders,
          cloudProviders,
        }
      }

      yield* ctx.provider.transform((editor) => {
        let localProviders: ReturnType<typeof extractLocalProviders> = []
        try {
          const doc = readOpenCodeConfig(configPath)
          localProviders = extractLocalProviders(doc)
        } catch {
          localProviders = []
        }

        const configuredLocalIds = new Set(localProviders.map((p) => p.id))

        // 1. Remove any local providers explicitly deleted during this session
        for (const removedId of deletedLocalIds) {
          if (!configuredLocalIds.has(removedId) && editor.get(removedId)) {
            editor.remove(removedId)
          }
        }

        // 2. Sync configured local providers into live runtime registry
        for (const lp of localProviders) {
          deletedLocalIds.delete(lp.id)
          const pkg = lp.package || OPENAI_COMPATIBLE_PKG
          const settings = {
            baseURL: lp.baseURL,
            apiKey: lp.apiKey,
            timeout: lp.timeoutDisabled ? (false as const) : lp.timeoutMs,
            headerTimeout: lp.headerTimeout,
            chunkTimeout: lp.chunkTimeout,
          }
          const runtimeModels = lp.models.map((m) => toRuntimeModelInfo(lp.id, m))
          const existing = editor.get(lp.id)
          if (existing) {
            editor.update(lp.id, (p) => {
              p.name = lp.name
              p.activation = "enabled"
              p.package = pkg
              p.settings = { ...(p.settings ?? {}), ...settings }
            })
            editor.models.set(lp.id, runtimeModels)
          } else {
            const info = Provider.Info.empty(lp.id as Provider.ID)
            editor.add({
              info: {
                ...info,
                name: lp.name,
                activation: "enabled",
                package: pkg,
                settings,
              },
              models: runtimeModels,
            })
          }
        }

        // 3. Detect cloud providers and apply disable-all / per-provider disables
        const records = editor.list()
        const seenCloud = new Set<string>()
        const toDisable: string[] = []

        for (const rec of records) {
          const id = rec.provider.id
          const settings = (rec.provider.settings ?? {}) as Record<string, unknown>
          const baseURL = typeof settings.baseURL === "string" ? settings.baseURL : ""
          const integrationID = typeof rec.provider.integrationID === "string" ? rec.provider.integrationID : ""

          if (isLocalProvider(id, baseURL, configuredLocalIds, integrationID || undefined)) {
            continue
          }

          seenCloud.add(id)
          cloudSnapshot.set(id, {
            id,
            name: rec.provider.name || id,
            baseURL,
            modelCount: rec.models.size,
            integrationID,
          })

          if (cloudState.disableAllCloud || cloudState.disabledCloudIds.includes(id)) {
            toDisable.push(id)
          }
        }

        // Remove stale snapshot entries that disappeared from the base catalog
        for (const id of Array.from(cloudSnapshot.keys())) {
          if (!seenCloud.has(id)) {
            cloudSnapshot.delete(id)
          }
        }

        for (const id of toDisable) {
          editor.update(id, (p) => {
            p.activation = "disabled"
          })
          editor.remove(id)
        }
      })

      const reloadProviders = () => ctx.provider.reload().pipe(Effect.catch(() => Effect.void))

      // Populate initial snapshot right away
      yield* reloadProviders()
      yield* refreshActiveCloudIds()

      const mutateConfig = (fn: (doc: ReturnType<typeof readOpenCodeConfig>) => ReturnType<typeof readOpenCodeConfig>) =>
        Effect.gen(function* () {
          const doc = readOpenCodeConfig(configPath)
          const next = fn(doc)
          writeOpenCodeConfig(next, configPath)
          yield* reloadProviders()
          return buildState()
        })

      yield* ctx.rpc
        .register(LocalLlmRpc, {
          getState: () =>
            Effect.gen(function* () {
              if (cloudSnapshot.size === 0) {
                yield* reloadProviders()
              }
              yield* refreshActiveCloudIds()
              return buildState()
            }),

          upsertProvider: (input) =>
            mutateConfig((doc) => upsertProviderInConfig(doc, input as unknown as UpsertProviderInput)),

          deleteProvider: (input) =>
            Effect.gen(function* () {
              const pid = String((input as { providerID?: unknown })?.providerID ?? "").trim()
              if (pid) deletedLocalIds.add(pid)
              return yield* mutateConfig((doc) => deleteProviderFromConfig(doc, pid))
            }),

          upsertModel: (input) =>
            mutateConfig((doc) => upsertModelInConfig(doc, input as unknown as UpsertModelInput)),

          deleteModel: (input) => {
            const payload = input as { providerID?: unknown; modelID?: unknown }
            const providerID = String(payload?.providerID ?? "").trim()
            const modelID = String(payload?.modelID ?? "").trim()
            return mutateConfig((doc) => deleteModelFromConfig(doc, providerID, modelID))
          },

          setDefaultModel: (input) => {
            const model = String((input as { model?: unknown })?.model ?? "").trim()
            return mutateConfig((doc) => setDefaultModelInConfig(doc, model))
          },

          probeEndpoint: (input) =>
            Effect.promise(async () => {
              const req = input as unknown as ProbeEndpointInput
              const doc = readOpenCodeConfig(configPath)
              const providers = extractLocalProviders(doc)
              const target = req.providerID ? providers.find((p) => p.id === req.providerID) : undefined
              const existingIds = new Set((target?.models ?? []).map((m) => m.id))
              return probeEndpoint(req.baseURL, req.apiKey ?? target?.apiKey, existingIds)
            }),

          importProbedModels: (input) =>
            mutateConfig((doc) => importModelsIntoConfig(doc, input as unknown as ImportProbedModelsInput)),

          setDisableAllCloud: (input) =>
            Effect.gen(function* () {
              const disabled = (input as { disabled?: unknown })?.disabled === true
              yield* saveCloudState({ ...cloudState, disableAllCloud: disabled })
              yield* reloadProviders()
              return buildState()
            }),

          setCloudProviderDisabled: (input) =>
            Effect.gen(function* () {
              const payload = input as { providerID?: unknown; disabled?: unknown }
              const pid = String(payload?.providerID ?? "").trim()
              const disabled = payload?.disabled === true
              const set = new Set(cloudState.disabledCloudIds)
              if (disabled) set.add(pid)
              else set.delete(pid)
              yield* saveCloudState({ ...cloudState, disabledCloudIds: Array.from(set) })
              yield* reloadProviders()
              return buildState()
            }),
        })
        .pipe(Effect.catch(() => Effect.void))

      // Slash command: /local-llm [status | cloud off | cloud on]
      yield* ctx.command.transform((editor) => {
        editor.add({
          name: "local-llm",
          description: "Manage Local LLMs and cloud providers: status | cloud off | cloud on",
          execute: ({ sessionID, prompt }) =>
            Effect.gen(function* () {
              const tokens = (prompt?.text ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean)
              if (tokens[0] === "cloud" && (tokens[1] === "off" || tokens[1] === "disable")) {
                yield* saveCloudState({ ...cloudState, disableAllCloud: true })
                yield* reloadProviders()
                const s = buildState()
                yield* ctx.session
                  .synthetic({
                    sessionID,
                    text: `🔒 All cloud providers disabled (${s.cloudProviders.length} cloud providers hidden). Only local providers remain active.`,
                  })
                  .pipe(Effect.catch(() => Effect.void))
                return
              }
              if (tokens[0] === "cloud" && (tokens[1] === "on" || tokens[1] === "enable")) {
                yield* saveCloudState({ ...cloudState, disableAllCloud: false, disabledCloudIds: [] })
                yield* reloadProviders()
                const s = buildState()
                yield* ctx.session
                  .synthetic({
                    sessionID,
                    text: `☁️ Cloud providers re-enabled (${s.cloudProviders.length} cloud providers available).`,
                  })
                  .pipe(Effect.catch(() => Effect.void))
                return
              }
              const s = buildState()
              const localSummary = s.localProviders
                .map((p) => `- **${p.id}** (${p.name}) — \`${p.baseURL}\` (${p.models.length} models)`)
                .join("\n")
              const cloudLine = s.disableAllCloud
                ? `Cloud providers: **ALL DISABLED** (${s.cloudProviders.length} blocked)`
                : `Cloud providers: **ENABLED** (${s.cloudProviders.filter((c) => !c.disabled).length}/${s.cloudProviders.length} active)`
              yield* ctx.session
                .synthetic({
                  sessionID,
                  text: [
                    `### Local LLM Manager`,
                    localSummary || "_No local providers configured._",
                    "",
                    cloudLine,
                    `Default model: \`${s.defaultModel || "(none)"}\``,
                    "",
                    "Open **Settings → Local LLM** (or click the **Local LLM** titlebar button) for the full GUI. Use `/local-llm cloud off` or `/local-llm cloud on` to toggle cloud providers.",
                  ].join("\n"),
                })
                .pipe(Effect.catch(() => Effect.void))
            }),
        })
      })
    }),
})

export default plugin
