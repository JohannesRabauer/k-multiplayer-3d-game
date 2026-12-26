import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  BLUE_SPAWNS,
  PARKING_SLOTS,
  PICKUP_SPOTS,
  RED_SPAWNS,
  carCircles,
  findNextWaypoint,
  isWalkable,
  resolveMovement
} from "./index.js";

const parked = PARKING_SLOTS.flatMap((slot) => [
  ...carCircles(slot.x, slot.z, slot.yaw)
]);

void describe("navigation", () => {
  void it("keeps every spawn and pickup reachable with a full car park", () => {
    for (const goal of [...BLUE_SPAWNS, ...RED_SPAWNS, ...PICKUP_SPOTS]) {
      assert.ok(isWalkable(goal.x, goal.z, parked), JSON.stringify(goal));
      let position: { x: number; z: number } = { x: -21, z: -8 };
      for (let step = 0; step < 600; step += 1) {
        const next = findNextWaypoint(position, goal, parked);
        assert.ok(next, `no route to ${JSON.stringify(goal)}`);
        const distance = Math.hypot(next.x - position.x, next.z - position.z);
        const scale = distance === 0 ? 0 : Math.min(1, 0.4 / distance);
        position = resolveMovement(
          position.x,
          position.z,
          position.x + (next.x - position.x) * scale,
          position.z + (next.z - position.z) * scale,
          parked
        );
        if (Math.hypot(goal.x - position.x, goal.z - position.z) < 0.5) {
          break;
        }
      }
      assert.ok(
        Math.hypot(goal.x - position.x, goal.z - position.z) < 0.5,
        `walker got stuck at ${JSON.stringify(position)} on the way to ${JSON.stringify(goal)}`
      );
    }
  });

  void it("walks straight when nothing is in the way", () => {
    assert.deepEqual(findNextWaypoint({ x: -21, z: -8 }, { x: -21, z: 8 }), {
      x: -21,
      z: 8
    });
  });
});
