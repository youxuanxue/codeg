"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ShieldCheck, Copy, Eye, EyeOff, Loader2, Save } from "lucide-react"
import { toast } from "sonner"

import {
  AgentPanelCard,
  AgentPanelGroup,
  AgentPanelSaveBar,
} from "@/components/settings/agent-panel-layout"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  acpSyncAntigravitySettings,
  type AntigravitySyncReport,
  acpAntigravitySignOut,
  type ProviderBindingArgs,
} from "@/lib/api"
import { toErrorMessage } from "@/lib/app-error"
import { copyTextToClipboard } from "@/lib/utils"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  AntigravityModelLevelsEditor,
  antigravityRowFor,
  antigravityRowsList,
  antigravityRowsReplaceList,
  parseAntigravityBindingModel,
  serializeAntigravityBindingModel,
  type AntigravityModelLevels,
} from "@/components/settings/antigravity-model-levels"
import { useProviderModels } from "@/hooks/use-provider-models"
import {
  effectiveProtocol,
  endpointUrl,
  modelsProtocolOf,
  sharedProtocols,
} from "@/lib/provider-binding"
import type {
  AcpAgentInfo,
  ModelProviderInfo,
  ProviderProtocol,
} from "@/lib/types"

/**
 * codeg 侧记录所选认证方式的开关。`agy acp` 不会读取它，启动路径用它决定：
 * 1) 哪些凭据环境变量允许透传给子进程（`apply_antigravity_env_policy`）；
 * 2) 是否在握手阶段发送非交互式 `authenticate`（`gemini-api-key` / `agent-platform`）。
 */
const AGY_AUTH_METHOD_ENV = "AGY_AUTH_METHOD"
/** The Gemini Developer API key, read when `auth.type = gemini-api-key`. */
const GEMINI_API_KEY_ENV = "GEMINI_API_KEY"
const GEMINI_BASE_URL_ENV = "GOOGLE_GEMINI_BASE_URL"
/** Agent Platform's own key. Mutually exclusive with the project/location
 * pair: when it is set the server suppresses both (its `_vertex_config` logs
 * "project and location suppressed by the key"). */
const GOOGLE_API_KEY_ENV = "GOOGLE_API_KEY"
const GOOGLE_CLOUD_PROJECT_ENV = "GOOGLE_CLOUD_PROJECT"
const GOOGLE_CLOUD_LOCATION_ENV = "GOOGLE_CLOUD_LOCATION"
/** codeg 侧权限模式启动旋钮："1" 启动 `agy acp --dangerously-skip-permissions`
 * （Turbo 模式，自动批准所有工具权限请求），"0" 或未设置则保持默认，由会话 mode
 * 与权限规则决定。`agy` 本身不读取该环境变量，由后端启动路径转换为 CLI 参数。 */
const AGY_DANGEROUSLY_SKIP_PERMISSIONS_ENV = "AGY_DANGEROUSLY_SKIP_PERMISSIONS"
/** codeg-side knob: "1" launches `agy acp --sandbox` (terminal commands run
 * under the CLI's sandbox restrictions). Read by `antigravity_knob_args`. */
const AGY_SANDBOX_ENV = "AGY_SANDBOX"
/** codeg-side knob: "1" launches `agy acp --disable-telemetry`. */
const AGY_DISABLE_TELEMETRY_ENV = "AGY_DISABLE_TELEMETRY"
/** The model gateway `agy acp` sends every model call to once it is set —
 * the model list and each turn, with `AGY_LLM_GATEWAY_API_KEY` as a Bearer
 * token, in the format the launch names from the binding
 * (`AGY_LLM_GATEWAY_WIRE_PROTOCOL`). Written for a bound model provider; the
 * launch then keeps every Google credential away from the CLI
 * (`antigravity_gateway_bound`). */
const AGY_LLM_GATEWAY_URL_ENV = "AGY_LLM_GATEWAY_URL"
const AGY_LLM_GATEWAY_API_KEY_ENV = "AGY_LLM_GATEWAY_API_KEY"
/** The CLI's default model. The raw editor's, carried on a binding as its
 * model so a bind does not clear it. */
const AGY_ACP_DEFAULT_MODEL_ENV = "AGY_ACP_DEFAULT_MODEL"

/** The level rows a panel opens with: the binding's, else the provider's
 *  stored models with the levels Antigravity's catalog knows for them. */
interface LevelRows {
  /** The provider the rows are for; `undefined` asks for them afresh. */
  providerId: number | null | undefined
  rows: AntigravityModelLevels[]
  /** A list the user has (or once had) — stored, then even emptied — rather
   *  than the provider's models filled in for them. */
  owned: boolean
}

/** The rows for `provider`: the stored ones when it is the bound provider,
 *  else its models with the levels Antigravity's catalog knows. Another
 *  provider's rows would replace this one's model list with models it may
 *  not serve. */
function levelRowsFor(
  agent: Pick<AcpAgentInfo, "model_provider_id" | "model_provider_model">,
  provider: ModelProviderInfo | null
): LevelRows {
  const stored =
    provider && provider.id === agent.model_provider_id
      ? parseAntigravityBindingModel(agent.model_provider_model).models
      : undefined
  return {
    providerId: provider?.id ?? null,
    rows:
      stored ??
      (provider?.models ?? []).map((model) => antigravityRowFor(model.id)),
    owned: stored !== undefined,
  }
}

