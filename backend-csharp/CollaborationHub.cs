using System.Collections.Concurrent;
using Microsoft.AspNetCore.SignalR;

namespace CollaborativePlatform;

public sealed class CollaborationHub : Hub
{
    private readonly RoomStore _store;
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, RoomUser>> _users;
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, CursorUpdatePayload>> _cursors;
    private readonly ConcurrentDictionary<string, string> _currentRooms;
    private readonly ConcurrentDictionary<string, DocumentState> _documents;

    public CollaborationHub(
        RoomStore store,
        ConcurrentDictionary<string, ConcurrentDictionary<string, RoomUser>> users,
        ConcurrentDictionary<string, ConcurrentDictionary<string, CursorUpdatePayload>> cursors,
        ConcurrentDictionary<string, string> currentRooms,
        ConcurrentDictionary<string, DocumentState> documents)
    {
        _store = store;
        _users = users;
        _cursors = cursors;
        _currentRooms = currentRooms;
        _documents = documents;
    }

    public async Task<object> JoinRoom(string roomId, string userName)
    {
        roomId = roomId?.Trim() ?? "";
        userName = userName?.Trim() ?? "";
        if (roomId.Length is 0 or > 128 || userName.Length is 0 or > 40)
        {
            return new { ok = false, error = "Enter a room name and username within the allowed length." };
        }

        if (_currentRooms.TryGetValue(Context.ConnectionId, out var previousRoom))
        {
            await LeaveCurrentRoom(previousRoom);
        }

        var document = _documents.TryGetValue(roomId, out var existingDocument)
            ? existingDocument
            : _documents.GetOrAdd(roomId, await _store.GetDocumentAsync(roomId));
        var messages = await _store.GetMessagesAsync(roomId);

        await Groups.AddToGroupAsync(Context.ConnectionId, roomId);
        _currentRooms[Context.ConnectionId] = roomId;
        var roomUsers = _users.GetOrAdd(roomId, _ => new ConcurrentDictionary<string, RoomUser>());
        roomUsers[Context.ConnectionId] = new RoomUser(Context.ConnectionId, userName);

        await Clients.Caller.SendAsync("documentState", document);
        await Clients.Caller.SendAsync("cursorState", Array.Empty<CursorUpdatePayload>());
        await Clients.Caller.SendAsync("chatHistory", messages);
        await Clients.Group(roomId).SendAsync("userJoined", roomUsers.Values.ToArray());

        return new { ok = true };
    }

    public async Task<object> UpdateDocument(DocumentUpdatePayload payload)
    {
        if (!_currentRooms.TryGetValue(Context.ConnectionId, out var roomId))
        {
            return new { ok = false };
        }

        if (payload.Content.Length > 750_000)
        {
            return new { ok = false };
        }

        var document = new DocumentState(payload.Update, payload.Title, payload.Content);
        _documents[roomId] = document;
        await _store.SaveDocumentAsync(roomId, payload.Title, payload.Content, payload.Update);
        await Clients.OthersInGroup(roomId).SendAsync("documentUpdate", document);
        return new { ok = true };
    }

    public async Task<object> SendMessage(string text)
    {
        text = text?.Trim() ?? "";
        if (!_currentRooms.TryGetValue(Context.ConnectionId, out var roomId)
            || !_users.TryGetValue(roomId, out var roomUsers)
            || !roomUsers.TryGetValue(Context.ConnectionId, out var user)
            || text.Length is 0 or > 2000)
        {
            return new { ok = false, error = "Messages must contain between 1 and 2000 characters." };
        }

        var message = await _store.SaveMessageAsync(roomId, user.UserName, text);
        await Clients.Group(roomId).SendAsync("newMessage", message);
        return new { ok = true };
    }

    public async Task CursorUpdate(CursorUpdatePayload payload)
    {
        if (!_currentRooms.TryGetValue(Context.ConnectionId, out var roomId)
            || !_users.TryGetValue(roomId, out var roomUsers)
            || !roomUsers.TryGetValue(Context.ConnectionId, out var user))
        {
            return;
        }

        var cursors = _cursors.GetOrAdd(roomId, _ => new ConcurrentDictionary<string, CursorUpdatePayload>());
        cursors[Context.ConnectionId] = payload;
        await Clients.OthersInGroup(roomId).SendAsync("cursorUpdate", new
        {
            socketId = Context.ConnectionId,
            userName = user.UserName,
            payload.Anchor,
            payload.Head
        });
    }

    public async Task LeaveRoom()
    {
        if (_currentRooms.TryRemove(Context.ConnectionId, out var roomId))
        {
            await LeaveCurrentRoom(roomId);
        }
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        if (_currentRooms.TryRemove(Context.ConnectionId, out var roomId))
        {
            await LeaveCurrentRoom(roomId);
        }
        await base.OnDisconnectedAsync(exception);
    }

    private async Task LeaveCurrentRoom(string roomId)
    {
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, roomId);
        if (_users.TryGetValue(roomId, out var roomUsers))
        {
            roomUsers.TryRemove(Context.ConnectionId, out _);
            await Clients.Group(roomId).SendAsync("cursorLeft", Context.ConnectionId);
            await Clients.Group(roomId).SendAsync("userJoined", roomUsers.Values.ToArray());
        }
        if (_cursors.TryGetValue(roomId, out var cursors))
        {
            cursors.TryRemove(Context.ConnectionId, out _);
        }
    }
}
