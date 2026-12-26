export interface ModelOption {
  id: string
  display_name?: string
  context_window_tokens?: number
  max_output_tokens?: number
  safety_margin_tokens?: number
  capacity_source?: string
}

export type ModelDiscoveryState = {
  status: 'idle' | 'success' | 'manual'
  message?: string
}

export type ReadinessStatus =
  | 'detected'
  | 'unverified'
  | 'testing'
  | 'ready'
  | 'auth_required'
  | 'quota_limited'
  | 'unavailable'

export const PROVIDER_OPTIONS = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic Claude' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'qwen', label: '通义千问' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: '__custom_openai_compatible__', label: '自定义 OpenAI 兼容' },
]

export const API_KEY_PORTALS = [
  { provider: 'deepseek', url: 'https://platform.deepseek.com/api_keys' },
  { provider: 'qwen', url: 'https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key' },
  { provider: 'openai', url: 'https://platform.openai.com/api-keys' },
  { provider: 'anthropic', url: 'https://platform.claude.com/settings/keys' },
  { provider: 'gemini', url: 'https://aistudio.google.com/apikey' },
]

export const CUSTOM_PROVIDER_VALUE = '__custom_openai_compatible__'
export const PROVIDER_ID_PATTERN = /^[A-Za-z0-9_-]+$/

const PROVIDER_LABEL_MAP: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic Claude',
  deepseek: 'DeepSeek',
  qwen: '通义千问',
  gemini: 'Google Gemini',
  local_llama_cpp: '司命本地 AI',
}

const PROVIDER_COLOR_MAP: Record<string, string> = {
  openai: 'green',
  anthropic: 'purple',
  deepseek: 'blue',
  qwen: 'orange',
  gemini: 'cyan',
  local_llama_cpp: 'green',
}

export const providerLabel = (provider?: string | null) => (
  provider ? PROVIDER_LABEL_MAP[provider] || provider : ''
)

export const providerColor = (provider?: string | null) => (
  provider ? PROVIDER_COLOR_MAP[provider] || 'default' : 'default'
)

export const isKnownProvider = (provider?: string | null) => Boolean(
  provider && PROVIDER_LABEL_MAP[provider],
)

export const isCustomProviderSelection = (provider?: string) => (
  provider === CUSTOM_PROVIDER_VALUE
)

export const resolveProviderForSubmit = (values: {
  provider?: string
  custom_provider?: string
}) => (
  isCustomProviderSelection(values.provider)
    ? String(values.custom_provider || '').trim()
    : values.provider
)

// Capacity evidence only: available model IDs come from the provider's models API.
const DEEPSEEK_MODEL_CAPACITIES: ModelOption[] = [
  'deepseek-flash',
  'deepseek-v4-pro',
  'deepseek-v4-flash',
  'deepseek-v4-flash-vision-exp',
].map((id) => ({
  id,
  context_window_tokens: 1_000_000,
  max_output_tokens: 384_000,
  safety_margin_tokens: 512,
  capacity_source: 'deepseek_model_docs_2026_09_11',
}))

const GEMINI_MODEL_CAPACITIES: ModelOption[] = [
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
].map((id) => ({
  id,
  display_name: id,
  context_window_tokens: 1_048_576,
  max_output_tokens: 65_536,
  safety_margin_tokens: 512,
  capacity_source: 'gemini_model_docs_2026_08_30',
}))

export const READINESS_LABELS: Record<ReadinessStatus, string> = {
  detected: '已检测，待验证',
  unverified: '待验证',
  testing: '正在测试',
  ready: '可用',
  auth_required: '需要登录',
  quota_limited: '额度受限',
  unavailable: '暂不可用',
}

export const readinessColor = (status: ReadinessStatus) => {
  if (status === 'ready') return 'success'
  if (status === 'testing') return 'processing'
  if (status === 'auth_required' || status === 'quota_limited') return 'warning'
  if (status === 'unavailable') return 'error'
  return 'default'
}

