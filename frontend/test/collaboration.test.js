import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";
import * as Y from "yjs";
import { replaceSharedText } from "../src/shared-text.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const backendEntry = path.join(projectRoot, "backend", "index.js");
const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;

const getFreePort = async () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close((error) => error ? reject(error) : resolve(port));
  });
});

const startBackend = async (port) => {
  const child = spawn(process.execPath, [backendEntry], {
    cwd: projectRoot,
    env: { ...process.env, PORT: String(port), DATABASE_URL: databaseUrl },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`Backend did not start: ${output}`)), 5000);
      const finish = (callback, value) => {
        clearTimeout(timer);
        callback(value);
      };

      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
        if (output.includes(`server listening on port ${port}`)) finish(resolve);
      });
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.once("error", (error) => finish(reject, error));
      child.once("exit", (code) => {
        finish(reject, new Error(`Backend exited with code ${code}: ${output}`));
      });
    });
    return child;
  } catch (error) {
    child.kill();
    throw error;
  }
};

const stopBackend = async (child) => {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
};

const connectClient = async (url) => {
  const client = io(url, {
    reconnection: false,
    timeout: 5000,
    transports: ["websocket"],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Socket connection timed out")), 5000);
    client.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    client.once("connect_error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return client;
};

const nextEvent = (client, eventName) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    client.off(eventName, onEvent);
    reject(new Error(`Timed out waiting for ${eventName}`));
  }, 5000);
  const onEvent = (...args) => {
    clearTimeout(timer);
    resolve(args.length === 1 ? args[0] : args);
  };
  client.once(eventName, onEvent);
});

const joinRoom = async (client, roomId, userName) => {
  const documentState = nextEvent(client, "documentState");
  const response = new Promise((resolve) => {
    client.emit("join", { roomId, userName }, resolve);
  });
  const [update, acknowledgement] = await Promise.all([documentState, response]);
  assert.equal(acknowledgement?.ok, true);

  const document = new Y.Doc();
  Y.applyUpdate(document, update);
  return document;
};

const joinRoomWithChatHistory = async (client, roomId, userName) => {
  const history = nextEvent(client, "chatHistory");
  await joinRoom(client, roomId, userName);
  return history;
};

test("collaboration broadcasts edits and cursors, then restores saved content", {
  skip: !databaseUrl && "Set TEST_DATABASE_URL or DATABASE_URL to run Microsoft SQL Server integration tests.",
  timeout: 25000,
}, async () => {
  const port = await getFreePort();
  const serverUrl = `http://127.0.0.1:${port}`;
  const roomId = `integration-${randomUUID()}`;
  let backend;
  let firstClient;
  let secondClient;
  let restoredClient;

  try {
    backend = await startBackend(port);
    firstClient = await connectClient(serverUrl);
    secondClient = await connectClient(serverUrl);

    const firstDocument = await joinRoom(firstClient, roomId, "Ada");
    const duplicateNamePresence = nextEvent(firstClient, "userJoined");
    const secondDocument = await joinRoom(secondClient, roomId, "Ada");
    assert.deepEqual(await duplicateNamePresence, [
      { socketId: firstClient.id, userName: "Ada" },
      { socketId: secondClient.id, userName: "Ada" },
    ]);

    replaceSharedText(firstDocument, "title", "Integration notes");
    replaceSharedText(firstDocument, "source", "Shared body");
    const remoteUpdate = nextEvent(secondClient, "documentUpdate");
    const writeAcknowledgement = new Promise((resolve) => {
      firstClient.emit("documentUpdate", {
        update: Y.encodeStateAsUpdate(firstDocument),
      }, resolve);
    });
    const acknowledgement = await writeAcknowledgement;
    if (!acknowledgement?.ok) {
      await remoteUpdate.catch(() => {});
    }
    assert.equal(acknowledgement?.ok, true, JSON.stringify(acknowledgement));
    const update = await remoteUpdate;
    Y.applyUpdate(secondDocument, update);
    assert.equal(secondDocument.getText("title").toString(), "Integration notes");
    assert.equal(secondDocument.getText("source").toString(), "Shared body");

    const source = firstDocument.getText("source");
    const cursorUpdate = nextEvent(secondClient, "cursorUpdate");
    firstClient.emit("cursorUpdate", {
      anchor: Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(source, 0)),
      head: Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(source, 6)),
    });
    const cursor = await cursorUpdate;
    assert.equal(cursor.userName, "Ada");
    assert.equal(cursor.socketId, firstClient.id);

    const cursorLeft = nextEvent(secondClient, "cursorLeft");
    const remainingPresence = nextEvent(secondClient, "userJoined");
    firstClient.disconnect();
    firstClient = null;
    assert.equal(await cursorLeft, cursor.socketId);
    assert.deepEqual(await remainingPresence, [
      { socketId: secondClient.id, userName: "Ada" },
    ]);

    secondClient.disconnect();
    secondClient = null;
    await stopBackend(backend);
    backend = await startBackend(port);

    restoredClient = await connectClient(serverUrl);
    const restoredDocument = await joinRoom(restoredClient, roomId, "Sam");
    assert.equal(restoredDocument.getText("title").toString(), "Integration notes");
    assert.equal(restoredDocument.getText("source").toString(), "Shared body");
  } finally {
    firstClient?.disconnect();
    secondClient?.disconnect();
    restoredClient?.disconnect();
    await stopBackend(backend);
  }
});

test("room chat broadcasts messages, validates input, and restores history", {
  skip: !databaseUrl && "Set TEST_DATABASE_URL or DATABASE_URL to run Microsoft SQL Server integration tests.",
  timeout: 25000,
}, async () => {
  const port = await getFreePort();
  const serverUrl = `http://127.0.0.1:${port}`;
  const roomId = `chat-${randomUUID()}`;
  let backend;
  let firstClient;
  let secondClient;
  let restoredClient;

  try {
    backend = await startBackend(port);
    firstClient = await connectClient(serverUrl);
    secondClient = await connectClient(serverUrl);

    assert.deepEqual(await joinRoomWithChatHistory(firstClient, roomId, "Ada"), []);
    assert.deepEqual(await joinRoomWithChatHistory(secondClient, roomId, "Sam"), []);

    const deliveredMessage = nextEvent(secondClient, "newMessage");
    const acknowledgement = new Promise((resolve) => {
      firstClient.emit("sendMessage", { text: "  Hello team!  " }, resolve);
    });
    const [message, response] = await Promise.all([deliveredMessage, acknowledgement]);
    assert.deepEqual(response, { ok: true });
    assert.ok(message.id > 0);
    assert.equal(message.userName, "Ada");
    assert.equal(message.text, "Hello team!");
    assert.equal(Number.isNaN(Date.parse(message.createdAt)), false);

    const invalidMessageResponse = new Promise((resolve) => {
      firstClient.emit("sendMessage", { text: " \n " }, resolve);
    });
    assert.equal((await invalidMessageResponse)?.ok, false);
    const overLimitResponse = new Promise((resolve) => {
      firstClient.emit("sendMessage", { text: "x".repeat(2001) }, resolve);
    });
    assert.equal((await overLimitResponse)?.ok, false);

    firstClient.disconnect();
    firstClient = null;
    secondClient.disconnect();
    secondClient = null;
    await stopBackend(backend);
    backend = await startBackend(port);

    restoredClient = await connectClient(serverUrl);
    const history = await joinRoomWithChatHistory(restoredClient, roomId, "Alex");
    assert.deepEqual(history, [message]);
  } finally {
    firstClient?.disconnect();
    secondClient?.disconnect();
    restoredClient?.disconnect();
    await stopBackend(backend);
  }
});
