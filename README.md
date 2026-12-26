# scooter-shooter

A colorful 3D arena game for the browser. Play alone against bots, or with up to
eight people on phones, tablets and computers in the same Wi-Fi.

There is no game server and no account. One device creates a game and shows a
code. The others enter it, scan the QR code or open the link, and the devices
then talk to each other directly.

## Play

- **Together against bots:** everybody is on the blue team. First to three
  rounds.
- **Blue against red:** two teams, bots fill up. First to 20 points.

| Action       | Keyboard and mouse | Touch                | Gamepad                    |
| ------------ | ------------------ | -------------------- | -------------------------- |
| Move         | W A S D            | Left stick           | Left stick                 |
| Aim and fire | Mouse              | Right stick          | Right stick, right trigger |
| Dash         | Space              | Dash button          | A                          |
| Reload       | R                  | Automatic when empty | X                          |
| Car          | E                  | Car button           | Y                          |
| Scores       | Tab                | Tap the score        |                            |

## Good to know

- The match runs in the browser of the device that created the game. That device
  has to keep the page open. When it leaves, the game ends for everybody.
- Finding each other needs the internet: the free [PeerJS](https://peerjs.com/)
  service introduces the devices, and public STUN servers help them connect. The
  game itself then goes directly from device to device.
- Some guest and company networks stop devices from reaching each other. A
  normal home Wi-Fi or a phone hotspot works.

## Development

```sh
npm install
npm run dev --workspace @scooter-shooter/client
```

| Command              | What it does                                       |
| -------------------- | -------------------------------------------------- |
| `npm run validate`   | Format, lint, types, unit tests and build          |
| `npm run test:smoke` | Browser tests on the built client (build it first) |

The browser tests connect two browsers through `scripts/introducer.mjs`, a small
local stand-in for PeerJS. The same works by hand: start it with
`node scripts/introducer.mjs 9100` and add `?introducer=9100` to a localhost
address.

Pushing to `main` publishes the client to GitHub Pages.

## Documentation

- [Game design](docs/GDD.md)
- [Third-party assets](docs/assets.md)
- [Task ledger](tasks.json)
