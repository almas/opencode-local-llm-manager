/**
 * local-llm-manager — Desktop GUI half.
 *
 * Contributes:
 *  - SettingsPage ("Local LLM") with full provider & model CRUD, live `/v1/models`
 *    discovery/import, and a one-click "Disable All Cloud Providers" button.
 *  - TitlebarItem pill for instant access from anywhere in OpenCode Desktop.
 *  - Command palette actions to open the manager or toggle all cloud providers.
 */
import { Command, Plugin, SettingsPage, TitlebarItem } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import {
  LocalLlmRpc,
  type CloudProviderSummary,
  type ImportProbedModelsInput,
  type LocalModelSummary,
  type LocalProviderSummary,
  type ManagerState,
  type ProbeEndpointInput,
  type ProbeEndpointOutput,
  type ProbedModel,
  type UpsertModelInput,
  type UpsertProviderInput,
} from "./rpc"

interface RpcLike {
  getState(input?: Record<string, never>): Promise<ManagerState>
  upsertProvider(input: UpsertProviderInput): Promise<ManagerState>
  deleteProvider(input: { providerID: string }): Promise<ManagerState>
  upsertModel(input: UpsertModelInput): Promise<ManagerState>
  deleteModel(input: { providerID: string; modelID: string }): Promise<ManagerState>
  setDefaultModel(input: { model: string }): Promise<ManagerState>
  probeEndpoint(input: ProbeEndpointInput): Promise<ProbeEndpointOutput>
  importProbedModels(input: ImportProbedModelsInput): Promise<ManagerState>
  setDisableAllCloud(input: { disabled: boolean }): Promise<ManagerState>
  setCloudProviderDisabled(input: { providerID: string; disabled: boolean }): Promise<ManagerState>
}

const STYLE_ID = "local-llm-manager-style"

const SERVER_PRESETS = [
  { id: "local", name: "Strata Local", baseURL: "http://127.0.0.1:8001/v1" },
  { id: "local-2", name: "Strata Local-2", baseURL: "http://127.0.0.1:8003/v1" },
  { id: "ollama", name: "Ollama", baseURL: "http://127.0.0.1:11434/v1" },
  { id: "llamacpp", name: "llama.cpp", baseURL: "http://127.0.0.1:8080/v1" },
  { id: "lmstudio", name: "LM Studio", baseURL: "http://127.0.0.1:1234/v1" },
  { id: "vllm", name: "vLLM", baseURL: "http://127.0.0.1:8000/v1" },
] as const

const CONTEXT_PRESETS = [
  { label: "32K", value: 32768 },
  { label: "64K", value: 65536 },
  { label: "128K", value: 131072 },
  { label: "256K", value: 262144 },
  { label: "512K", value: 524288 },
  { label: "1M", value: 1048576 },
] as const

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "—"
  if (n >= 1048576 && n % 1048576 === 0) return `${n / 1048576}M`
  if (n >= 1024 && n % 1024 === 0) return `${n / 1024}K`
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

function autoSplitLimits(context: number): { input: number; output: number } {
  const ctx = Number.isFinite(context) && context > 0 ? Math.floor(context) : 32768
  const output = Math.min(32768, Math.max(1024, Math.floor(ctx / 4)))
  const input = Math.max(1024, ctx - output)
  return { input, output }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err)
}

