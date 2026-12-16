import assert from "node:assert/strict"
import { test } from "node:test"
import { transformGeminiModule } from "./loader.mjs"

// Gemini 0.73 ACP: the warning inputs exist only while building this request.
const fixture = `
function toPermissionOptions(confirmation) { return confirmation.options }
export function ask(confirmationDetails) {
  const params = {
    options: toPermissionOptions(confirmationDetails),
    toolCall: {
      kind: "execute",
      ...confirmationDetails.type === "mcp" && {
        _meta: { "gemini-cli": { mcp: true } }
      }
    }
  }
  return this.connection.requestPermission(params)
}`

async function loadAsk() {
  const { source } = transformGeminiModule(fixture)
  const { ask } = await import(
    `data:text/javascript,${encodeURIComponent(source)}`
  )
  return ask.bind({ connection: { requestPermission: (params) => params } })
}

test("Gemini keeps the permission request and forwards warning flags only", async () => {
  const ask = await loadAsk()
  const options = [{ optionId: "cancel" }, { optionId: "proceed_once" }]
  for (const [untrustedArgs, modifiedBuildFiles] of [
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const params = ask({
      type: "exec",
      options,
      untrustedFlags: untrustedArgs ? ["https://example.org/private"] : [],
      modifiedBuildFiles: modifiedBuildFiles ? ["/private/build"] : undefined,
    })
    assert.deepEqual(params, {
      options,
      toolCall: {
        kind: "execute",
        _meta: { codegGeminiShell: { untrustedArgs, modifiedBuildFiles } },
      },
    })
  }
})

test("ordinary requests, MCP metadata and unfamiliar builds stay intact", async () => {
  const ask = await loadAsk()
  assert.deepEqual(ask({ type: "exec" }).toolCall, { kind: "execute" })
  assert.deepEqual(ask({ type: "mcp", untrustedFlags: ["x"] }).toolCall._meta, {
    "gemini-cli": { mcp: true },
  })
  const changed = fixture.replaceAll("confirmationDetails", "details")
  assert.deepEqual(transformGeminiModule(changed), {
    source: changed,
    changed: false,
  })
})
