import express from "express";
import http from "http";
import { Server } from "socket.io";
import path from "path";
import { fileURLToPath } from "url";
import sql from "mssql";
import * as Y from "yjs";

const app = express();

const server = http.createServer(app);
const allowedOrigins = process.env.CLIENT_ORIGIN
  ? process.env.CLIENT_ORIGIN.split(",").map((origin) => origin.trim())
  : [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://localhost:5173",
      "http://127.0.0.1:5173",
    ];

const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
  },
});

const rooms = new Map();
const defaultDocumentContent = "";
const previousDefaultDocumentContents = [
  "Start writing your document here.",
  'print("Hi")',
];
const backendDirectory = path.dirname(fileURLToPath(import.meta.url));
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL must be set to a Microsoft SQL Server connection string.");
}

const parseSqlServerConnectionString = (connectionString) => {
  const values = Object.fromEntries(
    connectionString.split(";").filter(Boolean).map((item) => {
      const separator = item.indexOf("=");
      return [
        item.slice(0, separator).trim().toLowerCase(),
        item.slice(separator + 1).trim(),
      ];
    })
  );
  const server = values.server || values.address || values["data source"];
  const [host, port] = (server || "").replace(/^tcp:/i, "").split(",");

  return {
    server: host,
    port: port ? Number(port) : 1433,
    database: values.database || values["initial catalog"],
    user: values["user id"] || values.uid,
    password: values.password || values.pwd,
    options: {
      encrypt: /^(true|yes)$/i.test(values.encrypt || ""),
      trustServerCertificate: /^(true|yes)$/i.test(values["trustservercertificate"] || ""),
    },
  };
};

const database = await sql.connect(parseSqlServerConnectionString(databaseUrl));
await database.query(`
  IF OBJECT_ID(N'dbo.documents', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.documents (
      room_id NVARCHAR(128) NOT NULL PRIMARY KEY,
      title NVARCHAR(MAX) NOT NULL DEFAULT(N'Untitled document'),
      content NVARCHAR(MAX) NOT NULL DEFAULT(N''),
      document_update NVARCHAR(MAX) NULL,
      updated_at DATETIME2 NOT NULL DEFAULT(SYSUTCDATETIME())
    );
  END;
  IF COL_LENGTH(N'dbo.documents', N'document_update') IS NULL
    ALTER TABLE dbo.documents ADD document_update NVARCHAR(MAX) NULL;
  IF COL_LENGTH(N'dbo.documents', N'updated_at') IS NULL
    ALTER TABLE dbo.documents ADD updated_at DATETIME2 NOT NULL DEFAULT(SYSUTCDATETIME());
  IF OBJECT_ID(N'dbo.messages', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.messages (
      id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
      room_id NVARCHAR(128) NOT NULL,
      user_name NVARCHAR(40) NOT NULL,
      text NVARCHAR(2000) NOT NULL,
      created_at DATETIME2 NOT NULL
    );
  END;
  IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'messages_by_room' AND object_id = OBJECT_ID(N'dbo.messages')
  )
    CREATE INDEX messages_by_room ON dbo.messages(room_id, id DESC);
`);
const removePreviousDefaultContent = `
  UPDATE dbo.documents
  SET content = SUBSTRING(content, LEN(@p1) + 1, LEN(content))
  WHERE LEFT(content, LEN(@p1)) = @p1
`;
for (const previousDefaultContent of previousDefaultDocumentContents) {
  const request = database.request();
  request.input("p1", sql.NVarChar(sql.MAX), previousDefaultContent);
  await request.query(removePreviousDefaultContent);
}
const getDocument = async (roomId) => {
  const request = database.request();
  request.input("roomId", sql.NVarChar(128), roomId);
  const result = await request.query(
    "SELECT title, content FROM dbo.documents WHERE room_id = @roomId"
  );
  return result.recordset[0];
};
const saveDocument = (roomId, title, content) =>
  database.request()
    .input("roomId", sql.NVarChar(128), roomId)
    .input("title", sql.NVarChar(sql.MAX), title)
    .input("content", sql.NVarChar(sql.MAX), content)
    .query(`
      MERGE dbo.documents WITH (HOLDLOCK) AS target
      USING (SELECT @roomId AS room_id, @title AS title, @content AS content) AS source
      ON target.room_id = source.room_id
      WHEN MATCHED THEN UPDATE SET
        title = source.title,
        content = source.content,
        updated_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN
        INSERT (room_id, title, content)
        VALUES (source.room_id, source.title, source.content);
    `);
const getRoomMessages = async (roomId) => {
  const request = database.request();
  request.input("roomId", sql.NVarChar(128), roomId);
  const result = await request.query(
    `SELECT TOP (100) id, user_name AS userName, text, created_at AS createdAt
     FROM dbo.messages
     WHERE room_id = @roomId
     ORDER BY id DESC`
  );
  return result.recordset.reverse().map((message) => ({
    ...message,
    id: Number(message.id),
    createdAt: new Date(message.createdAt).toISOString(),
  }));
};
const saveMessage = (roomId, userName, text, createdAt) =>
  database.request()
    .input("roomId", sql.NVarChar(128), roomId)
    .input("userName", sql.NVarChar(40), userName)
    .input("text", sql.NVarChar(2000), text)
    .input("createdAt", sql.DateTime2, new Date(createdAt))
    .query(`
      INSERT INTO dbo.messages (room_id, user_name, text, created_at)
      OUTPUT INSERTED.id
      VALUES (@roomId, @userName, @text, @createdAt)
    `);
const createRoom = (savedDocument, roomId) => {
  const doc = new Y.Doc();
  const title = doc.getText("title");
  const source = doc.getText("source");
  title.insert(0, savedDocument?.title || roomId);
  source.insert(0, savedDocument?.content || defaultDocumentContent);

  return {
    users: new Map(),
    cursors: new Map(),
    doc,
  };
};

