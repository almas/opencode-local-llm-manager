import type { Rpc } from "@opencode/schema/rpc"

export interface LocalModelSummary {
  id: string
  name: string
  context: number
  input: number
  output: number
  tools: boolean
  vision: boolean
  reasoningVariants: boolean
  disabled: boolean
}

export interface LocalProviderSummary {
  id: string
  name: string
  package: string
  baseURL: string
  apiKey: string
  timeoutDisabled: boolean
  timeoutMs: number
  headerTimeout: number
  chunkTimeout: number
  models: LocalModelSummary[]
}

export interface CloudProviderSummary {
  id: string
  name: string
  baseURL: string
  modelCount: number
  disabled: boolean
  individuallyDisabled: boolean
  integrationID: string
}

export interface ProbedModel {
  id: string
  context: number
  vision: boolean
  alreadyAdded: boolean
}

export interface ManagerState {
  configPath: string
  defaultModel: string
  disableAllCloud: boolean
  disabledCloudIds: string[]
  catalogCloudCount: number
  localProviders: LocalProviderSummary[]
  cloudProviders: CloudProviderSummary[]
}

export interface UpsertProviderInput {
  id: string
  name: string
  baseURL: string
  apiKey?: string
  package?: string
  timeoutDisabled?: boolean
  timeoutMs?: number
  headerTimeout?: number
  chunkTimeout?: number
}

export interface UpsertModelInput {
  providerID: string
  modelID: string
  name?: string
  context: number
  input?: number
  output?: number
  tools?: boolean
  vision?: boolean
  reasoningVariants?: boolean
  disabled?: boolean
}

export interface ProbeEndpointInput {
  baseURL: string
  apiKey?: string
  providerID?: string
}

export interface ProbeEndpointOutput {
  ok: boolean
  error?: string
  models: ProbedModel[]
}

export interface ImportProbedModelsInput {
  providerID: string
  reasoningVariants?: boolean
  tools?: boolean
  models: Array<{
    id: string
    name?: string
    context: number
    vision?: boolean
  }>
}

const modelSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    context: { type: "number" },
    input: { type: "number" },
    output: { type: "number" },
    tools: { type: "boolean" },
    vision: { type: "boolean" },
    reasoningVariants: { type: "boolean" },
    disabled: { type: "boolean" },
  },
  required: ["id", "name", "context", "input", "output", "tools", "vision", "reasoningVariants", "disabled"],
} as const

const localProviderSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    package: { type: "string" },
    baseURL: { type: "string" },
    apiKey: { type: "string" },
    timeoutDisabled: { type: "boolean" },
    timeoutMs: { type: "number" },
    headerTimeout: { type: "number" },
    chunkTimeout: { type: "number" },
    models: { type: "array", items: modelSchema },
  },
  required: [
    "id",
    "name",
    "package",
    "baseURL",
    "apiKey",
    "timeoutDisabled",
    "timeoutMs",
    "headerTimeout",
    "chunkTimeout",
    "models",
  ],
} as const

const cloudProviderSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    baseURL: { type: "string" },
    modelCount: { type: "number" },
    disabled: { type: "boolean" },
    individuallyDisabled: { type: "boolean" },
    integrationID: { type: "string" },
  },
  required: ["id", "name", "baseURL", "modelCount", "disabled", "individuallyDisabled", "integrationID"],
} as const

const stateOutput = {
  type: "object",
  properties: {
    configPath: { type: "string" },
    defaultModel: { type: "string" },
    disableAllCloud: { type: "boolean" },
    disabledCloudIds: { type: "array", items: { type: "string" } },
    catalogCloudCount: { type: "number" },
    localProviders: { type: "array", items: localProviderSchema },
    cloudProviders: { type: "array", items: cloudProviderSchema },
  },
  required: [
    "configPath",
    "defaultModel",
    "disableAllCloud",
    "disabledCloudIds",
    "catalogCloudCount",
    "localProviders",
    "cloudProviders",
  ],
} as const

export const LocalLlmRpc = {
  id: "local-llm-manager",
  methods: {
    getState: {
      input: { type: "object", properties: {} },
      output: stateOutput,
    },
    upsertProvider: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          baseURL: { type: "string" },
          apiKey: { type: "string" },
          package: { type: "string" },
          timeoutDisabled: { type: "boolean" },
          timeoutMs: { type: "number" },
          headerTimeout: { type: "number" },
          chunkTimeout: { type: "number" },
        },
        required: ["id", "name", "baseURL"],
      },
      output: stateOutput,
    },
    deleteProvider: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string" },
        },
        required: ["providerID"],
      },
      output: stateOutput,
    },
    upsertModel: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string" },
          modelID: { type: "string" },
          name: { type: "string" },
          context: { type: "number" },
          input: { type: "number" },
          output: { type: "number" },
          tools: { type: "boolean" },
          vision: { type: "boolean" },
          reasoningVariants: { type: "boolean" },
          disabled: { type: "boolean" },
        },
        required: ["providerID", "modelID", "context"],
      },
      output: stateOutput,
    },
    deleteModel: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string" },
          modelID: { type: "string" },
        },
        required: ["providerID", "modelID"],
      },
      output: stateOutput,
    },
    setDefaultModel: {
      input: {
        type: "object",
        properties: {
          model: { type: "string" },
        },
        required: ["model"],
      },
      output: stateOutput,
    },
    probeEndpoint: {
      input: {
        type: "object",
        properties: {
          baseURL: { type: "string" },
          apiKey: { type: "string" },
          providerID: { type: "string" },
        },
        required: ["baseURL"],
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          error: { type: "string" },
          models: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                context: { type: "number" },
                vision: { type: "boolean" },
                alreadyAdded: { type: "boolean" },
              },
              required: ["id", "context", "vision", "alreadyAdded"],
            },
          },
        },
        required: ["ok", "models"],
      },
    },
    importProbedModels: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string" },
          reasoningVariants: { type: "boolean" },
          tools: { type: "boolean" },
          models: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                context: { type: "number" },
                vision: { type: "boolean" },
              },
              required: ["id", "context"],
            },
          },
        },
        required: ["providerID", "models"],
      },
      output: stateOutput,
    },
    setDisableAllCloud: {
      input: {
        type: "object",
        properties: {
          disabled: { type: "boolean" },
        },
        required: ["disabled"],
      },
      output: stateOutput,
    },
    setCloudProviderDisabled: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string" },
          disabled: { type: "boolean" },
        },
        required: ["providerID", "disabled"],
      },
      output: stateOutput,
    },
  },
  events: {},
} satisfies Rpc.PortableDefinition