const FALLBACK_OUTPUT_LIMIT = 16000
const MODEL_OUTPUT_LIMITS: Record<string, number> = {
  'deepseek:deepseek-flash': 384000,
  'deepseek:deepseek-v4-pro': 384000,
  'deepseek:deepseek-v4-flash': 384000,
  'deepseek:deepseek-v4-flash-vision-exp': 384000,
  'gemini:gemini-3-pro-preview': 65536,
  'gemini:gemini-3-flash-preview': 65536,
  'gemini:gemini-2.5-pro': 65536,
  'gemini:gemini-2.5-flash': 65536,
  'gemini:gemini-2.5-flash-lite': 65536,
}
const PROVIDER_OUTPUT_LIMITS: Record<string, number> = {
  gemini: 65536,
}

const OFFICIAL_API_HOSTS: Record<string, Set<string>> = {
  openai: new Set(['api.openai.com']),
  anthropic: new Set(['api.anthropic.com']),
  deepseek: new Set(['api.deepseek.com']),
  gemini: new Set(['generativelanguage.googleapis.com']),
  qwen: new Set([
    'dashscope.aliyuncs.com',
    'dashscope-intl.aliyuncs.com',
    'dashscope-us.aliyuncs.com',
    'dashscope-eu.aliyuncs.com',
  ]),
}

export const usesDocumentedModelCatalog = (
  provider?: string,
  baseUrlOverride?: string,
) => {
  const officialHosts = provider ? OFFICIAL_API_HOSTS[provider] : undefined
  if (!officialHosts) return false
  if (!baseUrlOverride?.trim()) return true
  try {
    const endpoint = new URL(baseUrlOverride)
    return endpoint.protocol === 'https:' && officialHosts.has(endpoint.hostname.toLowerCase())
  } catch {
    return false
  }
}

export const fallbackModelOptions = (provider?: string): ModelOption[] => {
  void provider
  return []
}

export const normalizeDefaultModel = (provider: string, model: string) => {
  if (provider === 'deepseek' && model === 'deepseek-v3') return 'deepseek-v4-flash'
  if (provider === 'gemini' && model.startsWith('models/')) {
    return model.slice('models/'.length)
  }
  return model
}

export const normalizeProviderModelOptions = (provider: string, options: ModelOption[]) => {
  if (provider !== 'deepseek' && provider !== 'gemini') return options
  const normalized = options
    .map((option) => ({
      ...option,
      id: normalizeDefaultModel(provider, option.id.trim()),
      display_name: normalizeDefaultModel(provider, option.display_name || option.id),
    }))
    .filter((option) => option.id.length > 0)
  const unique = Array.from(new Map(normalized.map((option) => [option.id, option])).values())
  return unique
}

export const defaultOutputLimit = (provider?: string, model?: string) => {
  if (!provider) return FALLBACK_OUTPUT_LIMIT
  const key = `${provider}:${model || ''}`
  return MODEL_OUTPUT_LIMITS[key] || PROVIDER_OUTPUT_LIMITS[provider] || FALLBACK_OUTPUT_LIMIT
}

export const modelCapacityDefaults = (
  provider?: string,
  model?: string,
  option?: ModelOption,
  baseUrlOverride?: string,
) => {
  const documentedCatalogAllowed = usesDocumentedModelCatalog(provider, baseUrlOverride)
  const optionUsesDocumentedCatalog = option?.capacity_source?.includes('_model_docs_')
  const eligibleOption = option && (!optionUsesDocumentedCatalog || documentedCatalogAllowed)
    ? option
    : undefined
  const catalog = provider === 'deepseek' ? DEEPSEEK_MODEL_CAPACITIES
    : provider === 'gemini' ? GEMINI_MODEL_CAPACITIES : []
  const capacity = eligibleOption?.context_window_tokens ? eligibleOption : (documentedCatalogAllowed
    ? catalog.find((item) => item.id === model)
    : undefined)
  return {
    context_window_tokens: capacity?.context_window_tokens,
    context_safety_margin_tokens: capacity?.safety_margin_tokens ?? 512,
    context_profile_source: capacity?.context_window_tokens
      ? capacity.capacity_source || 'provider_metadata'
      : undefined,
  }
}

export const defaultSafetyLimits = (
  provider?: string,
  model?: string,
  option?: ModelOption,
  baseUrlOverride?: string,
) => {
  const limit = defaultOutputLimit(provider, model)
  return {
    max_output_tokens: limit,
    deconstruct_input_char_limit: limit,
    deconstruct_item_char_limit: limit,
    ...modelCapacityDefaults(provider, model, option, baseUrlOverride),
  }
}
