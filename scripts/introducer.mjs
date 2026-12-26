// A minimal stand-in for the public PeerJS service, for the automated tests:
// it passes the first messages of two browsers on, so they can connect
// directly. Speaks just enough of the PeerJS protocol for that.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";

const port = Number(process.argv[2] ?? "9100");
const peers = new Map();

const server = createServer((request, response) => {
  response.writeHead(200, {
    "access-control-allow-origin": "*",
    "content-type": "text/plain"
  });
  response.end(request.url?.includes("/id") ? randomUUID() : "ok");
});

new WebSocketServer({ server }).on("connection", (socket, request) => {
  const id = new URL(request.url ?? "/", "http://localhost").searchParams.get(
    "id"
  );
  const send = (target, message) => {
    target.send(JSON.stringify(message));
  };
  if (id === null || peers.has(id)) {
    send(socket, { type: "ID-TAKEN", payload: { msg: "ID is taken" } });
    socket.close();
    return;
  }
  peers.set(id, socket);
  send(socket, { type: "OPEN" });
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.dst === undefined) {
      return;
    }
    const target = peers.get(message.dst);
    if (target === undefined) {
      if (message.type === "OFFER") {
        send(socket, { type: "EXPIRE", src: message.dst, dst: id });
      }
      return;
    }
    send(target, { ...message, src: id });
  });
  socket.on("close", () => {
    peers.delete(id);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.info(`Introducing browsers on port ${String(port)}`);
});
