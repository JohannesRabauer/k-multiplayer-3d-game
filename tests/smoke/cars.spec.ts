import { expect, test, type Page } from "@playwright/test";

import {
  hostGame,
  joinGame,
  openLobby,
  openMenu,
  playAlone,
  readOthers,
  readPoint,
  readShell,
  waitUntilLive,
  withTwoPlayers
} from "./helpers.js";

async function designCar(page: Page): Promise<void> {
  await page.locator("#open-car-editor").click();
  await expect(page.locator("#car-editor")).toBeVisible();
  await page.locator('[data-car-option="bodyStyle:pickup"]').click();
  await page.locator('[data-car-option="rims:turbo"]').click();
  await page.locator('[data-car-option="spoiler:tall"]').click();
  await page.locator('[data-car-option="roof:skibox"]').click();
  await page.locator('[data-car-option="stripes:double"]').click();
  await page.locator('[data-car-option="lights:neon"]').click();
  await page.locator('[data-car-color="paintColor"]').fill("#12ab34");
  await page.locator('[data-car-color="rimColor"]').fill("#ffd700");
  await page.locator("#car-save").click();
  await expect(page.locator("#car-message")).toContainText("saved");
  await page.screenshot({ path: "test-results/car-editor.png" });
}

/** From the blue spawn: up the side alley, then east along the kerb. */
async function walkToOwnCar(page: Page): Promise<void> {
  const button = page.locator("#vehicle-action");
  await page.keyboard.down("KeyW");
  await expect
    .poll(async () => (await readPoint(page, "player-position")).z, {
      // Seldom looking would let the player run past the alley.
      intervals: [50],
      timeout: 15_000
    })
    .toBeGreaterThan(1);
  await page.keyboard.up("KeyW");
  await page.keyboard.down("KeyD");
  await expect(button).toBeVisible({ timeout: 10_000 });
  await page.keyboard.up("KeyD");
}

test("a saved car design survives a restart", async ({ page }) => {
  await openMenu(page);
  await designCar(page);
  await page.reload();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("#open-car-editor").click();
  await expect(
    page.locator('[data-car-option="bodyStyle:pickup"]')
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator('[data-car-option="spoiler:tall"]')
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-car-color="paintColor"]')).toHaveValue(
    "#12ab34"
  );
});

test("you drive exactly the car you designed", async ({ page }) => {
  test.setTimeout(120_000);
  await openMenu(page);
  await designCar(page);
  await page.locator("#car-close").click();
  await playAlone(page);
  await waitUntilLive(page);

  const shell = page.locator("#game-shell");
  const design = JSON.parse(await readShell(page, "car-design")) as unknown;
  expect(design).toMatchObject({
    bodyStyle: "pickup",
    paintColor: "#12ab34",
    rims: "turbo",
    rimColor: "#ffd700",
    spoiler: "tall",
    roof: "skibox",
    stripes: "double",
    lights: "neon"
  });

  await walkToOwnCar(page);
  const button = page.locator("#vehicle-action");
  await expect(button).toHaveText("Drive your car");
  await page.keyboard.press("KeyE");
  await expect(button).toHaveText("Exit vehicle");
  await expect(shell).toHaveAttribute("data-driving", "true");
  await page.screenshot({ path: "test-results/car-driving.png" });

  const start = await readPoint(page, "car-position");
  await page.keyboard.down("KeyS");
  await expect
    .poll(
      async () => {
        const car = await readPoint(page, "car-position");
        return Math.hypot(car.x - start.x, car.z - start.z);
      },
      { timeout: 8_000 }
    )
    .toBeGreaterThan(4);
  await page.keyboard.up("KeyS");

  await page.keyboard.press("KeyE");
  await expect(shell).toHaveAttribute("data-driving", "false");
  // The car stays where it was left, and the driver stands clear of it.
  const parked = await readPoint(page, "car-position");
  const driver = await readPoint(page, "player-position");
  expect(Math.hypot(driver.x - parked.x, driver.z - parked.z)).toBeGreaterThan(
    1.5
  );
});

test("a walker is stopped by a building, then rounds its corner", async ({
  page
}) => {
  test.setTimeout(120_000);
  await openMenu(page);
  await playAlone(page);
  await waitUntilLive(page);

  // The south-west building starts at x = -19 and spans z -15..-7, right
  // beside the spawn. Walking straight at it must stop at the wall...
  await page.keyboard.down("KeyD");
  await page.waitForTimeout(2_000);
  const atWall = await readPoint(page, "player-position");
  expect(atWall.x).toBeLessThan(-19.4);
  expect(atWall.x).toBeGreaterThan(-19.8);

  // ...and pushing on diagonally must glide along the wall and round the
  // corner, never snag on it and never enter the building.
  await page.keyboard.down("KeyW");
  await expect
    .poll(async () => (await readPoint(page, "player-position")).x, {
      timeout: 30_000
    })
    .toBeGreaterThan(-17);
  const rounded = await readPoint(page, "player-position");
  await page.keyboard.up("KeyD");
  await page.keyboard.up("KeyW");
  expect(rounded.z).toBeGreaterThan(-7);
});

test("a driven car cannot pass through a building", async ({ page }) => {
  test.setTimeout(120_000);
  await openMenu(page);
  await playAlone(page);
  await waitUntilLive(page);
  await walkToOwnCar(page);
  await page.keyboard.press("KeyE");

  // Drive north into the north-west building (x -19..-9, z 7..15).
  await page.keyboard.down("KeyW");
  await page.waitForTimeout(3_000);
  const car = await readPoint(page, "car-position");
  await page.keyboard.up("KeyW");
  // The front of the car (1.7 m ahead) must stay south of the building's face.
  expect(car.z).toBeLessThan(7 - 1.65);
});

test("the other player sees my car design and me driving it", async ({
  browser
}) => {
  test.setTimeout(180_000);
  await withTwoPlayers(browser, async (host, guest) => {
    await Promise.all([openLobby(host), openLobby(guest)]);
    await designCar(host);
    await host.locator("#car-close").click();
    await joinGame(guest, await hostGame(host, "battle", "0"));
    await waitUntilLive(host);

    await expect
      .poll(async () => (await readOthers(guest))[0]?.car, { timeout: 20_000 })
      .toMatchObject({
        bodyStyle: "pickup",
        paintColor: "#12ab34",
        rims: "turbo",
        rimColor: "#ffd700",
        spoiler: "tall",
        roof: "skibox",
        stripes: "double",
        lights: "neon"
      });

    // Everybody's car stands in a bay of its own.
    const hostCar = await readPoint(host, "car-position");
    const guestCar = await readPoint(guest, "car-position");
    expect(
      Math.hypot(hostCar.x - guestCar.x, hostCar.z - guestCar.z)
    ).toBeGreaterThan(3.5);

    // The host walks to the car and drives; the guest sees it.
    await host.bringToFront();
    await walkToOwnCar(host);
    await host.keyboard.press("KeyE");
    await expect(host.locator("#game-shell")).toHaveAttribute(
      "data-driving",
      "true"
    );
    await expect
      .poll(async () => (await readOthers(guest))[0]?.driving, {
        timeout: 20_000
      })
      .toBe(true);
    await guest.screenshot({ path: "test-results/guest-sees-car.png" });
  });
});
