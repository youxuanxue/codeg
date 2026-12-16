// Run after building the static UI and debug codeg-server. NODE_PATH may point
// to an existing Playwright installation. Never drive an existing user server.
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { execFileSync, spawn } from "node:child_process"
import { createServer } from "node:http"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
const { chromium } = createRequire(import.meta.url)("playwright")

async function main() {
  const root = path.resolve(import.meta.dirname, "../..")
  const binary =
    process.env.CODEG_PROBE_SERVER ||
    path.join(root, "src-tauri/target/debug/codeg-server")
  const staticDir = path.join(root, "out")
  await fs.access(binary)
  await fs.access(path.join(staticDir, "index.html"))
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "codeg-agy-settings-"))
  const token = randomUUID()
  const port = Number(process.env.CODEG_PROBE_PORT || 39461)
  const base = `http://127.0.0.1:${port}`
  const server = spawn(binary, [], {
    cwd: home,
    env: {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      PATH: "/usr/bin:/bin:/opt/homebrew/bin",
      SHELL: "/bin/sh",
      CODEG_DATA_DIR: path.join(home, "data"),
      CODEG_HOME: path.join(home, "data"),
      CODEG_HOST: "127.0.0.1",
      CODEG_STATIC_DIR: staticDir,
      CODEG_PORT: String(port),
      CODEG_TOKEN: token,
    },
    stdio: "ignore",
  })
  const reply = "Task endpoint witnessed " + randomUUID()
  const prompt = "Read the acceptance task " + randomUUID()
  const keyValue = "codeg-not-a-real-ui-probe-key"
  let received = false
  // Only the model provider is a fixture. Real agy consumes this SSE response.
  const model = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (
      req.url.includes("GenerateContent") &&
      Buffer.concat(chunks).toString().includes(prompt) &&
      Object.values(req.headers).includes(keyValue)
    )
      received = true
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.end(
      "data: " +
        JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: reply }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 1,
            candidatesTokenCount: 1,
            totalTokenCount: 2,
          },
        }) +
        "\n\n"
    )
  })
  let browser
  const exited = once(server, "exit")
  try {
    for (let i = 0; ; i++) {
      assert.equal(server.exitCode, null, "fixture exited before readiness")
      const res = await fetch(`${base}/api/health`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => null)
      if (res?.ok) break
      assert.ok(i < 120, "fixture not ready")
      await delay(250)
    }
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
    })
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1440, height: 1080 },
      permissions: ["clipboard-read", "clipboard-write"],
    })
    const page = await context.newPage()
    page.setDefaultTimeout(90000)
    await page.goto(`${base}/login`)
    await page.locator("input[type=password]").fill(token)
    await page.locator("button[type=submit]").click()
    await page.waitForURL((url) => !url.pathname.startsWith("/login"))
    await page.goto(`${base}/settings/agents?agent=antigravity`)
    const method = page.locator("#antigravity-auth-method")
    const group = page.locator("section").filter({ has: method }).last()
    const key = page.locator("#antigravity-gemini-key")
    const endpoint = page.getByLabel("Custom API endpoint (optional)", {
      exact: true,
    })
    async function select(name) {
      await method.click()
      await page.getByRole("option", { name, exact: true }).click()
    }
    async function terminal() {
      const cmd = group.locator("code").filter({ hasText: /^agy acp --login$/ })
      await cmd.waitFor()
      assert.equal(
        await group
          .locator(
            "input:visible, textarea:visible, [contenteditable=true]:visible"
          )
          .count(),
        0,
        "personal OAuth must not solicit a code or any other input"
      )
      await cmd.locator("..").getByRole("button").click()
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        "agy acp --login"
      )
    }
    async function saveAndReload(enterprise = false) {
      const [response, sync] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url().endsWith("/acp_update_agent_env") &&
            r.request().method() === "POST"
        ),
        page.waitForResponse((r) =>
          r.url().endsWith("/acp_sync_antigravity_settings")
        ),
        group.getByRole("button", { name: "Save", exact: true }).press("Enter"),
      ])
      assert.equal(response.status(), 200)
      assert.equal(sync.status(), 200)
      const report = await sync.json()
      if (enterprise && report.status === "skipped") {
        assert.match(
          report.reason,
          /does not advertise oauth-business.*explicitly select/
        )
        await group.getByText(report.reason, { exact: true }).waitFor()
        console.log("PASS unified agy requires an explicit switch")
      } else {
        assert.ok(
          ["written", "already_current"].includes(report.status),
          report.reason
        )
        await page
          .getByText("Antigravity config saved", { exact: true })
          .waitFor()
      }
      await page.reload()
      await method.waitFor()
    }
    await terminal()
    console.log("PASS personal OAuth: terminal command copied, no code field")
    await select("Gemini Enterprise")
    const projectId = group.locator("#antigravity-gcp-project")
    const location = group.locator("#antigravity-gcp-location")
    await projectId.fill("probe-project")
    await location.fill("us-central1")
    await saveAndReload(true)
    assert.equal(await method.innerText(), "Gemini Enterprise")
    assert.equal(await projectId.inputValue(), "probe-project")
    assert.equal(await location.inputValue(), "us-central1")
    console.log("PASS enterprise method, project and location survive reload")
    await select("Sign in with Google")
    await saveAndReload()
    await terminal()
    await select("Gemini API key")
    await group.getByText(/Enter a Gemini API key, or pick/).waitFor()
    await key.fill("codeg-not-a-real-ui-probe-key")
    await endpoint.fill("http://127.0.0.1:9/gemini")
    await saveAndReload()
    assert.equal(await endpoint.inputValue(), "http://127.0.0.1:9/gemini")
    assert.equal(await key.inputValue(), "codeg-not-a-real-ui-probe-key")
    console.log("PASS API key and custom endpoint survive reload")
    await endpoint.fill("")
    await saveAndReload()
    assert.equal(await endpoint.inputValue(), "")
    assert.equal(await key.inputValue(), "codeg-not-a-real-ui-probe-key")
    console.log("PASS empty endpoint survives reload without losing the key")
    await select("Sign in with Google")
    await saveAndReload()
    await terminal()
    await select("Gemini API key")
    assert.equal(await key.inputValue(), "")
    assert.equal(await endpoint.inputValue(), "")
    console.log("PASS switching back to OAuth clears stored key and endpoint")
    if (process.env.CODEG_PROBE_SCREENSHOT) {
      await select("Sign in with Google")
      await method.scrollIntoViewIfNeeded()
      await page.screenshot({ path: process.env.CODEG_PROBE_SCREENSHOT })
    }
    assert.equal(
      await page.getByText("Leftover temp space", { exact: true }).count(),
      0
    )
    assert.equal(
      await page.getByRole("button", { name: "Delete leftovers" }).count(),
      0
    )
    // An authenticated POST to an absent route must behave like an unknown command.
    const call = (cmd, body) =>
      context.request.post(`${base}/api/${cmd}`, {
        headers: { Authorization: `Bearer ${token}` },
        data: body,
      })
    const unknown = await call("nonexistent_probe_command", {})
    for (const cmd of ["acp_scan_leaked_temp", "acp_reclaim_leaked_temp"]) {
      const removed = await call(cmd, { paths: [] })
      assert.ok(!removed.ok())
      assert.equal(removed.status(), unknown.status())
    }
    console.log("PASS legacy temp cleanup UI and both HTTP commands retired")
    model.listen(0, "127.0.0.1")
    await once(model, "listening")
    await select("Gemini API key")
    await key.fill(keyValue)
    await endpoint.fill(`http://127.0.0.1:${model.address().port}`)
    await saveAndReload()
    const project = path.join(home, "task-project")
    await fs.mkdir(project)
    const git = (...args) =>
      execFileSync("git", ["-C", project, ...args], {
        env: { HOME: home, PATH: "/usr/bin:/bin" },
      })
    git("init", "-q", "-b", "main")
    git(
      "-c",
      "user.name=UI Probe",
      "-c",
      "user.email=probe@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Local test fixture"
    )
    assert.ok((await call("open_folder", { path: project })).ok())
    // The fork also saves global task settings on blur (no Save button).
    await page.goto(`${base}/workspace`)
    await page.getByTitle("To-dos", { exact: true }).click()
    const settings = page.getByRole("button", {
      name: "Task settings",
      exact: true,
    })
    await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/work_task_settings_get") && r.ok()
      ),
      page.waitForResponse(
        (r) => r.url().endsWith("/work_task_fallback_agent") && r.ok()
      ),
      settings.click(),
    ])
    const dialog = page.getByRole("dialog", { name: "Task settings" })
    const limit = dialog.getByLabel("Max concurrent tasks")
    await limit.fill("7")
    const [stored] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/work_task_settings_set") &&
          r.request().postDataJSON()?.settings?.max_concurrent === 7,
        { timeout: 90000 }
      ),
      limit.press("Tab"),
    ])
    assert.equal(stored.status(), 200)
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await settings.click()
    // The dialog mounts with defaults before the saved row hydrates.
    await page.waitForFunction(
      () => document.querySelector("#task-max-concurrent")?.value === "7"
    )
    console.log(
      "PASS task settings: concurrency saves on blur and survives reopening"
    )
    const firstAgent = stored.request().postDataJSON()
      .settings.default_agent_type
    assert.ok(firstAgent && firstAgent !== "antigravity")
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await page.getByRole("button", { name: "New task", exact: true }).click()
    const editor = page.getByRole("dialog", { name: "New task" })
    await editor
      .locator(`[data-agent-type="${firstAgent}"][aria-pressed=true]`)
      .waitFor()
    const title = "Task inheritance acceptance"
    await editor.getByLabel("Title", { exact: true }).fill(title)
    await editor.getByLabel("Task description").fill(prompt)
    const [created] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/work_task_create")),
      editor.getByRole("button", { name: "Save", exact: true }).click(),
    ])
    assert.ok(created.ok())
    assert.equal(created.request().postDataJSON().draft.config.agent_type, null)
    const task = await created.json()
    assert.equal(task.config.agent_type, null)
    await editor.waitFor({ state: "hidden" })
    await settings.click()
    await dialog
      .locator(`[data-agent-type="${firstAgent}"][aria-pressed=true]`)
      .waitFor()
    async function changeDefault() {
      const pill = dialog.locator("[data-agent-type=antigravity]")
      if (await pill.isVisible()) return pill.click()
      await dialog.locator("[data-slot=agent-selector-more]").click()
      await page
        .locator("[data-slot=agent-option]")
        .filter({ hasText: "Google Antigravity" })
        .click()
    }
    const [changed] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/work_task_settings_set") &&
          r.request().postDataJSON()?.settings?.default_agent_type ===
            "antigravity",
        { timeout: 90000 }
      ),
      changeDefault(),
    ])
    assert.ok(changed.ok())
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await page.getByText(title, { exact: true }).click()
    const details = page.getByRole("dialog", { name: title })
    await details.getByRole("button", { name: "Start", exact: true }).click()
    await details
      .getByText(/^Google Antigravity(?: ·.*)?$/, { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 90000 })
    for (let i = 0; !received && i < 240; i++) await delay(250)
    assert.ok(
      received,
      `real task prompt must reach agy local model endpoint with the fake key; task detail: ${await details.innerText()}`
    )
    console.log(
      `PASS inherited task created with null override (${firstAgent}); switched default to Antigravity, started from UI, detail shows new agent, native endpoint received unique task prompt`
    )
  } catch (error) {
    const page = browser?.contexts()[0]?.pages()[0]
    if (page && !page.isClosed()) {
      console.error("UI at failure:", new URL(page.url()).pathname)
      console.error((await page.locator("body").innerText()).slice(-1200))
    }
    throw error
  } finally {
    model.close()
    model.closeAllConnections()
    await browser?.close()
    if (server.exitCode === null && server.signalCode === null) server.kill()
    await exited
    // Agent discovery subprocesses can still be finishing their teardown.
    await fs.rm(home, {
      recursive: true,
      force: true,
      maxRetries: 12,
      retryDelay: 250,
    })
  }
}
main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
