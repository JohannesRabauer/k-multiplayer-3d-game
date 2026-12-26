import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
  ARENA_OBSTACLES,
  PLAYER_RADIUS,
  type CircleObstacle
} from "./arena.js";

export interface Waypoint {
  readonly x: number;
  readonly z: number;
}

/** Path cells are one metre wide, with integer coordinates at their centre. */
const HALF_COLUMNS = Math.floor(ARENA_HALF_WIDTH);
const HALF_ROWS = Math.floor(ARENA_HALF_DEPTH);
const COLUMNS = HALF_COLUMNS * 2 + 1;
const ROWS = HALF_ROWS * 2 + 1;
const CLEARANCE = PLAYER_RADIUS + 0.05;

/** Whether a walker can stand here without touching a wall or parked car. */
export function isWalkable(
  x: number,
  z: number,
  circles: readonly CircleObstacle[] = []
): boolean {
  if (Math.abs(x) > ARENA_HALF_WIDTH || Math.abs(z) > ARENA_HALF_DEPTH) {
    return false;
  }
  for (const obstacle of ARENA_OBSTACLES) {
    const gapX = Math.max(
      0,
      Math.abs(x - obstacle.centerX) - obstacle.halfWidth
    );
    const gapZ = Math.max(
      0,
      Math.abs(z - obstacle.centerZ) - obstacle.halfDepth
    );
    if (Math.hypot(gapX, gapZ) < CLEARANCE) {
      return false;
    }
  }
  return circles.every(
    (circle) =>
      Math.hypot(x - circle.x, z - circle.z) >= CLEARANCE + circle.radius
  );
}

function isStraightLineWalkable(
  from: Waypoint,
  to: Waypoint,
  circles: readonly CircleObstacle[]
): boolean {
  const steps = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 0.35);
  for (let step = 1; step <= steps; step += 1) {
    const ratio = step / steps;
    if (
      !isWalkable(
        from.x + (to.x - from.x) * ratio,
        from.z + (to.z - from.z) * ratio,
        circles
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Where to walk next to get from one place to another around the buildings:
 * the farthest point of the shortest route that can be reached in a straight
 * line. Returns undefined when there is no way.
 */
export function findNextWaypoint(
  from: Waypoint,
  to: Waypoint,
  circles: readonly CircleObstacle[] = []
): Waypoint | undefined {
  if (isStraightLineWalkable(from, to, circles)) {
    return to;
  }

  const walkable = new Int8Array(COLUMNS * ROWS).fill(-1);
  const canStand = (cell: number): boolean => {
    if (walkable[cell] === -1) {
      walkable[cell] = isWalkable(cellX(cell), cellZ(cell), circles) ? 1 : 0;
    }
    return walkable[cell] === 1;
  };

  const start = nearestCell(from, canStand);
  const goal = nearestCell(to, canStand);
  if (start === undefined || goal === undefined) {
    return undefined;
  }

  // Searching backwards from the goal leaves every cell pointing towards it.
  const towardsGoal = new Int32Array(COLUMNS * ROWS).fill(-1);
  towardsGoal[goal] = goal;
  const queue = [goal];
  // The loop also visits the cells it adds on the way.
  for (const cell of queue) {
    if (cell === start) {
      break;
    }
    const column = cell % COLUMNS;
    const row = Math.floor(cell / COLUMNS);
    for (const [stepX, stepZ] of NEIGHBOURS) {
      const nextColumn = column + stepX;
      const nextRow = row + stepZ;
      if (
        nextColumn < 0 ||
        nextColumn >= COLUMNS ||
        nextRow < 0 ||
        nextRow >= ROWS
      ) {
        continue;
      }
      const next = nextRow * COLUMNS + nextColumn;
      if (towardsGoal[next] !== -1 || !canStand(next)) {
        continue;
      }
      towardsGoal[next] = cell;
      queue.push(next);
    }
  }
  if (towardsGoal[start] === -1) {
    return undefined;
  }

  let best: Waypoint = { x: cellX(start), z: cellZ(start) };
  let cell = start;
  while (cell !== goal) {
    cell = towardsGoal[cell] ?? goal;
    const candidate = { x: cellX(cell), z: cellZ(cell) };
    if (!isStraightLineWalkable(from, candidate, circles)) {
      break;
    }
    best = candidate;
  }
  return best;
}

const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
] as const;

function cellX(cell: number): number {
  return (cell % COLUMNS) - HALF_COLUMNS;
}

function cellZ(cell: number): number {
  return Math.floor(cell / COLUMNS) - HALF_ROWS;
}

function nearestCell(
  point: Waypoint,
  canStand: (cell: number) => boolean
): number | undefined {
  let nearest: number | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  const centerColumn = Math.round(point.x) + HALF_COLUMNS;
  const centerRow = Math.round(point.z) + HALF_ROWS;
  for (let row = centerRow - 3; row <= centerRow + 3; row += 1) {
    for (
      let column = centerColumn - 3;
      column <= centerColumn + 3;
      column += 1
    ) {
      if (column < 0 || column >= COLUMNS || row < 0 || row >= ROWS) {
        continue;
      }
      const cell = row * COLUMNS + column;
      const distance = Math.hypot(cellX(cell) - point.x, cellZ(cell) - point.z);
      if (distance < nearestDistance && canStand(cell)) {
        nearest = cell;
        nearestDistance = distance;
      }
    }
  }
  return nearest;
}
