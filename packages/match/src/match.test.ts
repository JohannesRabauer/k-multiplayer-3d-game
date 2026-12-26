import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  DEFAULT_CAR,
  DEFAULT_SKIN,
  PROTOCOL_VERSION,
  parseServerMessage,
  type ClientMessage,
  type InputFrame,
  type ServerMessage
} from "@scooter-shooter/protocol";
import { PICKUP_SPOTS } from "@scooter-shooter/simulation";

import { MatchHost, PLAYER_TIMEOUT_MS, type MatchSettings } from "./index.js";
import type { MatchPlayer } from "./room.js";

type MessageOf<T extends ServerMessage["type"]> = Extract<
  ServerMessage,
  { type: T }
>;

/** A match on a clock that only moves when told to, with repeatable chance. */
class TestMatch {
  nowMs = 1_000_000;
  readonly host: MatchHost;
  #seed = 7;

  constructor(settings: Partial<MatchSettings> = {}) {
    this.host = new MatchHost({
      settings: { mode: "battle", bots: 0, difficulty: "normal", ...settings },
      roomCode: "ABC23",
      build: "test",
      now: () => this.nowMs,
      random: () => {
        this.#seed = (this.#seed * 48_271) % 2_147_483_647;
        return this.#seed / 2_147_483_647;
      }
    });
  }

  run(milliseconds: number, eachTick?: () => void): void {
    for (let elapsed = 0; elapsed < milliseconds; elapsed += 50) {
      this.nowMs += 50;
      eachTick?.();
      this.host.step();
    }
  }

  player(client: TestClient): MatchPlayer {
    const player = this.host.room.players.get(client.playerId);
    assert.ok(player);
    return player;
  }
}

class TestClient {
  readonly received: ServerMessage[] = [];
  readonly match: TestMatch;
  readonly line: ReturnType<MatchHost["connect"]>;
  isClosed = false;
  #sequence = 0;

  constructor(match: TestMatch, name: string, clientId = `id-${name}`) {
    this.match = match;
    this.line = match.host.connect(
      (message) => {
        // Whatever the host says must survive the trip to another device.
        this.received.push(
          parseServerMessage(JSON.parse(JSON.stringify(message)))
        );
      },
      () => {
        this.isClosed = true;
      }
    );
    this.send({
      type: "hello",
      protocolVersion: PROTOCOL_VERSION,
      clientId,
      displayName: name,
      clientBuild: "test"
    });
  }

  join(): this {
    this.send({ type: "join" });
    return this;
  }

  send(message: ClientMessage): void {
    this.line.receive(JSON.parse(JSON.stringify(message)));
  }

  all<T extends ServerMessage["type"]>(type: T): MessageOf<T>[] {
    return this.received.filter(
      (message): message is MessageOf<T> => message.type === type
    );
  }

  last<T extends ServerMessage["type"]>(type: T): MessageOf<T> {
    const message = this.all(type).at(-1);
    assert.ok(message, `no ${type} received`);
    return message;
  }

  get playerId(): string {
    return this.last("joinAccepted").playerId;
  }

  move(x: number, y: number, extra: Partial<InputFrame> = {}): void {
    this.#sequence += 1;
    this.send({
      type: "inputBatch",
      frames: [
        {
          sequence: this.#sequence,
          clientTimeMs: this.match.nowMs,
          movement: { x, y },
          aimYaw: 0,
          aimPitch: 0,
          ...extra
        }
      ]
    });
  }

  fire(x: number, z: number, viewTimeMs = this.match.nowMs): void {
    this.send({
      type: "fireIntent",
      inputSequence: 1,
      viewTimeMs,
      aimDirection: { x, y: 0, z }
    });
  }
}

/** Two people in a running battle, past the countdown and spawn protection. */
function startBattle(): {
  match: TestMatch;
  blue: TestClient;
  red: TestClient;
} {
  const match = new TestMatch();
  const blue = new TestClient(match, "Host").join();
  const red = new TestClient(match, "Guest").join();
  match.run(5_000);
  assert.equal(blue.last("matchState").phase, "in_progress");
  return { match, blue, red };
}

