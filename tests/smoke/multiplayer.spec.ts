import { expect, test } from "@playwright/test";

import {
  hostGame,
  joinGame,
  openLobby,
  openMenu,
  readOthers,
  readShell,
  waitUntilLive,
  withTwoPlayers
} from "./helpers.js";

test("two devices play against each other over a direct line", async ({
  browser
}) => {
  test.setTimeout(180_000);
  await withTwoPlayers(browser, async (host, guest) => {
    await Promise.all([openLobby(host), openLobby(guest)]);
    const code = await hostGame(host, "battle", "0");

    // Against each other needs two sides, so the match waits for the guest.
    await expect(host.locator("#room-share")).toBeVisible();
    await expect(host.locator("#match-state")).toHaveAttribute(
      "data-phase",
      "waiting_for_players"
    );

    // Typed the way people do: lower case and with a space.
    await joinGame(guest, `${code.slice(0, 2)} ${code.slice(2)}`.toLowerCase());
    await expect(host.locator("#room-share")).toBeHidden();
    expect(await readShell(host, "team")).toBe("blue");
    expect(await readShell(guest, "team")).toBe("red");

    await Promise.all([waitUntilLive(host), waitUntilLive(guest)]);
    await expect.poll(async () => (await readOthers(host)).length).toBe(1);
    await expect.poll(async () => (await readOthers(guest)).length).toBe(1);

    // What the host does arrives at the guest, and the other way round.
    const [hostBefore] = await readOthers(guest);
    await host.keyboard.down("KeyW");
    await expect
      .poll(async () => (await readOthers(guest))[0]?.z ?? 0, {
        timeout: 20_000
      })
      .toBeGreaterThan((hostBefore?.z ?? 0) + 2);
    await host.keyboard.up("KeyW");

    const [guestBefore] = await readOthers(host);
    await guest.keyboard.down("KeyW");
    await expect
      .poll(async () => (await readOthers(host))[0]?.z ?? 0, {
        timeout: 20_000
      })
      .toBeGreaterThan((guestBefore?.z ?? 0) + 2);
    await guest.keyboard.up("KeyW");

    // The host carries the match, so it ends for everybody when it leaves.
    await host.locator("#leave-training").click();
    await expect(guest.locator("#entry-screen")).toBeVisible({
      timeout: 20_000
    });
    await expect(guest.locator("#online-message")).toContainText(/host/i);
  });
});

test("two devices play together against bots", async ({ browser }) => {
  test.setTimeout(180_000);
  await withTwoPlayers(browser, async (host, guest) => {
    await Promise.all([openLobby(host), openLobby(guest)]);
    await joinGame(guest, await hostGame(host, "coop", "2"));

    for (const page of [host, guest]) {
      expect(await readShell(page, "team")).toBe("blue");
      // One other person and two bots.
      await expect(page.locator("#game-shell")).toHaveAttribute(
        "data-online-remote-players",
        "3"
      );
    }
  });
});

test("an unknown game code is refused with a readable message", async ({
  page
}) => {
  await openLobby(page);
  await page.locator("#join-code").fill("ZZZZZ");
  await page.locator("#join-game").click();

  await expect(page.locator("#online-message")).toContainText(/game|code/i, {
    timeout: 25_000
  });
  await expect(page.locator("#entry-screen")).toBeVisible();
  await expect(page.locator("#join-game")).toBeEnabled();
});

test("an invite link fills in the code", async ({ page }) => {
  await openMenu(page, "join=ab2cd");
  await expect(page.locator("#join-code")).toHaveValue("AB2CD");
  await expect(page.locator("#online-message")).toContainText("AB2CD");
});
