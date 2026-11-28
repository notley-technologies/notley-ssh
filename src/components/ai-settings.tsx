import { Bot, Check, Pencil, Plus, RefreshCw, Trash2, Zap } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { SelectMenu } from "@/components/notley/select-menu"
import { Row, Section } from "@/components/pages/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { KIND_LABEL, PRESETS, useAiProviders, type Preset } from "@/lib/ai"
import { ModelPicker } from "@/components/model-picker"
import { type ModelOption, api, errorMessage, type AiProvider, type AiProviderInput } from "@/lib/api"
import { useSettings } from "@/lib/settings"

const EFFORTS = [
  { value: "", label: "Model default" },
  { value: "low", label: "Low (fastest)" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max" },
]

/** The AI section of the Settings page. */
export function AiSettings() {
  const { list, load } = useAiProviders()
  const s = useSettings()
  const [editing, setEditing] = useState<AiProvider | "new" | null>(null)
  useEffect(() => {
    load()
  }, [load])
  const active = list.find((p) => p.id === s.aiProviderId) ?? list[0]

  return (
    <Section
      title="AI assistant"
      intro="Turns plain English into commands, explains errors and answers questions. Works with any provider; keys are kept in the vault and requests are made from the app's secure core."
      actions={
        <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
          <Plus /> Add provider
        </Button>
      }
    >
      <div className="rounded-md border bg-card px-4">
        <Row label="Turn on the assistant" hint="Ctrl+Shift+A in a terminal, or the Ask AI button under it.">
          <Switch checked={s.aiEnabled} onCheckedChange={(v) => s.set({ aiEnabled: v })} />
        </Row>
        <Row label="Send the OS and current folder" hint="Helps the model pick commands that exist on that system. Your terminal output is only sent when you ask to explain it.">
          <Switch checked={s.aiIncludeEnvironment} onCheckedChange={(v) => s.set({ aiIncludeEnvironment: v })} disabled={!s.aiEnabled} />
        </Row>
      </div>
      {list.length === 0 ? (
        <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
          <Bot className="mx-auto mb-3 size-6" />
          <p className="mb-4">No providers yet. Add Anthropic, OpenAI, Gemini, a local model with Ollama or LM Studio, or any OpenAI-compatible service.</p>
          <Button variant="outline" onClick={() => setEditing("new")}>
            <Plus /> Add a provider
          </Button>
        </div>
      ) : (
        <div className="divide-y rounded-md border bg-card">
          {list.map((p) => (
            <div key={p.id} className="flex items-center gap-3 px-4 py-2.5">
              <button
                aria-label={`Use ${p.name}`}
                onClick={() => s.set({ aiProviderId: p.id })}
                className="grid size-5 shrink-0 place-items-center rounded-full border"
              >
                {active?.id === p.id && <Check className="size-3" />}
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm">
                  {p.name}
                  {active?.id === p.id && <Badge variant="secondary">In use</Badge>}
                </div>
                <div className="truncate font-mono text-xs text-muted-foreground">
                  {KIND_LABEL[p.kind]} · {p.model || "no model chosen"} · {p.baseUrl}
                  {!p.hasKey && p.kind !== "compatible" && <span className="text-destructive"> · no API key</span>}
                </div>
              </div>
              <Button size="icon-sm" variant="ghost" aria-label="Edit" onClick={() => setEditing(p)}>
                <Pencil />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Delete"
                onClick={async () => {
                  await api.aiProviderDelete(p.id)
                  await load()
                }}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
        </div>
      )}
      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent side="left" className="w-[440px] gap-0 sm:max-w-[440px]">
          {editing && <ProviderForm key={editing === "new" ? "new" : editing.id} provider={editing === "new" ? null : editing} onDone={() => setEditing(null)} />}
        </SheetContent>
      </Sheet>
    </Section>
  )
}

function ProviderForm({ provider, onDone }: { provider: AiProvider | null; onDone: () => void }) {
  const initial: AiProviderInput = provider
    ? { id: provider.id, name: provider.name, kind: provider.kind, baseUrl: provider.baseUrl, model: provider.model, effort: provider.effort ?? "" }
    : { name: PRESETS[0].label, kind: PRESETS[0].kind, baseUrl: PRESETS[0].baseUrl, model: PRESETS[0].model, effort: PRESETS[0].effort ?? "" }
  const [form, setForm] = useState<AiProviderInput>(initial)
  const [preset, setPreset] = useState<Preset | null>(provider ? null : PRESETS[0])
  const [apiKey, setApiKey] = useState("")
  const [models, setModels] = useState<ModelOption[]>([])
  const [deployments, setDeployments] = useState<boolean | null>(null)
  const [loadingModels, setLoadingModels] = useState(false)
  const [busy, setBusy] = useState(false)
  const [testResult, setTestResult] = useState<string | null>(null)
  const set = (p: Partial<AiProviderInput>) => setForm({ ...form, ...p })

  const choosePreset = (id: string) => {
    const p = PRESETS.find((x) => x.id === id)!
    setPreset(p)
    setModels([])
    setDeployments(null)
    setForm({ ...form, name: p.label, kind: p.kind, baseUrl: p.baseUrl, model: p.model, effort: p.effort ?? "" })
  }

  const loadModels = async () => {
    setLoadingModels(true)
    try {
      const list = await api.aiModels(form.kind, form.baseUrl, apiKey, provider?.id)
      setModels(list.models)
      setDeployments(form.kind === "azure" ? list.deployments : null)
      if (!list.models.length) toast(form.kind === "azure" ? "No deployments yet. Deploy a model in Foundry first" : "The provider listed no models")
      // Only pick one automatically when it's clearly the right one (a single deployment).
      else if (!form.model && list.models.length === 1) set({ model: list.models[0].id })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setLoadingModels(false)
    }
  }

  const save = async (test: boolean) => {
    setBusy(true)
    setTestResult(null)
    try {
      const saved = await api.aiProviderSave({ ...form, apiKey: apiKey ? apiKey : provider ? null : "" })
      await useAiProviders.getState().load()
      if (!useSettings.getState().aiProviderId) useSettings.getState().set({ aiProviderId: saved.id })
      set({ id: saved.id })
      setApiKey("")
      if (test) {
        const reply = await api.aiComplete(saved.id, "Reply with exactly: ok", [{ role: "user", content: "Say ok." }], 64, crypto.randomUUID(), () => {})
        setTestResult(`Connected. ${saved.model} replied: ${reply.trim().slice(0, 60) || "(empty)"}`)
      } else {
        toast.success("Provider saved")
        onDone()
      }
    } catch (e) {
      setTestResult(null)
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const needsKey = form.kind !== "compatible" || (preset?.needsKey ?? false)
  const azure = form.kind === "azure"
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>{provider ? `Edit ${provider.name}` : "Add an AI provider"}</SheetTitle>
        <SheetDescription>The API key is encrypted in your vault and only used by the app's core to call the provider.</SheetDescription>
      </SheetHeader>
      <form
        className="flex-1 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault()
          save(false)
        }}
      >
        <FieldGroup className="gap-4">
          {!provider && (
            <Field>
              <FieldLabel>Provider</FieldLabel>
              <SelectMenu value={preset?.id ?? "custom"} onValueChange={choosePreset} options={PRESETS.map((p) => ({ value: p.id, label: p.label }))} />
              {preset?.hint && <FieldDescription>{preset.hint}</FieldDescription>}
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="ai-name">Name</FieldLabel>
            <Input id="ai-name" value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="ai-url">{azure ? "Resource endpoint" : "Base URL"}</FieldLabel>
            <Input
              id="ai-url"
              value={form.baseUrl}
              onChange={(e) => set({ baseUrl: e.target.value })}
              placeholder={azure ? "https://my-resource.openai.azure.com" : undefined}
              className="font-mono text-xs"
              spellCheck={false}
            />
            <FieldDescription>
              {azure
                ? "From the resource's Keys and Endpoint page, or just the resource name. Any URL on the resource works."
                : `${KIND_LABEL[form.kind]} API format.`}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="ai-key">API key{needsKey ? "" : " (optional)"}</FieldLabel>
            <Input
              id="ai-key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={provider?.hasKey ? "Saved. Type a new one to replace it" : needsKey ? "Paste your key" : "Not needed for local servers"}
              autoComplete="off"
            />
          </Field>
          <Field>
            <div className="flex items-center justify-between">
              <FieldLabel htmlFor="ai-model">{azure ? "Deployment" : "Model"}</FieldLabel>
              <Button type="button" size="xs" variant="ghost" onClick={loadModels} disabled={loadingModels || (azure && !form.baseUrl.trim())}>
                {loadingModels ? <Spinner /> : <RefreshCw />} {azure ? "Load deployments" : "Load models"}
              </Button>
            </div>
            <ModelPicker
              id="ai-model"
              value={form.model}
              onChange={(v) => set({ model: v })}
              options={models}
              placeholder={azure ? "Click Load deployments, or type the deployment name" : "Click Load models, or type a model ID"}
            />
            {azure && deployments === false && (
              <FieldDescription>
                Azure didn't list your deployments, so this is every model in the region. Type the name you gave your deployment; it's often the model's name.
              </FieldDescription>
            )}
          </Field>
          {form.kind === "anthropic" && (
            <Field>
              <FieldLabel>Effort</FieldLabel>
              <SelectMenu value={form.effort ?? ""} onValueChange={(v) => set({ effort: v })} options={EFFORTS} />
              <FieldDescription>Low answers fastest and is plenty for most commands. Raise it for harder questions.</FieldDescription>
            </Field>
          )}
          {testResult && (
            <p className="flex items-start gap-2 rounded-md border border-success/40 bg-success/10 p-2 text-xs">
              <Check className="mt-0.5 size-3.5 shrink-0 text-success" /> {testResult}
            </p>
          )}
        </FieldGroup>
        <button type="submit" hidden />
      </form>
      <SheetFooter className="flex-row border-t">
        <Button variant="outline" onClick={() => save(true)} disabled={busy || !form.model}>
          {busy ? <Spinner /> : <Zap />} Save and test
        </Button>
        <div className="flex-1" />
        <Button onClick={() => save(false)} disabled={busy}>
          Save
        </Button>
      </SheetFooter>
    </>
  )
}
