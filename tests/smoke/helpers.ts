import { expect, type Browser, type Page } from "@playwright/test";

/** Finds the other browser through scripts/introducer.mjs, not the internet. */
export const INTRODUCER = "introducer=9100";
/** The automated browsers draw without a graphics card, so spare effects. */
const LOW_QUALITY = "quality=low";

export const ROOM_CODE = /^[A-HJKMNP-Z2-9]{5}$/;

export interface Point {
  readonly x: number;
  readonly z: number;
}

export async function openMenu(page: Page, query = LOW_QUALITY): Promise<void> {
  await page.goto(`./?${query}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("#entry-screen")).toBeVisible();
}

export async function openLobby(page: Page): Promise<void> {
  await openMenu(page, `${INTRODUCER}&${LOW_QUALITY}`);
}

export async function waitUntilReady(page: Page): Promise<void> {
  await expect(page.locator("#status-message")).toContainText("ready", {
    timeout: 60_000
  });
}

/** Before a round starts everybody stands still. */
export async function waitUntilLive(page: Page): Promise<void> {
  await expect(page.locator("#game-shell")).toHaveAttribute(
    "data-round-live",
    "true",
    { timeout: 60_000 }
  );
}

/** Starts a match alone, with one easy bot unless told otherwise. */
export async function playAlone(page: Page, bots = "1"): Promise<void> {
  await page.locator("#bot-count").selectOption(bots);
  await page.locator("#bot-difficulty").selectOption("easy");
  await page.locator("#offline-training").click();
  await waitUntilReady(page);
}

export async function readShell(page: Page, name: string): Promise<string> {
  return (await page.locator("#game-shell").getAttribute(`data-${name}`)) ?? "";
}

export async function readPoint(page: Page, name: string): Promise<Point> {
  const [x, z] = (await readShell(page, name)).split(",").map(Number);
  return { x: x ?? 0, z: z ?? 0 };
}

export interface RemotePlayer {
  readonly car: Record<string, string>;
  readonly driving: boolean;
  readonly skin: Record<string, string>;
  readonly x: number;
  readonly z: number;
}

/** What this browser shows of the other people in the game. */
export async function readOthers(page: Page): Promise<RemotePlayer[]> {
  return JSON.parse(
    (await readShell(page, "online-remotes")) || "[]"
  ) as RemotePlayer[];
}

/** Two separate browsers, closed again whatever happens in between. */
export async function withTwoPlayers(
  browser: Browser,
  play: (host: Page, guest: Page) => Promise<void>
): Promise<void> {
  const contexts = [await browser.newContext(), await browser.newContext()];
  try {
    const [host, guest] = await Promise.all(
      contexts.map((context) => context.newPage())
    );
    if (host === undefined || guest === undefined) {
      throw new Error("Could not open two pages.");
    }
    await play(host, guest);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
}

export async function hostGame(
  page: Page,
  mode: "battle" | "coop",
  bots: string
): Promise<string> {
  await page.locator("#match-mode").selectOption(mode);
  await page.locator("#bot-count").selectOption(bots);
  await page.locator("#bot-difficulty").selectOption("easy");
  await page.locator("#host-game").click();
  await expect(page.locator("#room-code")).toHaveText(ROOM_CODE, {
    timeout: 30_000
  });
  await waitUntilReady(page);
  return (await page.locator("#room-code").textContent()) ?? "";
}

export async function joinGame(page: Page, code: string): Promise<void> {
  await page.locator("#join-code").fill(code);
  await page.locator("#join-game").click();
  await waitUntilReady(page);
}