function place(player: MatchPlayer, x: number, z: number): void {
  player.positionX = x;
  player.positionZ = z;
  player.history.length = 0;
}

void describe("joining", () => {
  void it("needs a hello before a join", () => {
    const match = new TestMatch();
    const received: ServerMessage[] = [];
    const line = match.host.connect((message) => received.push(message));
    line.receive({ type: "join" });
    assert.deepEqual(received, [
      { type: "joinRejected", reason: "invalid_request" }
    ]);
  });

  void it("puts two people on opposite teams and introduces them", () => {
    const match = new TestMatch();
    const host = new TestClient(match, "Host").join();
    const guest = new TestClient(match, "Guest").join();
    assert.equal(host.last("joinAccepted").team, "blue");
    assert.equal(guest.last("joinAccepted").team, "red");
    assert.equal(guest.last("joinAccepted").roomCode, "ABC23");
    assert.equal(guest.last("joinAccepted").members.length, 2);
    assert.equal(host.last("playerJoined").member.playerId, guest.playerId);
    assert.equal(host.last("playerJoined").member.displayName, "Guest");
  });

  void it("tells a guest with another version of the game", () => {
    const match = new TestMatch();
    const received: ServerMessage[] = [];
    const line = match.host.connect((message) => received.push(message));
    line.receive({ type: "hello", protocolVersion: 1, authToken: "old" });
    assert.deepEqual(received, [
      { type: "protocolError", code: "unsupported_protocol", fatal: true }
    ]);
  });

  void it("lets eight people in and no more", () => {
    const match = new TestMatch();
    for (let index = 0; index < 8; index += 1) {
      new TestClient(match, `P${String(index)}`).join().last("joinAccepted");
    }
    const ninth = new TestClient(match, "Late").join();
    assert.equal(ninth.last("joinRejected").reason, "room_full");
  });

  void it("tells players with the same name apart", () => {
    const match = new TestMatch();
    new TestClient(match, "Kim", "a").join();
    const second = new TestClient(match, "Kim", "b").join();
    assert.deepEqual(
      second.last("joinAccepted").members.map((member) => member.displayName),
      ["Kim", "Kim 2"]
    );
  });

  void it("tells the others when somebody leaves or goes silent", () => {
    const match = new TestMatch();
    const host = new TestClient(match, "Host").join();
    const guest = new TestClient(match, "Guest").join();
    const guestId = guest.playerId;
    match.run(PLAYER_TIMEOUT_MS + 200, () => {
      host.move(0, 0);
    });
    assert.equal(host.last("playerLeft").playerId, guestId);
    assert.equal(guest.isClosed, true);
    assert.equal(host.last("matchState").phase, "waiting_for_players");
  });

  void it("gives a returning guest their team and score back", () => {
    const { match, blue, red } = startBattle();
    match.player(red).eliminations = 3;
    const returned = new TestClient(match, "Guest").join();
    assert.equal(red.isClosed, true);
    assert.equal(returned.last("joinAccepted").team, "red");
    assert.equal(match.player(returned).eliminations, 3);
    assert.equal(blue.last("playerJoined").member.playerId, returned.playerId);
    assert.equal(match.host.room.players.size, 2);
  });

  void it("says goodbye when the host closes the game", () => {
    const { match, red } = startBattle();
    match.host.close();
    assert.equal(red.received.at(-1)?.type, "roomClosed");
    assert.equal(red.isClosed, true);
  });
});