/** Every key this panel owns, so the settings page can fold the whole set into
 * the raw env draft (see `persistEnv`'s `draftEnvPatch`). */
export const ANTIGRAVITY_ENV_KEYS = [
  AGY_AUTH_METHOD_ENV,
  GEMINI_API_KEY_ENV,
  GEMINI_BASE_URL_ENV,
  GOOGLE_API_KEY_ENV,
  GOOGLE_CLOUD_PROJECT_ENV,
  GOOGLE_CLOUD_LOCATION_ENV,
  AGY_DANGEROUSLY_SKIP_PERMISSIONS_ENV,
  AGY_SANDBOX_ENV,
  AGY_DISABLE_TELEMETRY_ENV,
] as const

/** The gateway keys, which this panel owns only on a save that binds or
 * unbinds a provider: with nothing bound they are the raw editor's, so the
 * settings page folds them into its draft only then. */
export const ANTIGRAVITY_GATEWAY_ENV_KEYS = [
  AGY_LLM_GATEWAY_URL_ENV,
  AGY_LLM_GATEWAY_API_KEY_ENV,
] as const

/**
 * The four auth method ids `agy acp` advertises at `initialize`, in its order.
 * The pre-rebrand `vertex-ai` spelling is still accepted by the CLI but never
 * written by codeg — a second name for one method would render as two buttons.
 */
export type AntigravityAuthMethod =
  | "oauth-personal"
  | "oauth-business"
  | "gemini-api-key"
  | "agent-platform"

const AUTH_METHODS: AntigravityAuthMethod[] = [
  "oauth-personal",
  "oauth-business",
  "gemini-api-key",
  "agent-platform",
]

function isAuthMethod(value: string): value is AntigravityAuthMethod {
  return (AUTH_METHODS as string[]).includes(value)
}

/** The persisted method, defaulting to the browser login — the one path that
 * needs no credential of its own, and the one most users are on. */
export function inferAntigravityMethod(
  env: Record<string, string>
): AntigravityAuthMethod {
  const explicit = (env[AGY_AUTH_METHOD_ENV] ?? "").trim()
  return isAuthMethod(explicit) ? explicit : "oauth-personal"
}

export type AntigravityPermissionMode = "default" | "turbo"

/** 读取下次启动将使用的权限模式（与后端 `antigravity_skip_permissions_enabled` 对齐）：
 * 仅显式 `"1"` / `"true"` 启用 Turbo 模式，其余回退为默认询问模式。 */
export function antigravityPermissionModeFromEnv(
  env: Record<string, string>
): AntigravityPermissionMode {
  const value = (env[AGY_DANGEROUSLY_SKIP_PERMISSIONS_ENV] ?? "")
    .trim()
    .toLowerCase()
  return value === "1" || value === "true" ? "turbo" : "default"
}

/** Same reading as the backend's `antigravity_knob_args`: only an explicit
 * `"1"` / `"true"` turns a launch switch on. */
function knobOn(env: Record<string, string>, key: string): boolean {
  const value = (env[key] ?? "").trim().toLowerCase()
  return value === "1" || value === "true"
}

/** A bound model provider's endpoint and key. */
export interface AntigravityGateway {
  url: string
  apiKey: string
}

export interface AntigravityFormValues {
  method: AntigravityAuthMethod
  permissionMode: AntigravityPermissionMode
  sandbox: boolean
  disableTelemetry: boolean
  baseUrl: string
  geminiApiKey: string
  googleApiKey: string
  gcpProject: string
  gcpLocation: string
}

/**
 * Build the env map to persist.
 *
 * Only the credentials the chosen method actually consumes are written; every
 * other one is DELETED rather than left behind. That matters because the
 * method and the credential are not independent here — a `GEMINI_API_KEY` left
 * over from a previous choice would authenticate the user as something they
 * did not pick, and would contradict the method the panel shows. (The launch
 * path scrubs them again for the same reason; this is the half that keeps the
 * stored row honest.)
 *
 * `GOOGLE_CLOUD_PROJECT` / `GOOGLE_CLOUD_LOCATION` are kept for BOTH
 * `agent-platform` and `oauth-business`, which both read them from the
 * environment.
 *
 * `gateway` is what happens to the two `AGY_LLM_GATEWAY_*` keys: a bound model
 * provider's endpoint and key are written to them; `"clear"` deletes both —
 * unbinding, since the URL alone is what puts a launch on the gateway; and
 * `"keep"` leaves them as the raw editor has them (a gateway set there by
 * hand, with no provider bound). A bound save leaves the Google method and
 * its credentials exactly as stored — not even the method a legacy row only
 * infers is written — so switching back finds them as they were; a gateway
 * launch keeps them away from the CLI meanwhile.
 *
 * Unrelated keys are preserved untouched.
 */
