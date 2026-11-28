import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";
import {
  FAKE_PTY_CWD,
  FAKE_PTY_SHELL,
  installFakePty,
  terminalSurface,
} from "../support/fake-pty";

const { Given, When, Then } = createBdd();

const BACKEND_REGISTRY = [
  {
    id: "default-local",
    name: "Local QA",
    host: "http://localhost:3001",
    apiKey: "",
    kind: "local",
  },
];

/**
 * Flags that skip onboarding/consent modals and pin the active backend.
 *
 * `addInitScript` runs in the page, so the registry has to be passed in as an
 * argument — closing over a Node-side constant throws inside the browser and
 * leaves localStorage empty, which lands the app on "Manage backends".
 */
async function seedAppState(page: import("@playwright/test").Page) {
  await page.addInitScript((registry: unknown[]) => {
    localStorage.setItem("analytics-consent", "false");
    localStorage.setItem("openhands-telemetry-consent", "denied");
    localStorage.setItem("openhands-telemetry-first-use", "true");
    localStorage.setItem("openhands-onboarded", "1");
    localStorage.setItem("openhands-backends", JSON.stringify(registry));
    localStorage.setItem(
      "openhands-active-backend",
      JSON.stringify({ backendId: "default-local", orgId: null }),
    );
  }, BACKEND_REGISTRY);
}

Given("我已通过引导并且配置了本地后端", async ({ page }) => {
  await seedAppState(page);
});

Given("后端支持交互式终端", async ({ page }) => {
  await installFakePty(page, {
    responses: {
      "ls -a": "README.md  src  package.json",
      "echo bdd": "bdd",
    },
  });
});

Given("后端不支持交互式终端", async ({ page }) => {
  await installFakePty(page, {
    failWith: "This Agent Server build has no interactive terminal.",
  });
});

When("我打开沙箱终端页面", async ({ page }) => {
  await page.goto("/terminal");
  await expect(page.getByTestId("sandbox-terminal-page")).toBeVisible({
    timeout: 60_000,
  });
  await dismissTelemetryConsent(page);
});

/**
 * The telemetry-consent modal is a real <dialog>: it appears a few seconds
 * after load and swallows clicks on the terminal until dismissed. Repo specs
 * dismiss it explicitly rather than racing it; absence is tolerated so the
 * suite keeps working if the banner is ever gated off.
 */
async function dismissTelemetryConsent(page: import("@playwright/test").Page) {
  const dialog = page.getByRole("dialog", { name: "Help improve OpenHands" });
  const shown = await dialog
    .waitFor({ state: "visible", timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) return;

  await dialog.getByRole("checkbox").uncheck();
  await dialog.getByRole("button", { name: "Confirm preferences" }).click();
  await expect(dialog).toBeHidden();
}

When("我在终端里输入 {string} 并回车", async ({ page }, command: string) => {
  // The fake PTY prints its first prompt right after the `created` frame, so a
  // visible prompt means the session is attached and input will be accepted.
  await expect(terminalSurface(page)).toContainText("$");
  await page.locator("textarea.xterm-helper-textarea").last().click();
  await page.keyboard.type(command, { delay: 10 });
  await page.keyboard.press("Enter");
});

Then("页面标题显示 {string}", async ({ page }, title: string) => {
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
});

Then("头部显示终端会话信息", async ({ page }) => {
  // The fake PTY reports this shell/cwd in its `created` frame; the header
  // suffix only appears once the session is attached.
  await expect(
    page.getByText(`${FAKE_PTY_SHELL} · ${FAKE_PTY_CWD}`, { exact: true }),
  ).toBeVisible();
});

Then("终端回显 {string}", async ({ page }, text: string) => {
  await expect(terminalSurface(page)).toContainText(text);
});

Then("终端输出包含 {string}", async ({ page }, text: string) => {
  await expect(terminalSurface(page)).toContainText(text);
  // The fake shell only prints known command output, so the prompt returned.
  await expect(terminalSurface(page)).toContainText("$");
});

Then("终端区域显示终端不可用的提示", async ({ page }) => {
  await expect(page.getByTestId("sandbox-terminal-unavailable")).toBeVisible();
  await expect(page.getByTestId("sandbox-terminal-unavailable")).toContainText(
    /no interactive terminal/i,
  );
});
