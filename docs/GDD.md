# scooter-shooter: Game Design Document

| Field        | Value                                                |
| ------------ | ---------------------------------------------------- |
| Version      | 1.0                                                  |
| Last updated | 2026-12-26                                           |
| Platform     | Browser and installable PWA, on phones and computers |
| Technology   | Babylon.js, TypeScript, Vite                         |
| Hosting      | GitHub Pages, static files only                      |
| Multiplayer  | Peer to peer (WebRTC), up to 8 people and 8 bots     |
| Running cost | None                                                 |

Version 0.1 described a server on Google Cloud Run with Firebase accounts. It
was replaced because a game for a few people in one room does not justify paying
for a server. The old document is in the git history.

## 1. Principles

1. **No server to pay for.** The game is static files plus direct connections.
2. **One set of rules.** Solo and multiplayer run the same match engine.
3. **Quick start.** No account. A code, a link or a QR code is enough.
4. **Phones first, computers equal.** Landscape on phones, full keyboard, mouse
   and gamepad support on computers.
5. **Friendly look.** Low-poly and colorful, no blood. Defeated characters burst
   into small cubes.

## 2. Modes

| Mode                  | Teams                      | Win                               | Coming back       |
| --------------------- | -------------------------- | --------------------------------- | ----------------- |
| Together against bots | People blue, bots red      | 3 rounds of max 5                 | In the next round |
| Blue against red      | People split, bots fill up | 20 points or most after 4 minutes | After 3 seconds   |

Before a round everybody stands still for a moment, so nobody is hit at the
start. After a match the next one starts by itself. Whoever is out in the co-op
mode watches a teammate.

The creator picks the mode, 0 to 8 bots and their skill (easy, normal, hard).

## 3. Combat

| Weapon  | Magazine | Damage     | Character                      |
| ------- | -------- | ---------- | ------------------------------ |
| Pistol  | 8        | see config | Precise, reloads for free      |
| Shotgun | 10       | 6 × 14     | Strong up close, spreads out   |
| Blaster | 45       | 12         | Very fast, slightly inaccurate |

Shotgun and blaster lie in the arena. When they are empty, the pistol is back.

Pickups: health (+50), shield (+50, absorbs damage first), speed (8 seconds, 1.4
times as fast) and the two weapons. They return some time after they were taken.

The dash is a short burst of speed with a cooldown of 2.2 seconds.

Everybody has a car of their own design. A driver cannot shoot, but running into
an opponent hurts.

Values are in `packages/simulation/src/weapons.ts`, `pickups.ts` and
`packages/game-config`.

## 4. Bots

Bots find their way around buildings, look for health when they are hurt, need a
moment to react and miss more often at a distance and against moving targets.
Skill changes their speed, reaction, accuracy and damage, not their health.

## 5. Presentation

- Camera from above at a fixed angle. It leans towards the aim, zooms with the
  mouse wheel and shakes when the player is hit. Buildings that hide the player
  turn see-through.
- Day, sunset or night. All players of a game see the same.
- On screen: score and time, health and shield, weapon and magazine, dash
  charge, minimap (opponents only when in sight), latest eliminations, all
  scores.
- Reduced effects without shadows, glow and shaking parts: with `?quality=low`,
  when the system asks for reduced motion, or by itself on slow devices.
- All sounds are generated in the browser and can be switched off.

## 6. Technology

```text
apps/client          Display, controls, sound, connections
packages/match       Match engine: rules, bots, hits, scores
packages/simulation  Arena, collisions, navigation, weapons, pickups
packages/protocol    Messages between devices, checked on arrival
packages/game-config Tuning values
```

### 6.1 Host and guests

The device that creates the game runs `MatchHost` 20 times a second. It decides
about movement, hits, damage and scores. Guests send inputs and get the state of
the match. The creator plays through the same messages, only without a network.

A Web Worker keeps the clock, because browsers slow timers down in pages that
are not in front.

The own character moves at once. The host's answer corrects it only when both
really disagree. Others are shown a moment in the past, so they move smoothly,
and the host judges a shot by what the shooter saw (up to 400 ms back).

### 6.2 Connecting

1. The host registers a five-character code with the public PeerJS service. The
   code avoids characters that look alike (0, O, 1, I, L).
2. A guest enters the code. PeerJS passes the connection details on, STUN
   servers tell each device its address.
3. The devices connect directly. One reliable channel carries events, one
   unreliable channel carries positions and inputs.

A guest who loses the connection tries again and gets the same seat and score
back. Different versions of the game refuse each other with a request to reload.

There is no TURN relay. Networks that keep devices apart are not supported.

### 6.3 Trust

The host could cheat, which is fine among friends in one room. The host checks
all messages from guests against the protocol and limits movement, fire rate and
the use of cars, so a broken guest cannot spoil the match.

## 7. Data

Name, character, car and settings stay in the browser. Nothing is stored
elsewhere. What the introduction service, the STUN servers and the other players
get to see is described in `apps/client/public/privacy.html`.

## 8. Tests

- Unit tests for the engine, simulation, protocol and configuration.
- Browser tests on the built client, including two browsers that connect
  directly.