void describe("looks", () => {
  const skin = { ...DEFAULT_SKIN, headwear: "knight" as const };
  const car = { ...DEFAULT_CAR, bodyStyle: "pickup" as const };

  void it("shows skins and cars to those who join later", () => {
    const match = new TestMatch();
    const host = new TestClient(match, "Host");
    host.send({ type: "setSkin", skin });
    host.send({ type: "setCar", car });
    host.join();
    const guest = new TestClient(match, "Guest").join();
    const [first, second] = guest.last("joinAccepted").members;
    assert.deepEqual(first?.skin, skin);
    assert.deepEqual(first.car, car);
    assert.deepEqual(second?.skin, DEFAULT_SKIN);
    assert.notEqual(first.carSlot, second.carSlot);
  });

  void it("passes changes on and ignores invalid ones", () => {
    const { blue, red } = startBattle();
    red.send({ type: "setSkin", skin });
    red.send({ type: "setCar", car });
    assert.equal(blue.last("skinChanged").playerId, red.playerId);
    assert.deepEqual(blue.last("carChanged").car, car);
    red.line.receive({ type: "setSkin", skin: { ...skin, headwear: "crown" } });
    assert.equal(blue.all("skinChanged").length, 1);
    assert.equal(red.last("protocolError").fatal, false);
  });
});

void describe("movement", () => {
  void it("moves a player at walking speed for everybody", () => {
    const { match, blue, red } = startBattle();
    place(match.player(blue), -21, 0);
    match.run(1_000, () => {
      blue.move(1, 0);
    });
    const seen = red
      .last("snapshot")
      .players.find((player) => player.playerId === blue.playerId);
    assert.ok(seen);
    assert.ok(Math.abs(seen.position.x - -15) < 0.4, String(seen.position.x));
    assert.ok(seen.lastProcessedInput > 0);
  });

  void it("never lets a tampered client outrun the rules", () => {
    const { match, blue } = startBattle();
    place(match.player(blue), -21, 0);
    let clock = match.nowMs;
    match.run(500, () => {
      clock += 10_000;
      blue.move(1_000, 0, { clientTimeMs: clock, dashMs: 1_000 });
    });
    // Half a second of running, the banked time and one full dash are all
    // there is to gain.
    const travelled = match.player(blue).positionX + 21;
    assert.ok(travelled < 6 * (0.5 + 0.5 + 0.2 * 2) + 0.1, String(travelled));
  });

  void it("moves players on slow devices as far as their own screen does", () => {
    for (const frameMs of [50, 150, 250]) {
      const { match, blue } = startBattle();
      const player = match.player(blue);
      blue.move(0, 0);
      place(player, -21, 0);
      let sinceFrameMs = 0;
      match.run(1_500, () => {
        sinceFrameMs += 50;
        if (sinceFrameMs === frameMs) {
          sinceFrameMs = 0;
          blue.move(1, 0);
        }
      });
      const travelled = player.positionX + 21;
      assert.ok(
        Math.abs(travelled - 9) < 0.1,
        `${String(frameMs)} ms frames covered ${String(travelled)} m`
      );
    }
  });

  void it("credits a dash in full when a slow device sends two frames at once", () => {
    const { match, blue } = startBattle();
    const player = match.player(blue);
    const { nowMs } = match;
    blue.move(0, 0, { clientTimeMs: nowMs });
    match.run(200);
    blue.move(0, 0, { clientTimeMs: nowMs + 200 });
    match.run(150);
    place(player, -21, 0);
    blue.move(1, 0, { clientTimeMs: nowMs + 370, dashMs: 170 });
    blue.move(1, 0, { clientTimeMs: nowMs + 560, dashMs: 30 });
    match.run(200);
    const travelled = player.positionX + 21;
    // 360 ms of running and 200 ms of dash at three times the speed.
    assert.ok(Math.abs(travelled - 4.56) < 0.1, String(travelled));
  });

  void it("does not count a frame twice when it is sent again", () => {
    const { match, blue } = startBattle();
    place(match.player(blue), -21, 0);
    match.nowMs += 50;
    for (let copy = 0; copy < 3; copy += 1) {
      blue.send({
        type: "inputBatch",
        frames: [
          {
            sequence: 500,
            clientTimeMs: match.nowMs,
            movement: { x: 1, y: 0 },
            aimYaw: 0,
            aimPitch: 0
          }
        ]
      });
    }
    match.host.step();
    assert.ok(match.player(blue).positionX < -20.6);
  });

  void it("dashes once, then waits for the cooldown", () => {
    const { match, blue } = startBattle();
    const player = match.player(blue);
    const dash = (): number => {
      place(player, -21, 0);
      match.run(200, () => {
        blue.move(1, 0, { dashMs: 50 });
      });
      return player.positionX + 21;
    };
    match.run(100, () => {
      blue.move(0, 0);
    });
    assert.ok(Math.abs(dash() - 3.6) < 0.4);
    assert.ok(Math.abs(dash() - 1.2) < 0.2);
    match.run(2_200, () => {
      blue.move(0, 0);
    });
    assert.ok(Math.abs(dash() - 3.6) < 0.4);
  });

  void it("lets a player drive only from next to their own car", () => {
    const { match, blue } = startBattle();
    const player = match.player(blue);
    place(player, 0, 0);
    match.run(50, () => {
      blue.move(0, 0, { driving: true });
    });
    assert.equal(player.driving, false);

    place(player, player.carX, player.carZ - 2.5);
    match.run(200, () => {
      blue.move(0, 0, { driving: true, vehicleYaw: Math.PI });
    });
    assert.equal(player.driving, true);
    const startZ = player.positionZ;
    match.run(500, () => {
      blue.move(0, -1, { driving: true, vehicleYaw: Math.PI });
    });
    const driven = startZ - player.positionZ;
    assert.ok(driven > 4.5, `driving covered ${String(driven)} m`);

    match.run(50, () => {
      blue.move(0, 0);
    });
    assert.equal(player.driving, false);
    assert.ok(
      Math.hypot(
        player.positionX - player.carX,
        player.positionZ - player.carZ
      ) > 1.5
    );
  });
});