io.on("connection", (socket) => {
  console.log("Connected", socket.id);

  let currentRoom = null;
  let currentUser = null;

  socket.on("join", async (payload = {}, acknowledge) => {
    const roomId = typeof payload.roomId === "string" ? payload.roomId.trim() : "";
    const userName = typeof payload.userName === "string" ? payload.userName.trim() : "";

    if (!roomId || roomId.length > 128 || !userName || userName.length > 40) {
      acknowledge?.({
        error: "Enter a room name and username within the allowed length.",
      });
      return;
    }

    let savedDocument;
    let chatHistory;
    try {
      savedDocument = rooms.has(roomId) ? null : await getDocument(roomId);
      chatHistory = await getRoomMessages(roomId);
    } catch (error) {
      console.error("Failed to load SQL Server room data", error);
      acknowledge?.({ ok: false, error: "Unable to load room data." });
      return;
    }

    if (currentRoom) {
      socket.leave(currentRoom);
      const previousRoom = rooms.get(currentRoom);
      previousRoom?.users.delete(socket.id);
      previousRoom?.cursors.delete(socket.id);
      if (previousRoom) {
        io.to(currentRoom).emit("cursorLeft", socket.id);
        io.to(currentRoom).emit("userJoined", Array.from(previousRoom.users, ([socketId, name]) => ({
          socketId,
          userName: name,
        })));
      }
    }

    currentRoom = roomId;
    currentUser = userName;

    socket.join(roomId);

    if (!rooms.has(roomId)) {
      rooms.set(roomId, createRoom(savedDocument, roomId));
    }

    const room = rooms.get(roomId);
    room.users.set(socket.id, userName);

    socket.emit("documentState", Y.encodeStateAsUpdate(room.doc));
    socket.emit("cursorState", Array.from(room.cursors.values()));
    socket.emit("chatHistory", chatHistory);

    io.to(roomId).emit("userJoined", Array.from(room.users, ([socketId, name]) => ({
      socketId,
      userName: name,
    })));
    acknowledge?.({ ok: true });
  });

  socket.on("documentUpdate", async (payload = {}, acknowledge) => {
    const room = currentRoom && rooms.get(currentRoom);
    if (
      !room ||
      !(payload.update instanceof Uint8Array) ||
      payload.update.byteLength > 750_000
    ) {
      acknowledge?.({ ok: false });
      return;
    }

    try {
      Y.applyUpdate(room.doc, payload.update);
    } catch {
      acknowledge?.({ ok: false });
      return;
    }

    try {
      await saveDocument(
        currentRoom,
        room.doc.getText("title").toString(),
        room.doc.getText("source").toString()
      );
    } catch (error) {
      console.error("Failed to save SQL Server document", error);
      acknowledge?.({ ok: false, error: "Unable to save document." });
      return;
    }
    acknowledge?.({ ok: true });
    socket.to(currentRoom).emit("documentUpdate", payload.update);
  });

  socket.on("typing", () => {
    if (currentRoom && currentUser) {
      socket.to(currentRoom).emit("userTyping", currentUser);
    }
  });

  socket.on("sendMessage", async (payload = {}, acknowledge) => {
    const text = typeof payload?.text === "string" ? payload.text.trim() : "";
    if (!currentRoom || !currentUser || !text || text.length > 2000) {
      acknowledge?.({
        ok: false,
        error: "Messages must contain between 1 and 2000 characters.",
      });
      return;
    }

    const createdAt = new Date().toISOString();
    let result;
    try {
      result = await saveMessage(currentRoom, currentUser, text, createdAt);
    } catch (error) {
      console.error("Failed to save SQL Server message", error);
      acknowledge?.({ ok: false, error: "Unable to save message." });
      return;
    }
    const message = {
      id: Number(result.recordset[0].id),
      userName: currentUser,
      text,
      createdAt,
    };
    io.to(currentRoom).emit("newMessage", message);
    acknowledge?.({ ok: true });
  });

  socket.on("cursorUpdate", (payload = {}) => {
    const room = currentRoom && rooms.get(currentRoom);
    const anchor = payload.anchor;
    const head = payload.head;
    if (
      !room ||
      !(anchor instanceof Uint8Array) ||
      !(head instanceof Uint8Array) ||
      anchor.byteLength > 128 ||
      head.byteLength > 128
    ) {
      return;
    }

    const cursor = {
      socketId: socket.id,
      userName: currentUser,
      anchor,
      head,
    };
    room.cursors.set(socket.id, cursor);
    socket.to(currentRoom).emit("cursorUpdate", cursor);
  });

  const removePresence = () => {
    if (!currentRoom || !currentUser) return;

    const room = rooms.get(currentRoom);
    room?.users.delete(socket.id);
    room?.cursors.delete(socket.id);
    if (room) {
      io.to(currentRoom).emit("cursorLeft", socket.id);
      io.to(currentRoom).emit("userJoined", Array.from(room.users, ([socketId, name]) => ({
        socketId,
        userName: name,
      })));
    }
    socket.leave(currentRoom);
    currentRoom = null;
    currentUser = null;
  };

  socket.on("disconnect", () => {
    removePresence();
    console.log("Disconnected", socket.id);
  });

  socket.on("leaveRoom", removePresence);
});

const port = process.env.PORT || 5000;

const projectDirectory = path.resolve(backendDirectory, "..");

app.use(express.static(path.join(projectDirectory, "frontend", "dist")));

app.get("*", (req, res) => {
  res.sendFile(path.join(projectDirectory, "frontend", "dist", "index.html"));
});

server.listen(port, () => {
  console.log(`server listening on port ${port}`);
});