export function buildAntigravityEnv(
  prevEnv: Record<string, string>,
  values: AntigravityFormValues,
  gateway: AntigravityGateway | "clear" | "keep" = "keep"
): Record<string, string> {
  const env: Record<string, string> = { ...prevEnv }
  const set = (key: string, value: string) => {
    const trimmed = value.trim()
    if (trimmed) {
      env[key] = trimmed
    } else {
      delete env[key]
    }
  }

  // 与 Kiro 的 `KIRO_TRUST_ALL_TOOLS` / Cursor 的 `CURSOR_FORCE` 保持一致：
  // 两种状态都显式写入（"1" / "0"），确保原始 env 草稿同步准确。
  env[AGY_DANGEROUSLY_SKIP_PERMISSIONS_ENV] =
    values.permissionMode === "turbo" ? "1" : "0"
  env[AGY_SANDBOX_ENV] = values.sandbox ? "1" : "0"
  env[AGY_DISABLE_TELEMETRY_ENV] = values.disableTelemetry ? "1" : "0"
  if (typeof gateway !== "object") {
    env[AGY_AUTH_METHOD_ENV] = values.method
    for (const key of [
      GEMINI_API_KEY_ENV,
      GEMINI_BASE_URL_ENV,
      GOOGLE_API_KEY_ENV,
      GOOGLE_CLOUD_PROJECT_ENV,
      GOOGLE_CLOUD_LOCATION_ENV,
    ]) {
      delete env[key]
    }

    if (values.method === "gemini-api-key") {
      set(GEMINI_BASE_URL_ENV, values.baseUrl)
      set(GEMINI_API_KEY_ENV, values.geminiApiKey)
    }
    if (values.method === "agent-platform") {
      set(GOOGLE_API_KEY_ENV, values.googleApiKey)
      // The API key suppresses project/location server-side, so writing all
      // three would silently ignore two of them. Keep the row matching what the
      // server will actually use.
      if (!values.googleApiKey.trim()) {
        set(GOOGLE_CLOUD_PROJECT_ENV, values.gcpProject)
        set(GOOGLE_CLOUD_LOCATION_ENV, values.gcpLocation)
      }
    }
    if (values.method === "oauth-business") {
      set(GOOGLE_CLOUD_PROJECT_ENV, values.gcpProject)
      set(GOOGLE_CLOUD_LOCATION_ENV, values.gcpLocation)
    }
  }

  if (gateway !== "keep") {
    delete env[AGY_LLM_GATEWAY_URL_ENV]
    delete env[AGY_LLM_GATEWAY_API_KEY_ENV]
  }
  if (typeof gateway === "object") {
    set(AGY_LLM_GATEWAY_URL_ENV, gateway.url)
    set(AGY_LLM_GATEWAY_API_KEY_ENV, gateway.apiKey)
  }

  return env
}

/**
 * Whether the form can produce a working session, and if not, which
 * translation key explains why.
 *
 * These mirror the server's own `auth_required` messages: `gemini-api-key`
 * needs `GEMINI_API_KEY`; `agent-platform` needs `GOOGLE_API_KEY` **or** both a
 * project and a location; Gemini Enterprise needs both `gcp.project` and
 * `gcp.location` (a partial config falls through to its no-config path).
 * `oauth-personal` needs no form data: the host CLI owns sign-in.
 */
export function antigravityIncompleteReason(
  values: AntigravityFormValues
):
  | "missingGeminiApiKey"
  | "missingAgentPlatformConfig"
  | "missingEnterpriseConfig"
  | null {
  const has = (value: string) => value.trim().length > 0
  switch (values.method) {
    case "gemini-api-key":
      return has(values.geminiApiKey) ? null : "missingGeminiApiKey"
    case "agent-platform":
      if (has(values.googleApiKey)) return null
      return has(values.gcpProject) && has(values.gcpLocation)
        ? null
        : "missingAgentPlatformConfig"
    case "oauth-business":
      return has(values.gcpProject) && has(values.gcpLocation)
        ? null
        : "missingEnterpriseConfig"
    default:
      return null
  }
}

/** The two methods that authenticate through Antigravity's own browser flow —
 *  and therefore the only two a machine with no browser cannot complete on its
 *  own. The API-key methods read their credential from the environment. */
function usesBrowserSignIn(method: AntigravityAuthMethod): boolean {
  return method === "oauth-personal" || method === "oauth-business"
}

/** A sign-in that produced a link and is waiting to be completed. */
/** Native OAuth belongs to agy, which shares its secure account store. */
function NativeSignIn() {
  const t = useTranslations("AcpAgentSettings")
  const copyLabel = useTranslations("Folder.chat.messageList")
  const command = "agy acp --login"
  return (
    <div className="space-y-1 rounded-md border p-2">
      <p className="text-2xs text-muted-foreground">
        {t("antigravity.nativeLoginHint")}
      </p>
      <div className="flex items-center gap-2">
        <code className="text-2xs">{command}</code>
        <Button
          size="sm"
          variant="ghost"
          type="button"
          aria-label={copyLabel("errorActionCopyCommand")}
          onClick={() => void copyTextToClipboard(command)}
        >
          <Copy className="h-3 w-3" />
        </Button>
      </div>
    </div>
  )
}