void describe("battle", () => {
  void it("counts down before anybody can shoot", () => {
    const match = new TestMatch();
    const blue = new TestClient(match, "Host").join();
    match.run(100);
    assert.equal(blue.last("matchState").phase, "waiting_for_players");
    new TestClient(match, "Guest").join();
    match.run(100);
    assert.equal(blue.last("matchState").phase, "warmup");
    blue.fire(1, 0);
    assert.equal(blue.last("shotResult").accepted, false);
  });

  void it("tells everybody the same about hits, score and respawn", () => {
    const { match, blue, red } = startBattle();
    place(match.player(blue), -6, 0);
    place(match.player(red), 6, 0);
    match.run(1_800, () => {
      blue.fire(1, 0);
    });

    const events = (client: TestClient): ServerMessage[] =>
      client.received.filter((message) =>
        ["damage", "elimination", "shotResult"].includes(message.type)
      );
    assert.deepEqual(events(blue), events(red));
    const refused = blue.all("shotResult").filter((shot) => !shot.accepted);
    assert.ok(refused.length > 0, "shots faster than the pistol are refused");
    assert.deepEqual(
      red.all("damage").map((damage) => damage.remainingHealth),
      [75, 50, 25, 0]
    );
    const elimination = red.last("elimination");
    assert.equal(elimination.attackerId, blue.playerId);
    assert.equal(elimination.blueScore, 1);

    match.run(3_500);
    assert.equal(match.player(red).isAlive, true);
    assert.equal(match.player(red).health, 100);
    const state = red.last("matchState");
    assert.equal(state.blueScore, 1);
    assert.deepEqual(
      state.scoreboard.find((entry) => entry.playerId === blue.playerId),
      { playerId: blue.playerId, eliminations: 1, defeats: 0 }
    );
  });

  void it("stops shots at buildings but not at low cover", () => {
    const { match, blue, red } = startBattle();
    place(match.player(blue), -21, 11);
    place(match.player(red), -7, 11);
    blue.fire(1, 0);
    assert.equal(blue.last("shotResult").impacts[0]?.hitPlayerId, null);
    match.run(500);
    place(match.player(blue), 0, 7);
    place(match.player(red), 0, 1);
    blue.fire(0, -1);
    assert.equal(blue.last("shotResult").impacts[0]?.hitPlayerId, red.playerId);
  });

  void it("judges a shot by what the shooter had on screen", () => {
    const { match, blue, red } = startBattle();
    place(match.player(blue), -6, 0);
    const target = match.player(red);
    place(target, 6, -3);
    match.run(400, () => {
      red.move(0, 1);
      target.positionX = 6;
    });
    const then = target.history.find(
      (sample) => sample.timeMs === match.nowMs - 200
    );
    assert.ok(then);
    assert.ok(target.positionZ - then.z > 1);
    blue.fire(12, then.z, match.nowMs - 200);
    assert.equal(blue.last("shotResult").impacts[0]?.hitPlayerId, red.playerId);
    match.run(400);
    blue.fire(12, then.z);
    assert.equal(blue.last("shotResult").impacts[0]?.hitPlayerId, null);
  });

  void it("ends at the score limit and starts over", () => {
    const { match, blue } = startBattle();
    match.host.room.blueScore = 20;
    match.run(50);
    assert.equal(blue.last("matchState").phase, "match_ended");
    assert.equal(blue.last("matchState").winningTeam, "blue");
    match.run(9_000);
    assert.equal(blue.last("matchState").phase, "warmup");
    assert.equal(blue.last("matchState").blueScore, 0);
  });

  void it("knocks an opponent over with a car, not twice at once", () => {
    const { match, blue, red } = startBattle();
    const driver = match.player(blue);
    place(driver, driver.carX, driver.carZ - 2.5);
    match.run(100, () => {
      blue.move(0, 0, { driving: true, vehicleYaw: Math.PI });
    });
    place(match.player(red), driver.carX, driver.carZ - 4);
    match.run(500, () => {
      blue.move(0, -1, { driving: true, vehicleYaw: Math.PI });
    });
    assert.deepEqual(
      red.all("damage").map((damage) => [damage.cause, damage.amount]),
      [["car", 40]]
    );
  });
});