async function retryRpc<T>(call: () => Promise<T>, attempts = 8, delayMs = 600): Promise<T | undefined> {
  for (let i = 0; i < attempts; i++) {
    try {
      return await call()
    } catch {
      if (i + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
  return undefined
}

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement("style")
  style.id = STYLE_ID
  style.textContent = `
[data-slot="titlebar-update"]:has(use[href="#opencode-v2-icon-models"]) {
  background: transparent !important;
  border-color: transparent !important;
}
[data-slot="titlebar-update"]:has(use[href="#opencode-v2-icon-models"]) > button {
  background: transparent !important;
  color: var(--v2-icon-icon-muted, var(--v2-text-text-muted, rgba(145, 145, 145, 0.92))) !important;
}
[data-slot="titlebar-update"]:has(use[href="#opencode-v2-icon-models"]) > button:hover {
  background: var(--v2-overlay-simple-overlay-hover, rgba(128, 128, 128, 0.16)) !important;
}
[data-slot="titlebar-update"]:has(use[href="#opencode-v2-icon-models"]) [data-slot="titlebar-update-label"] {
  color: var(--v2-text-text-muted, rgba(145, 145, 145, 0.92)) !important;
}
.llm-mgr-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  border: 1px solid var(--v2-border-border-base, rgba(128, 128, 128, 0.25));
  background: var(--v2-surface-surface-subtle, rgba(128, 128, 128, 0.1));
  color: inherit;
  opacity: 0.85;
}
.llm-mgr-badge-accent {
  border-color: color-mix(in oklab, #10b981 45%, transparent);
  background: color-mix(in oklab, #10b981 14%, transparent);
  color: #10b981;
  opacity: 1;
}
.llm-mgr-badge-warn {
  border-color: color-mix(in oklab, #f59e0b 45%, transparent);
  background: color-mix(in oklab, #f59e0b 14%, transparent);
  color: #f59e0b;
  opacity: 1;
}
.llm-mgr-badge-danger {
  border-color: color-mix(in oklab, #ef4444 45%, transparent);
  background: color-mix(in oklab, #ef4444 14%, transparent);
  color: #ef4444;
  opacity: 1;
}
.llm-mgr-row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.llm-mgr-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.llm-mgr-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: 13px;
}
.llm-mgr-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.llm-mgr-field-label {
  font-weight: 500;
  font-size: 12px;
  opacity: 0.85;
}
.llm-mgr-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.llm-mgr-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.llm-mgr-probe-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 280px;
  overflow-y: auto;
  padding: 2px 0;
}
.llm-mgr-probe-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--v2-border-border-base, rgba(128, 128, 128, 0.22));
  cursor: pointer;
}
.llm-mgr-probe-item:hover {
  background: var(--v2-overlay-simple-overlay-hover, rgba(128, 128, 128, 0.08));
}
.llm-mgr-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
`
  document.head.appendChild(style)
}

export default Plugin.define({
  i18n: {
    en: {
      "llm.title": "Local LLM",
      "llm.description": "Add, edit, discover, and remove Local LLM providers & models, and toggle all cloud providers at once.",
      "llm.titlebar.label": "Local LLM",
      "llm.titlebar.title": "Open Local LLM Manager (Settings → Local LLM)",
      "llm.cmd.open": "Open Local LLM Manager",
      "llm.cmd.disableCloud": "Disable All Cloud Providers (Local-Only Mode)",
      "llm.cmd.enableCloud": "Re-enable Cloud Providers",
      "llm.refresh": "Refresh",
      "llm.addProvider": "Add Provider",
      "llm.cloud.section": "Cloud Providers",
      "llm.cloud.killSwitch.title": "Disable All Cloud Providers",
      "llm.cloud.killSwitch.descOn": "Local-only mode is ON. All cloud providers are hidden from the model picker.",
      "llm.cloud.killSwitch.descOff": "Hide every cloud provider (OpenAI, Google, Hugging Face, OpenCode, etc.) in one click.",
      "llm.cloud.disableAllBtn": "Disable All Cloud",
      "llm.cloud.enableAllBtn": "Enable Cloud Providers",
      "llm.cloud.blockedBadge": "Local-Only Active",
      "llm.cloud.activeBadge": "Cloud Active",
      "llm.cloud.showList": "Show cloud providers",
      "llm.cloud.hideList": "Hide cloud providers",
      "llm.cloud.none": "No cloud providers detected.",
      "llm.cloud.modelsCount": "models",
      "llm.cloud.toastDisabled": "All cloud providers disabled (Local-Only Mode).",
      "llm.cloud.toastEnabled": "Cloud providers re-enabled.",
      "llm.provider.empty": "No local providers configured yet. Click \"Add Provider\" to connect Ollama, llama.cpp, Strata, LM Studio, or vLLM.",
      "llm.provider.discover": "Discover Models",
      "llm.provider.addModel": "Add Model",
      "llm.provider.edit": "Edit",
      "llm.provider.delete": "Delete",
      "llm.provider.noModels": "No models registered under this provider yet. Click \"Discover Models\" or \"Add Model\".",
      "llm.model.setDefault": "Set Default",
      "llm.model.defaultBadge": "Default",
      "llm.model.disabledBadge": "Disabled",
      "llm.model.toolsBadge": "Tools",
      "llm.model.visionBadge": "Vision",
      "llm.model.variantsBadge": "Reasoning",
      "llm.dialog.addProvider": "Add Local Provider",
      "llm.dialog.editProvider": "Edit Local Provider",
      "llm.dialog.presets": "Quick Presets",
      "llm.dialog.providerId": "Provider ID (used as prefix, e.g. local, ollama)",
      "llm.dialog.providerName": "Display Name",
      "llm.dialog.baseURL": "OpenAI-Compatible Base URL",
      "llm.dialog.apiKey": "API Key (leave 'local' if not required)",
      "llm.dialog.disableTimeout": "Disable overall request timeout (recommended for local LLMs)",
      "llm.dialog.headerTimeout": "Header / Chunk Timeout (seconds)",
      "llm.dialog.testConnection": "Test Connection",
      "llm.dialog.save": "Save",
      "llm.dialog.cancel": "Cancel",
      "llm.dialog.addModel": "Add Model",
      "llm.dialog.editModel": "Edit Model",
      "llm.dialog.modelId": "Model ID (exact ID served by /v1/models)",
      "llm.dialog.modelName": "Display Name",
      "llm.dialog.contextPresets": "Context Size Presets",
      "llm.dialog.context": "Context Tokens",
      "llm.dialog.input": "Max Input",
      "llm.dialog.output": "Max Output",
      "llm.dialog.tools": "Enable Tool Calling",
      "llm.dialog.vision": "Enable Vision (Image Input)",
      "llm.dialog.variants": "Enable Reasoning Effort Variants (low / medium / high / xhigh)",
      "llm.dialog.discoverTitle": "Discover Models from Endpoint",
      "llm.dialog.discoverImport": "Import Selected",
      "llm.dialog.discoverEmpty": "Server responded, but no models are currently loaded.",
      "llm.dialog.alreadyAdded": "Added",
      "llm.dialog.confirmDeleteProvider": "Delete Local Provider?",
      "llm.dialog.confirmDeleteModel": "Remove Model?",
      "llm.dialog.delete": "Delete",
      "llm.toast.saved": "Saved and reloaded providers.",
      "llm.toast.error": "Action failed",
    },
    ja: {
      "llm.title": "ローカル LLM",
      "llm.description": "ローカル LLM のプロバイダとモデルを GUI で簡単に追加・編集・検出・削除でき、クラウドプロバイダを一括無効化できます。",
      "llm.titlebar.label": "Local LLM",
      "llm.titlebar.title": "ローカル LLM マネージャーを開く（設定 → ローカル LLM）",
      "llm.cmd.open": "ローカル LLM マネージャーを開く",
      "llm.cmd.disableCloud": "クラウドプロバイダを一括無効化（ローカル専用モード）",
      "llm.cmd.enableCloud": "クラウドプロバイダを再有効化",
      "llm.refresh": "更新",
      "llm.addProvider": "プロバイダ追加",
      "llm.cloud.section": "クラウドプロバイダ管理",
      "llm.cloud.killSwitch.title": "クラウドプロバイダを一括無効化",
      "llm.cloud.killSwitch.descOn": "ローカル専用モードが有効です。すべてのクラウドプロバイダがモデル一覧から非表示になっています。",
      "llm.cloud.killSwitch.descOff": "OpenAI / Google / Hugging Face / OpenCode などのクラウドプロバイダをワンクリックで一括無効化します。",
      "llm.cloud.disableAllBtn": "クラウドを一括無効化",
      "llm.cloud.enableAllBtn": "クラウドを再有効化",
      "llm.cloud.blockedBadge": "ローカル専用 ON",
      "llm.cloud.activeBadge": "クラウド有効",
      "llm.cloud.showList": "クラウド一覧を表示",
      "llm.cloud.hideList": "クラウド一覧を隠す",
      "llm.cloud.none": "クラウドプロバイダは検出されていません。",
      "llm.cloud.modelsCount": "モデル",
      "llm.cloud.toastDisabled": "すべてのクラウドプロバイダを無効化しました（ローカル専用モード）。",
      "llm.cloud.toastEnabled": "クラウドプロバイダを再有効化しました。",
      "llm.provider.empty": "ローカルプロバイダが未登録です。「プロバイダ追加」から Strata / Ollama / llama.cpp / LM Studio / vLLM を追加できます。",
      "llm.provider.discover": "モデル自動検出",
      "llm.provider.addModel": "モデル追加",
      "llm.provider.edit": "編集",
      "llm.provider.delete": "削除",
      "llm.provider.noModels": "このプロバイダにモデルがありません。「モデル自動検出」または「モデル追加」を押してください。",
      "llm.model.setDefault": "既定にする",
      "llm.model.defaultBadge": "既定",
      "llm.model.disabledBadge": "無効",
      "llm.model.toolsBadge": "ツール",
      "llm.model.visionBadge": "画像",
      "llm.model.variantsBadge": "推論レベル",
      "llm.dialog.addProvider": "ローカルプロバイダを追加",
      "llm.dialog.editProvider": "ローカルプロバイダを編集",
      "llm.dialog.presets": "プリセット",
      "llm.dialog.providerId": "プロバイダ ID（モデル名の接頭辞: 例 local, ollama）",
      "llm.dialog.providerName": "表示名",
      "llm.dialog.baseURL": "OpenAI 互換エンドポイント URL",
      "llm.dialog.apiKey": "API キー（不要なら 'local'）",
      "llm.dialog.disableTimeout": "リクエストタイムアウトを無効化（ローカル LLM 推奨）",
      "llm.dialog.headerTimeout": "ヘッダー / チャンクタイムアウト（秒）",
      "llm.dialog.testConnection": "接続テスト",
      "llm.dialog.save": "保存",
      "llm.dialog.cancel": "キャンセル",
      "llm.dialog.addModel": "モデルを追加",
      "llm.dialog.editModel": "モデルを編集",
      "llm.dialog.modelId": "モデル ID（/v1/models が返す正確な ID）",
      "llm.dialog.modelName": "表示名",
      "llm.dialog.contextPresets": "コンテキスト長プリセット",
      "llm.dialog.context": "コンテキスト長",
      "llm.dialog.input": "最大入力",
      "llm.dialog.output": "最大出力",
      "llm.dialog.tools": "ツール呼び出しを有効化",
      "llm.dialog.vision": "画像入力（Vision）を有効化",
      "llm.dialog.variants": "推論レベル切替（low / medium / high / xhigh）を有効化",
      "llm.dialog.discoverTitle": "サーバーからモデルを自動検出",
      "llm.dialog.discoverImport": "選択したモデルを追加",
      "llm.dialog.discoverEmpty": "サーバーには接続できましたが、ロード済みのモデルがありません。",
      "llm.dialog.alreadyAdded": "登録済",
      "llm.dialog.confirmDeleteProvider": "プロバイダを削除しますか？",
      "llm.dialog.confirmDeleteModel": "モデルを削除しますか？",
      "llm.dialog.delete": "削除",
      "llm.toast.saved": "設定を保存し、プロバイダを再読み込みしました。",
      "llm.toast.error": "操作に失敗しました",
    },
  },
  setup(ctx) {
    const rpc = ctx.client.rpc(LocalLlmRpc) as unknown as RpcLike
    injectStyles()

    const [state, setState] = createSignal<ManagerState | undefined>(undefined)
    const [loading, setLoading] = createSignal(true)
    const [busyAction, setBusyAction] = createSignal(false)
    const [showCloudList, setShowCloudList] = createSignal(false)

    const refresh = async () => {
      setLoading(true)
      try {
        const next = await rpc.getState({})
        setState(next)
      } catch (err) {
        ctx.toast.show({
          title: ctx.t("llm.toast.error"),
          description: errorMessage(err),
          variant: "error",
        })
      } finally {
        setLoading(false)
      }
    }

    void retryRpc(() => rpc.getState({})).then((value) => {
      if (value) setState(value)
      setLoading(false)
    })

    const runMutation = async (action: () => Promise<ManagerState>, toastMessage?: string) => {
      setBusyAction(true)
      try {
        const next = await action()
        setState(next)
        if (toastMessage) {
          ctx.toast.show({
            title: ctx.t("llm.title"),
            description: toastMessage,
            variant: "success",
          })
        }
        return true
      } catch (err) {
        ctx.toast.show({
          title: ctx.t("llm.toast.error"),
          description: errorMessage(err),
          variant: "error",
        })
        return false
      } finally {
        setBusyAction(false)
      }
    }

    const openManager = () => {
      ctx.layout.settings("local-llm")
      void refresh()
    }

    const toggleAllCloud = async (disabled: boolean) => {
      await runMutation(
        () => rpc.setDisableAllCloud({ disabled }),
        ctx.t(disabled ? "llm.cloud.toastDisabled" : "llm.cloud.toastEnabled"),
      )
    }

    // ---------- Titlebar & Command Palette ----------
    ctx.add(TitlebarItem, {
      id: "local-llm-manager-open",
      get label() {
        return ctx.t("llm.titlebar.label")
      },
      get title() {
        return ctx.t("llm.titlebar.title")
      },
      icon: "models",
      get pressed() {
        return state()?.disableAllCloud === true
      },
      run: openManager,
    })

    ctx.add(Command, {
      id: "open",
      get title() {
        return ctx.t("llm.cmd.open")
      },
      keywords: "local llm provider model ollama strata llama cloud",
      section: "model",
      run: openManager,
    })

    ctx.add(Command, {
      id: "disable-cloud",
      get title() {
        return ctx.t("llm.cmd.disableCloud")
      },
      keywords: "cloud disable local only offline openai google",
      section: "model",
      run: () => void toggleAllCloud(true),
    })

    ctx.add(Command, {
      id: "enable-cloud",
      get title() {
        return ctx.t("llm.cmd.enableCloud")
      },
      keywords: "cloud enable restore openai google",
      section: "model",
      run: () => void toggleAllCloud(false),
    })

    // ---------- Dialogs ----------
    const openProviderDialog = (existing?: LocalProviderSummary) => {
      ctx.dialogs.open((dialog) => {
        const [id, setId] = createSignal(existing?.id ?? "local")
        const [name, setName] = createSignal(existing?.name ?? "Local LLM")
        const [baseURL, setBaseURL] = createSignal(existing?.baseURL ?? "http://127.0.0.1:8001/v1")
        const [apiKey, setApiKey] = createSignal(existing?.apiKey ?? "local")
        const [timeoutDisabled, setTimeoutDisabled] = createSignal(existing ? existing.timeoutDisabled : true)
        const [timeoutSec, setTimeoutSec] = createSignal(String(Math.round((existing?.headerTimeout ?? 600000) / 1000)))
        const [testing, setTesting] = createSignal(false)
        const [testStatus, setTestStatus] = createSignal<{ ok: boolean; text: string } | undefined>(undefined)
        const [saving, setSaving] = createSignal(false)

        const applyPreset = (preset: (typeof SERVER_PRESETS)[number]) => {
          if (!existing) setId(preset.id)
          setName(preset.name)
          setBaseURL(preset.baseURL)
          setTestStatus(undefined)
        }

        const testConnection = async () => {
          setTesting(true)
          setTestStatus(undefined)
          try {
            const res = await rpc.probeEndpoint({
              baseURL: baseURL().trim(),
              apiKey: apiKey().trim(),
              providerID: existing?.id,
            })
            if (res.ok) {
              setTestStatus({
                ok: true,
                text: `Connected (${res.models.length} model${res.models.length === 1 ? "" : "s"} detected)`,
              })
            } else {
              setTestStatus({ ok: false, text: res.error ?? "Connection failed" })
            }
          } catch (err) {
            setTestStatus({ ok: false, text: errorMessage(err) })
          } finally {
            setTesting(false)
          }
        }

        const save = async () => {
          setSaving(true)
          const sec = Math.max(10, Number(timeoutSec()) || 600)
          const ok = await runMutation(
            () =>
              rpc.upsertProvider({
                id: id().trim(),
                name: name().trim() || id().trim(),
                baseURL: baseURL().trim(),
                apiKey: apiKey(),
                timeoutDisabled: timeoutDisabled(),
                timeoutMs: sec * 1000,
                headerTimeout: sec * 1000,
                chunkTimeout: sec * 1000,
              }),
            ctx.t("llm.toast.saved"),
          )
          setSaving(false)
          if (ok) dialog.close()
        }

        return (
          <ctx.ui.Dialog
            title={ctx.t(existing ? "llm.dialog.editProvider" : "llm.dialog.addProvider")}
            size="large"
            footer={
              <div class="llm-mgr-row-actions">
                <ctx.ui.Button variant="neutral" busy={testing()} onClick={() => void testConnection()}>
                  {ctx.t("llm.dialog.testConnection")}
                </ctx.ui.Button>
                <ctx.ui.Button variant="ghost" onClick={dialog.close}>
                  {ctx.t("llm.dialog.cancel")}
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="contrast"
                  busy={saving()}
                  disabled={!id().trim() || !baseURL().trim()}
                  onClick={() => void save()}
                >
                  {ctx.t("llm.dialog.save")}
                </ctx.ui.Button>
              </div>
            }
          >
            <div class="llm-mgr-form">
              <Show when={!existing}>
                <div class="llm-mgr-field">
                  <span class="llm-mgr-field-label">{ctx.t("llm.dialog.presets")}</span>
                  <div class="llm-mgr-presets">
                    <For each={SERVER_PRESETS}>
                      {(preset) => (
                        <ctx.ui.Button size="small" variant="neutral" onClick={() => applyPreset(preset)}>
                          {preset.name}
                        </ctx.ui.Button>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.providerId")}</span>
                <ctx.ui.TextInput
                  label={ctx.t("llm.dialog.providerId")}
                  value={id()}
                  onInput={setId}
                  disabled={Boolean(existing)}
                  placeholder="local"
                  autofocus={!existing}
                />
              </div>

              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.providerName")}</span>
                <ctx.ui.TextInput
                  label={ctx.t("llm.dialog.providerName")}
                  value={name()}
                  onInput={setName}
                  placeholder="Strata Local"
                />
              </div>

              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.baseURL")}</span>
                <ctx.ui.TextInput
                  label={ctx.t("llm.dialog.baseURL")}
                  type="url"
                  value={baseURL()}
                  onInput={setBaseURL}
                  placeholder="http://127.0.0.1:8001/v1"
                />
              </div>

              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.apiKey")}</span>
                <ctx.ui.TextInput
                  label={ctx.t("llm.dialog.apiKey")}
                  value={apiKey()}
                  onInput={setApiKey}
                  placeholder="local"
                />
              </div>

              <ctx.ui.Switch
                label={ctx.t("llm.dialog.disableTimeout")}
                checked={timeoutDisabled()}
                onChange={setTimeoutDisabled}
              />

              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.headerTimeout")}</span>
                <ctx.ui.TextInput
                  label={ctx.t("llm.dialog.headerTimeout")}
                  value={timeoutSec()}
                  onInput={setTimeoutSec}
                  placeholder="600"
                />
              </div>

              <Show when={testStatus()}>
                {(status) => (
                  <div
                    class={`llm-mgr-badge ${status().ok ? "llm-mgr-badge-accent" : "llm-mgr-badge-danger"}`}
                    style={{ "align-self": "flex-start", padding: "4px 10px" }}
                  >
                    {status().text}
                  </div>
                )}
              </Show>
            </div>
          </ctx.ui.Dialog>
        )
      })
    }

    const openModelDialog = (provider: LocalProviderSummary, existing?: LocalModelSummary) => {
      ctx.dialogs.open((dialog) => {
        const initCtx = existing?.context ?? 65536
        const split = autoSplitLimits(initCtx)
        const [modelID, setModelID] = createSignal(existing?.id ?? "")
        const [name, setName] = createSignal(existing?.name ?? "")
        const [contextStr, setContextStr] = createSignal(String(initCtx))
        const [inputStr, setInputStr] = createSignal(String(existing?.input ?? split.input))
        const [outputStr, setOutputStr] = createSignal(String(existing?.output ?? split.output))
        const [tools, setTools] = createSignal(existing ? existing.tools : true)
        const [vision, setVision] = createSignal(existing ? existing.vision : false)
        const [reasoningVariants, setReasoningVariants] = createSignal(existing ? existing.reasoningVariants : true)
        const [saving, setSaving] = createSignal(false)

        const applyContext = (ctxVal: number) => {
          setContextStr(String(ctxVal))
          const s = autoSplitLimits(ctxVal)
          setInputStr(String(s.input))
          setOutputStr(String(s.output))
        }

        const onContextInput = (v: string) => {
          setContextStr(v)
          const parsed = Number(v)
          if (Number.isFinite(parsed) && parsed >= 2048) {
            const s = autoSplitLimits(parsed)
            setInputStr(String(s.input))
            setOutputStr(String(s.output))
          }
        }

        const save = async () => {
          setSaving(true)
          const ctxNum = Math.max(2048, Number(contextStr()) || 32768)
          const inNum = Number(inputStr()) || undefined
          const outNum = Number(outputStr()) || undefined
          const ok = await runMutation(
            () =>
              rpc.upsertModel({
                providerID: provider.id,
                modelID: modelID().trim(),
                name: name().trim() || modelID().trim(),
                context: ctxNum,
                input: inNum,
                output: outNum,
                tools: tools(),
                vision: vision(),
                reasoningVariants: reasoningVariants(),
                disabled: existing?.disabled ?? false,
              }),
            ctx.t("llm.toast.saved"),
          )
          setSaving(false)
          if (ok) dialog.close()
        }

        return (
          <ctx.ui.Dialog
            title={`${ctx.t(existing ? "llm.dialog.editModel" : "llm.dialog.addModel")} — ${provider.name}`}
            size="large"
            footer={
              <div class="llm-mgr-row-actions">
                <ctx.ui.Button variant="ghost" onClick={dialog.close}>
                  {ctx.t("llm.dialog.cancel")}
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="contrast"
                  busy={saving()}
                  disabled={!modelID().trim()}
                  onClick={() => void save()}
                >
                  {ctx.t("llm.dialog.save")}
                </ctx.ui.Button>
              </div>
            }
          >
            <div class="llm-mgr-form">
              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.modelId")}</span>
                <ctx.ui.TextInput
                  label={ctx.t("llm.dialog.modelId")}
                  value={modelID()}
                  onInput={(v) => {
                    setModelID(v)
                    if (!existing && !name()) setName(v)
                  }}
                  disabled={Boolean(existing)}
                  placeholder="deepseek-v4.1-flash"
                  autofocus={!existing}
                />
              </div>

              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.modelName")}</span>
                <ctx.ui.TextInput
                  label={ctx.t("llm.dialog.modelName")}
                  value={name()}
                  onInput={setName}
                  placeholder="deepseek-v4.1-flash"
                />
              </div>

              <div class="llm-mgr-field">
                <span class="llm-mgr-field-label">{ctx.t("llm.dialog.contextPresets")}</span>
                <div class="llm-mgr-presets">
                  <For each={CONTEXT_PRESETS}>
                    {(p) => (
                      <ctx.ui.Button
                        size="small"
                        variant={Number(contextStr()) === p.value ? "contrast" : "neutral"}
                        onClick={() => applyContext(p.value)}
                      >
                        {p.label}
                      </ctx.ui.Button>
                    )}
                  </For>
                </div>
              </div>

              <div class="llm-mgr-grid-3">
                <div class="llm-mgr-field">
                  <span class="llm-mgr-field-label">{ctx.t("llm.dialog.context")}</span>
                  <ctx.ui.TextInput
                    label={ctx.t("llm.dialog.context")}
                    value={contextStr()}
                    onInput={onContextInput}
                  />
                </div>
                <div class="llm-mgr-field">
                  <span class="llm-mgr-field-label">{ctx.t("llm.dialog.input")}</span>
                  <ctx.ui.TextInput
                    label={ctx.t("llm.dialog.input")}
                    value={inputStr()}
                    onInput={setInputStr}
                  />
                </div>
                <div class="llm-mgr-field">
                  <span class="llm-mgr-field-label">{ctx.t("llm.dialog.output")}</span>
                  <ctx.ui.TextInput
                    label={ctx.t("llm.dialog.output")}
                    value={outputStr()}
                    onInput={setOutputStr}
                  />
                </div>
              </div>

              <ctx.ui.Switch label={ctx.t("llm.dialog.tools")} checked={tools()} onChange={setTools} />
              <ctx.ui.Switch label={ctx.t("llm.dialog.vision")} checked={vision()} onChange={setVision} />
              <ctx.ui.Switch
                label={ctx.t("llm.dialog.variants")}
                checked={reasoningVariants()}
                onChange={setReasoningVariants}
              />
            </div>
          </ctx.ui.Dialog>
        )
      })
    }

    const openDiscoverDialog = (provider: LocalProviderSummary) => {
      ctx.dialogs.open((dialog) => {
        const [probing, setProbing] = createSignal(true)
        const [error, setError] = createSignal<string | undefined>(undefined)
        const [models, setModels] = createSignal<ProbedModel[]>([])
        const [selected, setSelected] = createSignal<Set<string>>(new Set())
        const [addVariants, setAddVariants] = createSignal(true)
        const [importing, setImporting] = createSignal(false)

        const runProbe = async () => {
          setProbing(true)
          setError(undefined)
          try {
            const res = await rpc.probeEndpoint({
              baseURL: provider.baseURL,
              apiKey: provider.apiKey,
              providerID: provider.id,
            })
            if (!res.ok) {
              setError(res.error ?? "Failed to connect")
              setModels([])
              setSelected(new Set<string>())
            } else {
              setModels(res.models)
              setSelected(new Set(res.models.filter((m) => !m.alreadyAdded).map((m) => m.id)))
            }
          } catch (err) {
            setError(errorMessage(err))
          } finally {
            setProbing(false)
          }
        }

        void runProbe()

        const toggleSelect = (id: string) => {
          const next = new Set(selected())
          if (next.has(id)) next.delete(id)
          else next.add(id)
          setSelected(next)
        }

        const doImport = async () => {
          const chosen = models().filter((m) => selected().has(m.id))
          if (chosen.length === 0) return
          setImporting(true)
          const ok = await runMutation(
            () =>
              rpc.importProbedModels({
                providerID: provider.id,
                reasoningVariants: addVariants(),
                tools: true,
                models: chosen.map((m) => ({
                  id: m.id,
                  name: m.id,
                  context: m.context,
                  vision: m.vision,
                })),
              }),
            ctx.t("llm.toast.saved"),
          )
          setImporting(false)
          if (ok) dialog.close()
        }

        return (
          <ctx.ui.Dialog
            title={`${ctx.t("llm.dialog.discoverTitle")} — ${provider.name}`}
            description={provider.baseURL}
            size="large"
            footer={
              <div class="llm-mgr-row-actions">
                <ctx.ui.Button variant="neutral" busy={probing()} onClick={() => void runProbe()}>
                  {ctx.t("llm.refresh")}
                </ctx.ui.Button>
                <ctx.ui.Button variant="ghost" onClick={dialog.close}>
                  {ctx.t("llm.dialog.cancel")}
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="contrast"
                  busy={importing()}
                  disabled={selected().size === 0}
                  onClick={() => void doImport()}
                >
                  {ctx.t("llm.dialog.discoverImport")} ({selected().size})
                </ctx.ui.Button>
              </div>
            }
          >
            <div class="llm-mgr-form">
              <Show when={probing()}>
                <div style={{ display: "flex", "align-items": "center", gap: "10px", padding: "12px 0" }}>
                  <ctx.ui.Loader />
                  <span>Probing {provider.baseURL}/models ...</span>
                </div>
              </Show>

              <Show when={!probing() && error()}>
                <div class="llm-mgr-badge llm-mgr-badge-danger" style={{ padding: "8px 12px" }}>
                  {error()}
                </div>
              </Show>

              <Show when={!probing() && !error() && models().length === 0}>
                <div style={{ opacity: "0.75", padding: "8px 0" }}>{ctx.t("llm.dialog.discoverEmpty")}</div>
              </Show>

              <Show when={!probing() && models().length > 0}>
                <div class="llm-mgr-probe-list">
                  <For each={models()}>
                    {(m) => (
                      <label class="llm-mgr-probe-item">
                        <div style={{ display: "flex", "align-items": "center", gap: "10px", "min-width": "0" }}>
                          <input
                            type="checkbox"
                            checked={selected().has(m.id)}
                            onChange={() => toggleSelect(m.id)}
                          />
                          <div style={{ display: "flex", "flex-direction": "column", gap: "2px", "min-width": "0" }}>
                            <span class="llm-mgr-mono" style={{ "font-weight": "600", "word-break": "break-all" }}>
                              {m.id}
                            </span>
                            <span style={{ "font-size": "12px", opacity: "0.7" }}>
                              Context: {formatTokens(m.context)}
                            </span>
                          </div>
                        </div>
                        <div class="llm-mgr-row-actions">
                          <Show when={m.vision}>
                            <span class="llm-mgr-badge">{ctx.t("llm.model.visionBadge")}</span>
                          </Show>
                          <Show when={m.alreadyAdded}>
                            <span class="llm-mgr-badge llm-mgr-badge-accent">{ctx.t("llm.dialog.alreadyAdded")}</span>
                          </Show>
                        </div>
                      </label>
                    )}
                  </For>
                </div>

                <ctx.ui.Switch
                  label={ctx.t("llm.dialog.variants")}
                  checked={addVariants()}
                  onChange={setAddVariants}
                />
              </Show>
            </div>
          </ctx.ui.Dialog>
        )
      })
    }

    const confirmDeleteProvider = (provider: LocalProviderSummary) => {
      ctx.dialogs.open((dialog) => {
        const [deleting, setDeleting] = createSignal(false)
        const run = async () => {
          setDeleting(true)
          const ok = await runMutation(
            () => rpc.deleteProvider({ providerID: provider.id }),
            ctx.t("llm.toast.saved"),
          )
          setDeleting(false)
          if (ok) dialog.close()
        }
        return (
          <ctx.ui.Dialog
            title={ctx.t("llm.dialog.confirmDeleteProvider")}
            description={`${provider.name} (${provider.id}) — ${provider.models.length} models`}
            footer={
              <div class="llm-mgr-row-actions">
                <ctx.ui.Button variant="ghost" onClick={dialog.close}>
                  {ctx.t("llm.dialog.cancel")}
                </ctx.ui.Button>
                <ctx.ui.Button variant="danger" busy={deleting()} onClick={() => void run()}>
                  {ctx.t("llm.dialog.delete")}
                </ctx.ui.Button>
              </div>
            }
          >
            <div class="llm-mgr-mono">{provider.baseURL}</div>
          </ctx.ui.Dialog>
        )
      })
    }

    const confirmDeleteModel = (provider: LocalProviderSummary, model: LocalModelSummary) => {
      ctx.dialogs.open((dialog) => {
        const [deleting, setDeleting] = createSignal(false)
        const run = async () => {
          setDeleting(true)
          const ok = await runMutation(
            () => rpc.deleteModel({ providerID: provider.id, modelID: model.id }),
            ctx.t("llm.toast.saved"),
          )
          setDeleting(false)
          if (ok) dialog.close()
        }
        return (
          <ctx.ui.Dialog
            title={ctx.t("llm.dialog.confirmDeleteModel")}
            description={`${provider.id}/${model.id}`}
            footer={
              <div class="llm-mgr-row-actions">
                <ctx.ui.Button variant="ghost" onClick={dialog.close}>
                  {ctx.t("llm.dialog.cancel")}
                </ctx.ui.Button>
                <ctx.ui.Button variant="danger" busy={deleting()} onClick={() => void run()}>
                  {ctx.t("llm.dialog.delete")}
                </ctx.ui.Button>
              </div>
            }
          >
            <div>{model.name}</div>
          </ctx.ui.Dialog>
        )
      })
    }

    // ---------- Settings Page ----------
    ctx.add(SettingsPage, {
      id: "local-llm",
      get title() {
        return ctx.t("llm.title")
      },
      icon: "models",
      entries: [
        {
          id: "local-llm-cloud-kill-switch",
          title: "Disable All Cloud Providers",
          description: "Hide all cloud providers in one click for Local-Only Mode",
          keywords: "cloud disable local offline openai google huggingface",
        },
        {
          id: "local-llm-providers",
          title: "Local LLM Providers & Models",
          description: "Add, discover, edit, and remove local OpenAI-compatible providers and models",
          keywords: "local llm ollama strata llama vllm lmstudio model",
        },
      ],
      render: () => <ManagerView />,
    })

    function ManagerView() {
      const totalCloudModels = createMemo(() =>
        (state()?.cloudProviders ?? []).reduce((sum, p) => sum + p.modelCount, 0),
      )
      const disabledCloudCount = createMemo(() =>
        (state()?.cloudProviders ?? []).filter((p) => p.disabled).length,
      )

      const toggleSingleCloud = (cp: CloudProviderSummary, enabled: boolean) => {
        void runMutation(() => rpc.setCloudProviderDisabled({ providerID: cp.id, disabled: !enabled }))
      }

      const toggleModelEnabled = (provider: LocalProviderSummary, model: LocalModelSummary, enabled: boolean) => {
        void runMutation(() =>
          rpc.upsertModel({
            providerID: provider.id,
            modelID: model.id,
            name: model.name,
            context: model.context,
            input: model.input,
            output: model.output,
            tools: model.tools,
            vision: model.vision,
            reasoningVariants: model.reasoningVariants,
            disabled: !enabled,
          }),
        )
      }

      return (
        <ctx.ui.SettingsLayout
          title={ctx.t("llm.title")}
          description={ctx.t("llm.description")}
          actions={
            <div class="llm-mgr-row-actions">
              <ctx.ui.Button icon="refresh" variant="neutral" busy={loading()} onClick={() => void refresh()}>
                {ctx.t("llm.refresh")}
              </ctx.ui.Button>
              <ctx.ui.Button icon="plus" variant="contrast" onClick={() => openProviderDialog()}>
                {ctx.t("llm.addProvider")}
              </ctx.ui.Button>
            </div>
          }
        >
          <Show
            when={state()}
            fallback={
              <div style={{ display: "flex", "align-items": "center", gap: "10px", padding: "16px 0" }}>
                <ctx.ui.Loader />
                <span>Loading...</span>
              </div>
            }
          >
            {(s) => (
              <>
                {/* ---------- Cloud Providers One-Click Control ---------- */}
                <ctx.ui.SettingsSection title={ctx.t("llm.cloud.section")}>
                  <ctx.ui.SettingsRow
                    id="local-llm-cloud-kill-switch"
                    title={
                      <span class="llm-mgr-title-line">
                        <span>{ctx.t("llm.cloud.killSwitch.title")}</span>
                        <span
                          class={`llm-mgr-badge ${s().disableAllCloud ? "llm-mgr-badge-accent" : "llm-mgr-badge-warn"}`}
                        >
                          {ctx.t(s().disableAllCloud ? "llm.cloud.blockedBadge" : "llm.cloud.activeBadge")}
                        </span>
                      </span>
                    }
                    description={
                      <span>
                        {ctx.t(s().disableAllCloud ? "llm.cloud.killSwitch.descOn" : "llm.cloud.killSwitch.descOff")}{" "}
                        ({disabledCloudCount()}/{s().cloudProviders.length} active disabled · {totalCloudModels()}{" "}
                        {ctx.t("llm.cloud.modelsCount")} · {s().catalogCloudCount} catalog)
                      </span>
                    }
                  >
                    <div class="llm-mgr-row-actions">
                      <ctx.ui.Button
                        size="small"
                        variant="ghost"
                        onClick={() => setShowCloudList((v) => !v)}
                      >
                        {ctx.t(showCloudList() ? "llm.cloud.hideList" : "llm.cloud.showList")} (
                        {s().cloudProviders.length})
                      </ctx.ui.Button>
                      <ctx.ui.Button
                        icon={s().disableAllCloud ? "check" : "circle-ban-sign"}
                        variant={s().disableAllCloud ? "contrast" : "danger"}
                        busy={busyAction()}
                        onClick={() => void toggleAllCloud(!s().disableAllCloud)}
                      >
                        {ctx.t(s().disableAllCloud ? "llm.cloud.enableAllBtn" : "llm.cloud.disableAllBtn")}
                      </ctx.ui.Button>
                    </div>
                  </ctx.ui.SettingsRow>

                  <Show when={showCloudList()}>
                    <Show
                      when={s().cloudProviders.length > 0}
                      fallback={
                        <ctx.ui.SettingsRow title={ctx.t("llm.cloud.none")} />
                      }
                    >
                      <For each={s().cloudProviders}>
                        {(cp) => (
                          <ctx.ui.SettingsRow
                            title={
                              <span class="llm-mgr-title-line">
                                <span>{cp.name}</span>
                                <span class="llm-mgr-badge llm-mgr-mono">{cp.id}</span>
                                <span class="llm-mgr-badge">
                                  {cp.modelCount} {ctx.t("llm.cloud.modelsCount")}
                                </span>
                              </span>
                            }
                            description={cp.baseURL || cp.integrationID || cp.id}
                          >
                            <ctx.ui.Switch
                              label={cp.name}
                              hideLabel
                              checked={!cp.disabled}
                              disabled={s().disableAllCloud || busyAction()}
                              onChange={(enabled) => toggleSingleCloud(cp, enabled)}
                            />
                          </ctx.ui.SettingsRow>
                        )}
                      </For>
                    </Show>
                  </Show>
                </ctx.ui.SettingsSection>

                {/* ---------- Local Providers & Models ---------- */}
                <Show
                  when={s().localProviders.length > 0}
                  fallback={
                    <ctx.ui.SettingsSection title="Local Providers">
                      <ctx.ui.SettingsRow
                        id="local-llm-providers"
                        title={ctx.t("llm.provider.empty")}
                      >
                        <ctx.ui.Button icon="plus" variant="contrast" onClick={() => openProviderDialog()}>
                          {ctx.t("llm.addProvider")}
                        </ctx.ui.Button>
                      </ctx.ui.SettingsRow>
                    </ctx.ui.SettingsSection>
                  }
                >
                  <For each={s().localProviders}>
                    {(provider, idx) => (
                      <ctx.ui.SettingsSection title={`${provider.name} (${provider.id})`}>
                        <ctx.ui.SettingsRow
                          id={idx() === 0 ? "local-llm-providers" : undefined}
                          title={
                            <span class="llm-mgr-title-line">
                              <span class="llm-mgr-mono">{provider.baseURL}</span>
                              <span class="llm-mgr-badge">
                                {provider.models.length} {ctx.t("llm.cloud.modelsCount")}
                              </span>
                            </span>
                          }
                          description={provider.package}
                        >
                          <div class="llm-mgr-row-actions">
                            <ctx.ui.Button
                              size="small"
                              icon="magnifying-glass"
                              variant="neutral"
                              onClick={() => openDiscoverDialog(provider)}
                            >
                              {ctx.t("llm.provider.discover")}
                            </ctx.ui.Button>
                            <ctx.ui.Button
                              size="small"
                              icon="plus"
                              variant="contrast"
                              onClick={() => openModelDialog(provider)}
                            >
                              {ctx.t("llm.provider.addModel")}
                            </ctx.ui.Button>
                            <ctx.ui.Tooltip value={ctx.t("llm.provider.edit")}>
                              <ctx.ui.IconButton
                                size="small"
                                icon="edit"
                                label={ctx.t("llm.provider.edit")}
                                onClick={() => openProviderDialog(provider)}
                              />
                            </ctx.ui.Tooltip>
                            <ctx.ui.Tooltip value={ctx.t("llm.provider.delete")}>
                              <ctx.ui.IconButton
                                size="small"
                                icon="trash"
                                label={ctx.t("llm.provider.delete")}
                                onClick={() => confirmDeleteProvider(provider)}
                              />
                            </ctx.ui.Tooltip>
                          </div>
                        </ctx.ui.SettingsRow>

                        <Show
                          when={provider.models.length > 0}
                          fallback={<ctx.ui.SettingsRow title={ctx.t("llm.provider.noModels")} />}
                        >
                          <For each={provider.models}>
                            {(model) => {
                              const fullRef = () => `${provider.id}/${model.id}`
                              const isDefault = () => s().defaultModel === fullRef()
                              return (
                                <ctx.ui.SettingsRow
                                  title={
                                    <span class="llm-mgr-title-line">
                                      <span>{model.name}</span>
                                      <Show when={isDefault()}>
                                        <span class="llm-mgr-badge llm-mgr-badge-accent">
                                          {ctx.t("llm.model.defaultBadge")}
                                        </span>
                                      </Show>
                                      <Show when={model.disabled}>
                                        <span class="llm-mgr-badge llm-mgr-badge-danger">
                                          {ctx.t("llm.model.disabledBadge")}
                                        </span>
                                      </Show>
                                      <Show when={model.tools}>
                                        <span class="llm-mgr-badge">{ctx.t("llm.model.toolsBadge")}</span>
                                      </Show>
                                      <Show when={model.vision}>
                                        <span class="llm-mgr-badge">{ctx.t("llm.model.visionBadge")}</span>
                                      </Show>
                                      <Show when={model.reasoningVariants}>
                                        <span class="llm-mgr-badge">{ctx.t("llm.model.variantsBadge")}</span>
                                      </Show>
                                    </span>
                                  }
                                  description={
                                    <span class="llm-mgr-mono">
                                      {fullRef()} · ctx {formatTokens(model.context)} · in {formatTokens(model.input)}{" "}
                                      · out {formatTokens(model.output)}
                                    </span>
                                  }
                                >
                                  <div class="llm-mgr-row-actions">
                                    <Show when={!isDefault()}>
                                      <ctx.ui.Button
                                        size="small"
                                        variant="ghost"
                                        disabled={busyAction()}
                                        onClick={() =>
                                          void runMutation(
                                            () => rpc.setDefaultModel({ model: fullRef() }),
                                            ctx.t("llm.toast.saved"),
                                          )
                                        }
                                      >
                                        {ctx.t("llm.model.setDefault")}
                                      </ctx.ui.Button>
                                    </Show>
                                    <ctx.ui.Switch
                                      label={model.name}
                                      hideLabel
                                      checked={!model.disabled}
                                      disabled={busyAction()}
                                      onChange={(enabled) => toggleModelEnabled(provider, model, enabled)}
                                    />
                                    <ctx.ui.Tooltip value={ctx.t("llm.provider.edit")}>
                                      <ctx.ui.IconButton
                                        size="small"
                                        icon="edit"
                                        label={ctx.t("llm.provider.edit")}
                                        onClick={() => openModelDialog(provider, model)}
                                      />
                                    </ctx.ui.Tooltip>
                                    <ctx.ui.Tooltip value={ctx.t("llm.provider.delete")}>
                                      <ctx.ui.IconButton
                                        size="small"
                                        icon="trash"
                                        label={ctx.t("llm.provider.delete")}
                                        onClick={() => confirmDeleteModel(provider, model)}
                                      />
                                    </ctx.ui.Tooltip>
                                  </div>
                                </ctx.ui.SettingsRow>
                              )
                            }}
                          </For>
                        </Show>
                      </ctx.ui.SettingsSection>
                    )}
                  </For>
                </Show>
              </>
            )}
          </Show>
        </ctx.ui.SettingsLayout>
      )
    }

    onCleanup(() => {
      document.getElementById(STYLE_ID)?.remove()
    })
  },
})
