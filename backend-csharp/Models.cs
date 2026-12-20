namespace CollaborativePlatform;

public sealed record RoomUser(string SocketId, string UserName);

public sealed record ChatMessage(long Id, string UserName, string Text, string CreatedAt);

public sealed record DocumentState(string? Update, string Title, string Content);

public sealed record DocumentUpdatePayload(string? Update, string Title, string Content);

public sealed record CursorUpdatePayload(string? Anchor, string? Head);

