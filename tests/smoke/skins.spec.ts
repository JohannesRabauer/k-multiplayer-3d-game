import { expect, test, type Page } from "@playwright/test";

import {
  hostGame,
  joinGame,
  openLobby,
  openMenu,
  readOthers,
  readShell,
  withTwoPlayers
} from "./helpers.js";

async function customize(page: Page): Promise<void> {
  await page.locator("#open-skin-editor").click();
  await expect(page.locator("#skin-editor")).toBeVisible();
  await page.locator('[data-skin-option="headwear:knight"]').click();
  await page.locator('[data-skin-option="glasses:sunglasses"]').click();
  await page.locator('[data-skin-option="top:hoodie"]').click();
  await page.locator('[data-skin-option="pants:shorts"]').click();
  await page.locator('[data-skin-option="shoes:boots"]').click();
  await page.locator('[data-skin-option="eyeShape:angry"]').click();
  await page.locator('[data-skin-color="topColor"]').fill("#ff00aa");
  await page.locator('[data-skin-color="eyeColor"]').fill("#00ff88");
  await page.locator("#skin-name").fill("Night knight");
  await page.locator("#skin-save").click();
  await expect(page.locator("#skin-message")).toContainText("saved");
  await page.screenshot({ path: "test-results/skin-editor.png" });
}

test("a saved skin survives a restart", async ({ page }) => {
  await openMenu(page);
  await customize(page);

  await page.reload();

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("#entry-screen")).toBeVisible();
  await page.locator("#open-skin-editor").click();

  await expect(page.locator("#skin-name")).toHaveValue("Night knight");
  await expect(
    page.locator('[data-skin-option="headwear:knight"]')
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-skin-color="topColor"]')).toHaveValue(
    "#ff00aa"
  );
});

test("other players see the exact skin, health and score", async ({
  browser
}) => {
  test.setTimeout(180_000);
  await withTwoPlayers(browser, async (host, guest) => {
    await Promise.all([openLobby(host), openLobby(guest)]);
    await customize(host);
    await host.locator("#skin-close").click();
    await joinGame(guest, await hostGame(host, "battle", "0"));

    await expect
      .poll(async () => (await readOthers(guest))[0]?.skin, { timeout: 20_000 })
      .toMatchObject({
        headwear: "knight",
        glasses: "sunglasses",
        top: "hoodie",
        pants: "shorts",
        shoes: "boots",
        eyeShape: "angry",
        topColor: "#ff00aa",
        eyeColor: "#00ff88"
      });

    // Both devices agree on the score, and nobody is hurt yet.
    expect(await readShell(guest, "online-score")).toMatch(/^\d+-\d+$/);
    expect(await readShell(guest, "online-score")).toBe(
      await readShell(host, "online-score")
    );
    expect(await readShell(guest, "online-health")).toBe("100");
    await guest.screenshot({ path: "test-results/guest-view.png" });
  });
});