/**
 * Discard the account Antigravity is signed in as.
 *
 * The other half of signing in. Antigravity refreshes its cached credential by
 * itself, so once one exists every session silently reuses that account.
 * Nothing the user can reach from outside codeg fixes it either: the CLI keeps
 * it in the system keyring (or its file fallback), which survives
 * reinstalling codeg. The backend drives the CLI's own ACP `logout`.
 *
 * Only for the two OAuth methods. The API-key methods read their credential from
 * the environment on every request, so there is nothing stored to discard.
 */
function SignOut({
  disabled,
  onSignedOut,
}: {
  disabled: boolean
  onSignedOut: (report: AntigravitySyncReport) => void
}) {
  const t = useTranslations("AcpAgentSettings")
  const [busy, setBusy] = useState(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const signOut = useCallback(async () => {
    setBusy(true)
    try {
      const report = await acpAntigravitySignOut()
      if (!mountedRef.current) return
      onSignedOut(report)
      if (report.status === "skipped") {
        toast.warning(t("antigravity.syncSkipped"))
      } else {
        toast.success(t("antigravity.signOut.done"))
      }
    } catch (e) {
      // NOT `String(e)`: the web transport throws the backend's `{code,
      // message}` JSON verbatim, and this is the deployment where the
      // actionable text ("Google Antigravity is not installed") matters most.
      toast.error(`${t("antigravity.signOut.failed")}: ${toErrorMessage(e)}`)
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [onSignedOut, t])

  return (
    <div className="flex items-start justify-between gap-2 border-t pt-3">
      <div className="min-w-0">
        <p className="text-xs font-medium">{t("antigravity.signOut.title")}</p>
        <p className="mt-0.5 text-2xs text-muted-foreground">
          {t("antigravity.signOut.description")}
        </p>
      </div>
      <Button
        className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
        disabled={disabled || busy}
        onClick={() => void signOut()}
        size="sm"
        type="button"
        variant="outline"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
        {t("antigravity.signOut.action")}
      </Button>
    </div>
  )
}

/**
 * Google Antigravity (`agy acp`) 的专用配置面板。
 *
 * 登录凭据由 Antigravity CLI 自身管理（系统钥匙串或文件回退）；此面板负责选择
 * 认证方式、过滤/透传对应的环境变量（`GEMINI_API_KEY` / `GOOGLE_*`），并提示
 * 用户在主机终端运行 `agy acp --login`，退出登录使用 ACP `logout`。
 *
 * 模型来源也可以改成一个模型供应商的 OpenAI Chat 或 Gemini 接口：`agy acp` 会把模型列表与每个
 * 回合都发到 `AGY_LLM_GATEWAY_URL`，此时 Google 认证设置原样保留、但不生效。
 *
 * 模型与会话模式不放在此处：`agy acp` 通过标准 ACP `configOptions` 上报，
 * 由输入框选择器按会话独立管理。
 */
export function AntigravityConfigPanel({
  agent,
  saving,
  providers,
  onSaveEnv,
  onSaved,
}: {
  agent: AcpAgentInfo
  saving: boolean
  /** The model providers serving an OpenAI Chat or Gemini endpoint. */
  providers: readonly ModelProviderInfo[]
  onSaveEnv: (
    env: Record<string, string>,
    enabled: boolean,
    binding: ProviderBindingArgs | null
  ) => Promise<unknown>
  onSaved: () => void
}) {
  const t = useTranslations("AcpAgentSettings")
  const tProviders = useTranslations("ModelProviderSettings")

  // Where the models come from: Google (sign-in or a Google key), or a model
  // provider's endpoint.
  const [source, setSource] = useState<"google" | "model_provider">(() =>
    agent.model_provider_id != null ? "model_provider" : "google"
  )
  const [providerId, setProviderId] = useState<number | null>(
    () => agent.model_provider_id ?? null
  )
  const provider =
    providers.find((p) => p.id === providerId) ??
    (source === "model_provider" ? (providers[0] ?? null) : null)
  // The format: the stored one while the provider serves it, else OpenAI
  // Chat Completions before Gemini (`provider-binding.ts`).
  const [protocolChoice, setProtocolChoice] = useState<ProviderProtocol | null>(
    () => agent.model_provider_protocol ?? null
  )
  const { protocol, protocols, providerUrl } = useMemo(() => {
    const protocol = effectiveProtocol("antigravity", provider, protocolChoice)
    return {
      protocol,
      protocols: provider ? sharedProtocols("antigravity", provider) : [],
      providerUrl:
        provider && protocol ? (endpointUrl(provider, protocol) ?? "") : "",
    }
  }, [provider, protocolChoice])
  const bound = source === "model_provider"
  const providerModelsInput = useMemo(
    () =>
      bound && provider && protocol && providerUrl
        ? {
            protocol: modelsProtocolOf(protocol),
            baseUrl: providerUrl,
            providerId: provider.id,
            keyHeader: "bearer" as const,
          }
        : null,
    [bound, protocol, provider, providerUrl]
  )
  // Edits are kept per provider: the rows follow the provider shown, and
  // are worked out afresh whenever that changes (a pick, an import that made
  // the bound one unusable, a list that arrived late).
  const [levelEdits, setLevelEdits] = useState<LevelRows>(() =>
    levelRowsFor(agent, provider)
  )
  const shownLevels =
    levelEdits.providerId === (provider?.id ?? null)
      ? levelEdits
      : levelRowsFor(agent, provider)
  const levelRows = shownLevels.rows
  const levelsOwned = shownLevels.owned

  const [method, setMethod] = useState<AntigravityAuthMethod>(() =>
    inferAntigravityMethod(agent.env)
  )
  const [permissionMode, setPermissionMode] =
    useState<AntigravityPermissionMode>(() =>
      antigravityPermissionModeFromEnv(agent.env)
    )
  const [sandbox, setSandbox] = useState(() =>
    knobOn(agent.env, AGY_SANDBOX_ENV)
  )
  const [disableTelemetry, setDisableTelemetry] = useState(() =>
    knobOn(agent.env, AGY_DISABLE_TELEMETRY_ENV)
  )
  const [geminiApiKey, setGeminiApiKey] = useState(
    () => agent.env[GEMINI_API_KEY_ENV] ?? ""
  )
  const [baseUrl, setBaseUrl] = useState(
    () => agent.env[GEMINI_BASE_URL_ENV] ?? ""
  )
  const [googleApiKey, setGoogleApiKey] = useState(
    () => agent.env[GOOGLE_API_KEY_ENV] ?? ""
  )
  const [gcpProject, setGcpProject] = useState(
    () => agent.env[GOOGLE_CLOUD_PROJECT_ENV] ?? ""
  )
  const [gcpLocation, setGcpLocation] = useState(
    () => agent.env[GOOGLE_CLOUD_LOCATION_ENV] ?? ""
  )
  const [showKey, setShowKey] = useState(false)
  const [syncSkip, setSyncSkip] = useState<AntigravitySyncReport | null>(null)
  const [savingForm, setSavingForm] = useState(false)

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Re-seed when the persisted row changes UNDER the panel (the settings page
  // refetches after every save, and another window can rewrite it). Edits in
  // progress win: `dirty` is a ref set by the change handlers rather than a
  // comparison against current state, because that state must NOT be a
  // dependency — between a save completing and the refresh it triggers, the
  // form already holds what was stored while `agent` still holds the pre-save
  // values, and a re-run would revert the save on screen.
  const persisted = useMemo(
    () => ({
      method: inferAntigravityMethod(agent.env),
      permissionMode: antigravityPermissionModeFromEnv(agent.env),
      sandbox: knobOn(agent.env, AGY_SANDBOX_ENV),
      disableTelemetry: knobOn(agent.env, AGY_DISABLE_TELEMETRY_ENV),
      baseUrl: agent.env[GEMINI_BASE_URL_ENV] ?? "",
      geminiApiKey: agent.env[GEMINI_API_KEY_ENV] ?? "",
      googleApiKey: agent.env[GOOGLE_API_KEY_ENV] ?? "",
      gcpProject: agent.env[GOOGLE_CLOUD_PROJECT_ENV] ?? "",
      gcpLocation: agent.env[GOOGLE_CLOUD_LOCATION_ENV] ?? "",
      providerId: agent.model_provider_id ?? null,
      protocol: agent.model_provider_protocol ?? null,
      bindingModel: agent.model_provider_model ?? null,
    }),
    [
      agent.env,
      agent.model_provider_id,
      agent.model_provider_protocol,
      agent.model_provider_model,
    ]
  )
  const seeded = useRef(persisted)
  const dirty = useRef(false)
  const editRevision = useRef(0)
  useEffect(() => {
    const previous = seeded.current
    const changed =
      previous.method !== persisted.method ||
      previous.permissionMode !== persisted.permissionMode ||
      previous.sandbox !== persisted.sandbox ||
      previous.disableTelemetry !== persisted.disableTelemetry ||
      previous.baseUrl !== persisted.baseUrl ||
      previous.geminiApiKey !== persisted.geminiApiKey ||
      previous.googleApiKey !== persisted.googleApiKey ||
      previous.gcpProject !== persisted.gcpProject ||
      previous.gcpLocation !== persisted.gcpLocation ||
      previous.providerId !== persisted.providerId ||
      previous.protocol !== persisted.protocol ||
      previous.bindingModel !== persisted.bindingModel
    if (!changed) return
    seeded.current = persisted
    if (dirty.current) return
    setMethod(persisted.method)
    setPermissionMode(persisted.permissionMode)
    setSandbox(persisted.sandbox)
    setDisableTelemetry(persisted.disableTelemetry)
    setBaseUrl(persisted.baseUrl)
    setGeminiApiKey(persisted.geminiApiKey)
    setGoogleApiKey(persisted.googleApiKey)
    setGcpProject(persisted.gcpProject)
    setGcpLocation(persisted.gcpLocation)
    setSource(persisted.providerId != null ? "model_provider" : "google")
    setProviderId(persisted.providerId)
    setProtocolChoice(persisted.protocol)
    setLevelEdits({ providerId: undefined, rows: [], owned: false })
  }, [persisted])

  const values: AntigravityFormValues = {
    method,
    permissionMode,
    sandbox,
    disableTelemetry,
    baseUrl,
    geminiApiKey,
    googleApiKey,
    gcpProject,
    gcpLocation,
  }
  const valuesRef = useRef(values)
  useEffect(() => {
    valuesRef.current = values
  })

  const incomplete = antigravityIncompleteReason(values)
  const save = useCallback(async () => {
    if (bound && (!provider || !protocol)) return
    setSavingForm(true)
    const revision = editRevision.current
    const submitted = valuesRef.current
    try {
      if (bound && provider && protocol) {
        const env = buildAntigravityEnv(agent.env, submitted, {
          url: providerUrl,
          apiKey: provider.api_key,
        })
        // The default model is the bound provider's. Moving to another one
        // drops a default the list these rows make does not include: the
        // launch would lead that list with it, opening sessions on a model
        // the new provider may not serve. (With no level declared there is
        // no such list; the gateway's own applies.)
        const defaultModel = env[AGY_ACP_DEFAULT_MODEL_ENV]?.trim() || undefined
        if (
          defaultModel &&
          provider.id !== agent.model_provider_id &&
          antigravityRowsReplaceList(levelRows) &&
          !antigravityRowsList(levelRows, defaultModel)
        ) {
          delete env[AGY_ACP_DEFAULT_MODEL_ENV]
        }
        await onSaveEnv(env, agent.enabled, {
          modelProviderId: provider.id,
          modelProviderProtocol: protocol,
          modelProviderModel: serializeAntigravityBindingModel({
            default: env[AGY_ACP_DEFAULT_MODEL_ENV]?.trim() || undefined,
            models: levelsOwned || levelRows.length > 0 ? levelRows : undefined,
          }),
        })
      } else {
        // Unbinding drops the provider's gateway; with nothing bound, a
        // gateway the raw editor holds is the user's and stays.
        await onSaveEnv(
          buildAntigravityEnv(
            agent.env,
            submitted,
            agent.model_provider_id != null ? "clear" : "keep"
          ),
          agent.enabled,
          null
        )
      }
      // Only the exact values that just landed stop counting as an unsaved
      // edit: the form stays editable while the request is in flight, so
      // anything changed since is NEWER than what was stored.
      if (editRevision.current === revision) dirty.current = false

      // Native provider settings must agree with the saved authentication choice.
      let report: AntigravitySyncReport | null = null
      try {
        if (!bound) report = await acpSyncAntigravitySettings()
      } catch {
        // The sync is a report, not the save. A transport failure leaves the
        // row stored and the launch-time sync still to come, so it must not
        // turn a successful save into a failed one.
      }
      if (mountedRef.current)
        setSyncSkip(report?.status === "skipped" ? report : null)
      if (report?.status === "skipped") {
        toast.warning(t("antigravity.syncSkipped"))
      } else {
        toast.success(t("toasts.antigravitySaved"))
      }
      onSaved()
    } catch (e) {
      toast.error(
        `${t("toasts.saveAntigravityConfigFailed")}: ${toErrorMessage(e)}`
      )
    } finally {
      if (mountedRef.current) setSavingForm(false)
    }
  }, [
    agent.enabled,
    agent.env,
    agent.model_provider_id,
    bound,
    levelRows,
    levelsOwned,
    onSaveEnv,
    onSaved,
    protocol,
    provider,
    providerUrl,
    t,
  ])

  // The bound provider's models, asked the way `agy acp` sends its key.
  const providerModels = useProviderModels(providerModelsInput)

  const onSignedOut = useCallback((report: AntigravitySyncReport) => {
    setSyncSkip(report.status === "skipped" ? report : null)
  }, [])

  const busy = saving || savingForm
  const markDirty = () => {
    editRevision.current += 1
    dirty.current = true
  }

  return (
    <AgentPanelGroup
      title={t("configManagement")}
      description={t("antigravity.configDescription")}
    >
      <AgentPanelCard>
        {/* Offered once there is a provider to pick (or one is bound). */}
        {providers.length > 0 || agent.model_provider_id != null ? (
          <div className="space-y-1">
            <label
              className="text-2xs text-muted-foreground"
              htmlFor="antigravity-model-source"
            >
              {t("antigravity.sourceLabel")}
            </label>
            <Select
              disabled={busy}
              onValueChange={(value) => {
                if (value !== "google" && value !== "model_provider") return
                markDirty()
                setSource(value)
              }}
              value={source}
            >
              <SelectTrigger
                className="h-7 text-xs"
                id="antigravity-model-source"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value="google">
                  {t("antigravity.sourceGoogle")}
                </SelectItem>
                <SelectItem value="model_provider">
                  {t("authModeModelProvider")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {bound ? (
          <div className="space-y-1">
            <label
              className="text-2xs text-muted-foreground"
              htmlFor="antigravity-model-provider"
            >
              {t("selectModelProvider")}
            </label>
            {providers.length > 0 ? (
              <Select
                disabled={busy}
                onValueChange={(value) => {
                  markDirty()
                  setProviderId(Number(value))
                }}
                value={provider ? String(provider.id) : ""}
              >
                <SelectTrigger
                  className="h-7 text-xs"
                  id="antigravity-model-provider"
                >
                  <SelectValue placeholder={t("selectModelProvider")} />
                </SelectTrigger>
                <SelectContent align="start">
                  {providers.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-2xs text-muted-foreground">
                {t("noModelProviderAvailable")}
              </p>
            )}
            {provider && protocols.length > 1 ? (
              <div className="space-y-1 pt-1">
                <label
                  className="text-2xs text-muted-foreground"
                  htmlFor="antigravity-provider-protocol"
                >
                  {tProviders("protocol")}
                </label>
                <Select
                  disabled={busy}
                  onValueChange={(value) => {
                    markDirty()
                    setProtocolChoice(value as ProviderProtocol)
                  }}
                  value={protocol ?? ""}
                >
                  <SelectTrigger
                    className="h-7 text-xs"
                    id="antigravity-provider-protocol"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="start">
                    {protocols.map((p) => (
                      <SelectItem key={p} value={p}>
                        {tProviders(`protocols.${p}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {provider ? (
              <p className="truncate font-mono text-2xs text-muted-foreground">
                {providerUrl}
              </p>
            ) : null}
            <p className="text-2xs text-muted-foreground">
              {t("antigravity.providerHint")}
            </p>
            {protocol === "gemini" ? (
              <p className="text-2xs text-amber-600 dark:text-amber-400">
                {t("antigravity.geminiFormatHint")}
              </p>
            ) : null}
          </div>
        ) : (
          <>
            <div className="space-y-1">
              <label
                className="text-2xs text-muted-foreground"
                htmlFor="antigravity-auth-method"
              >
                {t("antigravity.methodLabel")}
              </label>
              <Select
                onValueChange={(value) => {
                  if (!isAuthMethod(value)) return
                  markDirty()
                  setMethod(value)
                }}
                value={method}
              >
                <SelectTrigger
                  className="h-7 text-xs"
                  id="antigravity-auth-method"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AUTH_METHODS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`antigravity.methods.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-2xs text-muted-foreground">
                {t(`antigravity.methodHints.${method}`)}
              </p>
            </div>

            {method === "gemini-api-key" ? (
              <div className="space-y-1">
                <label
                  className="text-2xs text-muted-foreground"
                  htmlFor="antigravity-gemini-key"
                >
                  {t("antigravity.geminiApiKeyLabel")}
                </label>
                <div className="flex items-center gap-1.5">
                  <Input
                    className="h-7 flex-1 text-xs"
                    id="antigravity-gemini-key"
                    onChange={(e) => {
                      markDirty()
                      setGeminiApiKey(e.target.value)
                    }}
                    placeholder="AIza..."
                    type={showKey ? "text" : "password"}
                    value={geminiApiKey}
                  />
                  <Button
                    className="h-7 w-7 shrink-0"
                    onClick={() => setShowKey((v) => !v)}
                    size="icon"
                    title={
                      showKey
                        ? t("actions.hideApiKey")
                        : t("actions.showApiKey")
                    }
                    type="button"
                    variant="ghost"
                  >
                    {showKey ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
                <div className="space-y-1">
                  <label
                    className="text-2xs text-muted-foreground"
                    htmlFor="antigravity-base-url"
                  >
                    {t("antigravity.baseUrlLabel")}
                  </label>
                  <Input
                    id="antigravity-base-url"
                    className="h-7 text-xs"
                    value={baseUrl}
                    placeholder="https://api.tokenkey.dev"
                    onChange={(e) => {
                      markDirty()
                      setBaseUrl(e.target.value)
                    }}
                  />
                  <p className="text-3xs text-muted-foreground">
                    {t("antigravity.baseUrlHint")}
                  </p>
                </div>
              </div>
            ) : null}

            {method === "agent-platform" ? (
              <div className="space-y-1">
                <label
                  className="text-2xs text-muted-foreground"
                  htmlFor="antigravity-google-key"
                >
                  {t("antigravity.googleApiKeyLabel")}
                </label>
                <div className="flex items-center gap-1.5">
                  <Input
                    className="h-7 flex-1 text-xs"
                    id="antigravity-google-key"
                    onChange={(e) => {
                      markDirty()
                      setGoogleApiKey(e.target.value)
                    }}
                    placeholder="AIza..."
                    type={showKey ? "text" : "password"}
                    value={googleApiKey}
                  />
                  <Button
                    className="h-7 w-7 shrink-0"
                    onClick={() => setShowKey((v) => !v)}
                    size="icon"
                    title={
                      showKey
                        ? t("actions.hideApiKey")
                        : t("actions.showApiKey")
                    }
                    type="button"
                    variant="ghost"
                  >
                    {showKey ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
                <p className="text-2xs text-muted-foreground">
                  {t("antigravity.googleApiKeyHint")}
                </p>
              </div>
            ) : null}

            {method === "oauth-business" ||
            (method === "agent-platform" && !googleApiKey.trim()) ? (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label
                    className="text-2xs text-muted-foreground"
                    htmlFor="antigravity-gcp-project"
                  >
                    {t("antigravity.gcpProjectLabel")}
                  </label>
                  <Input
                    className="h-7 text-xs"
                    id="antigravity-gcp-project"
                    onChange={(e) => {
                      markDirty()
                      setGcpProject(e.target.value)
                    }}
                    placeholder="my-project"
                    value={gcpProject}
                  />
                </div>
                <div className="space-y-1">
                  <label
                    className="text-2xs text-muted-foreground"
                    htmlFor="antigravity-gcp-location"
                  >
                    {t("antigravity.gcpLocationLabel")}
                  </label>
                  <Input
                    className="h-7 text-xs"
                    id="antigravity-gcp-location"
                    onChange={(e) => {
                      markDirty()
                      setGcpLocation(e.target.value)
                    }}
                    placeholder="global"
                    value={gcpLocation}
                  />
                </div>
              </div>
            ) : null}

            {incomplete ? (
              <p className="text-2xs text-amber-600 dark:text-amber-400">
                {t(`antigravity.${incomplete}`)}
              </p>
            ) : null}

            {method === "oauth-personal" ? <NativeSignIn /> : null}
            {usesBrowserSignIn(method) ? (
              <SignOut disabled={busy} onSignedOut={onSignedOut} />
            ) : null}
          </>
        )}

        {syncSkip ? (
          <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/5 p-2">
            <p className="text-2xs text-amber-600 dark:text-amber-400">
              {t("antigravity.syncSkipped")}
            </p>
            {syncSkip.reason ? (
              <p className="text-3xs text-muted-foreground">
                {syncSkip.reason}
              </p>
            ) : null}
            <code className="block overflow-x-auto rounded bg-muted px-2 py-1 font-mono text-3xs whitespace-nowrap text-muted-foreground">
              {syncSkip.path}
            </code>
          </div>
        ) : null}

        {agent.config_file_path ? (
          <div className="space-y-1">
            <p className="text-2xs text-muted-foreground">
              {t("antigravity.settingsFileHint")}
            </p>
            <code className="block overflow-x-auto rounded bg-muted px-2 py-1 font-mono text-3xs whitespace-nowrap text-muted-foreground">
              {agent.config_file_path}
            </code>
          </div>
        ) : null}
      </AgentPanelCard>

      {bound && provider ? (
        <AgentPanelCard
          description={t("antigravity.levels.description")}
          title={t("antigravity.levels.title")}
        >
          <AntigravityModelLevelsEditor
            disabled={busy}
            onChange={(rows) => {
              markDirty()
              setLevelEdits({
                providerId: provider.id,
                rows,
                owned: true,
              })
            }}
            rows={levelRows}
            state={providerModels}
          />
        </AgentPanelCard>
      ) : null}

      {/* 权限模式（Turbo 开关）：映射为 `agy acp --dangerously-skip-permissions` */}
      <AgentPanelCard
        icon={ShieldCheck}
        title={t("antigravity.permissionsTitle")}
      >
        <div className="space-y-1">
          <label
            className="text-2xs text-muted-foreground"
            htmlFor="antigravity-permission-mode"
          >
            {t("antigravity.permissionModeLabel")}
          </label>
          <Select
            disabled={busy}
            onValueChange={(value) => {
              if (value !== "default" && value !== "turbo") return
              markDirty()
              setPermissionMode(value)
            }}
            value={permissionMode}
          >
            <SelectTrigger
              aria-label={t("antigravity.permissionModeLabel")}
              className="h-7 text-xs"
              id="antigravity-permission-mode"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="default">
                {t("antigravity.permissionModeDefault")}
              </SelectItem>
              <SelectItem value="turbo">
                {t("antigravity.permissionModeTurbo")}
              </SelectItem>
            </SelectContent>
          </Select>
          <p className="text-2xs text-muted-foreground">
            {permissionMode === "turbo"
              ? t("antigravity.permissionModeTurboHint")
              : t("antigravity.permissionModeDefaultHint")}
          </p>
        </div>

        <label className="flex cursor-pointer items-start justify-between gap-2 border-t pt-3">
          <span className="min-w-0">
            <span className="block text-xs font-medium">
              {t("antigravity.sandboxLabel")}
            </span>
            <span className="mt-0.5 block text-2xs text-muted-foreground">
              {t("antigravity.sandboxHint")}
            </span>
          </span>
          <Switch
            aria-label={t("antigravity.sandboxLabel")}
            checked={sandbox}
            disabled={busy}
            onCheckedChange={(checked) => {
              markDirty()
              setSandbox(checked)
            }}
          />
        </label>
      </AgentPanelCard>

      <AgentPanelCard
        title={t("antigravity.telemetryTitle")}
        description={t("antigravity.telemetryHint")}
        control={
          <Switch
            aria-label={t("antigravity.telemetryTitle")}
            checked={disableTelemetry}
            disabled={busy}
            onCheckedChange={(checked) => {
              markDirty()
              setDisableTelemetry(checked)
            }}
          />
        }
      />

      <AgentPanelSaveBar>
        <Button
          className="h-7 gap-1.5 px-2.5 text-xs"
          disabled={busy || (bound && (!provider || !protocol))}
          onClick={() => void save()}
          size="sm"
          type="button"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          {t("antigravity.save")}
        </Button>
      </AgentPanelSaveBar>
    </AgentPanelGroup>
  )
}