void describe("pickups", () => {
  function spotOf(kind: "health" | "shield" | "speed"): {
    x: number;
    z: number;
  } {
    const spot = PICKUP_SPOTS.find((candidate) =>
      candidate.kinds.includes(kind)
    );
    assert.ok(spot);
    return spot;
  }

  void it("heals only who needs it and returns after a while", () => {
    const { match, blue, red } = startBattle();
    const player = match.player(blue);
    const spot = spotOf("health");
    place(player, spot.x, spot.z);
    match.run(100);
    assert.equal(blue.all("pickupTaken").length, 0);
    player.health = 30;
    match.run(50);
    assert.equal(player.health, 80);
    assert.equal(red.last("pickupTaken").kind, "health");
    const lying = (): boolean =>
      red.last("pickupState").items.some((item) => {
        const place = PICKUP_SPOTS[item.spot];
        return place?.x === spot.x && place.z === spot.z;
      });
    assert.equal(lying(), false);
    place(player, -21, 0);
    match.run(12_500);
    assert.equal(lying(), true);
  });

  void it("lets a shield take the damage first", () => {
    const { match, blue, red } = startBattle();
    const target = match.player(red);
    const spot = spotOf("shield");
    place(target, spot.x, spot.z);
    match.run(50);
    assert.equal(target.shield, 50);
    place(target, 6, 0);
    place(match.player(blue), -6, 0);
    match.run(1_100, () => {
      blue.fire(1, 0);
    });
    assert.equal(target.shield, 0);
    assert.equal(target.health, 25 * 4 - 25 * (red.all("damage").length - 2));
  });

  void it("makes a boosted player faster", () => {
    const { match, blue } = startBattle();
    const player = match.player(blue);
    const spot = spotOf("speed");
    place(player, spot.x, spot.z);
    match.run(50);
    place(player, -21, 0);
    match.run(1_000, () => {
      blue.move(1, 0);
    });
    assert.ok(player.positionX > -13.2, String(player.positionX));
  });

  void it("fires six pellets from a shotgun until it is empty", () => {
    const { match, blue, red } = startBattle();
    const player = match.player(blue);
    player.weapon = "shotgun";
    player.ammo = 2;
    place(player, -2, 0);
    place(match.player(red), 1, 0);
    blue.fire(1, 0);
    assert.equal(blue.last("shotResult").impacts.length, 6);
    assert.ok(match.player(red).health <= 50);
    match.run(800);
    blue.fire(0, 1);
    assert.equal(player.weapon, "pistol");
  });
});

void describe("bots", () => {
  void it("fills a battle evenly and makes room for people", () => {
    const match = new TestMatch({ bots: 3 });
    const first = new TestClient(match, "One").join();
    const teams = (): string =>
      ["blue", "red"]
        .map((team) =>
          String(
            [...match.host.room.players.values()].filter(
              (player) => player.team === team
            ).length
          )
        )
        .join(":");
    assert.equal(teams(), "2:2");
    new TestClient(match, "Two").join();
    new TestClient(match, "Three").join();
    assert.equal(teams(), "3:3");
    assert.equal(
      first.last("joinAccepted").members.filter((member) => member.isBot)
        .length,
      3
    );
  });

  void it("plays co-op in rounds: people together against bots", () => {
    const match = new TestMatch({ mode: "coop", bots: 2 });
    const one = new TestClient(match, "One").join();
    const two = new TestClient(match, "Two").join();
    assert.equal(two.last("joinAccepted").team, "blue");
    match.run(100);
    assert.equal(one.last("matchState").phase, "warmup");
    assert.equal(one.last("matchState").scoreToWin, 3);
    match.run(6_000);
    assert.equal(one.last("matchState").phase, "in_progress");

    const bots = [...match.host.room.players.values()].filter(
      (player) => player.bot !== undefined
    );
    for (const bot of bots) {
      bot.health = 1;
      place(match.player(one), 0, 0);
      place(bot, 3, 0);
      match.run(400);
      place(match.player(one), 0, 0);
      place(bot, 3, 0);
      one.fire(1, 0);
      assert.equal(bot.isAlive, false);
      // Nobody comes back within a round.
      match.run(50);
    }
    assert.equal(two.last("matchState").phase, "round_ended");
    assert.equal(two.last("matchState").winningTeam, "blue");
    assert.equal(two.last("matchState").blueScore, 1);
    match.run(5_500);
    assert.equal(two.last("matchState").round, 2);
    assert.ok(bots.every((bot) => bot.isAlive));
  });

  void it("finds the way to an idle player and beats them, with misses", () => {
    const match = new TestMatch({ mode: "coop", bots: 3 });
    const idle = new TestClient(match, "Idle").join();
    match.run(80_000, () => {
      idle.move(0, 0);
    });
    const shots = idle.all("shotResult").flatMap((shot) => shot.impacts);
    const hits = shots.filter((impact) => impact.hitPlayerId !== null);
    assert.ok(idle.all("elimination").length >= 1);
    assert.ok(hits.length < shots.length, "bots must miss sometimes");
    assert.ok(hits.length > 0);
  });

  void it("keeps a match of only bots and an idle player moving", () => {
    const match = new TestMatch({ bots: 7, difficulty: "hard" });
    const idle = new TestClient(match, "Idle").join();
    match.run(120_000, () => {
      idle.move(0, 0);
    });
    const scores = idle.all("matchState").map((state) => state.blueScore);
    assert.ok(Math.max(...scores) >= 1);
    assert.ok(
      Math.max(...idle.all("matchState").map((state) => state.redScore)) >= 1
    );
  });
});
