using Microsoft.Data.SqlClient;

namespace CollaborativePlatform;

public sealed class RoomStore
{
    private readonly string _connectionString;

    public RoomStore(string connectionString)
    {
        _connectionString = connectionString;
    }

    public async Task InitializeAsync()
    {
        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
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
            """;
        await command.ExecuteNonQueryAsync();
    }

    public async Task<DocumentState> GetDocumentAsync(string roomId)
    {
        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT title, content, document_update
            FROM dbo.documents
            WHERE room_id = @roomId
            """;
        command.Parameters.AddWithValue("@roomId", roomId);

        await using var reader = await command.ExecuteReaderAsync();
        if (await reader.ReadAsync())
        {
            return new DocumentState(
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.GetString(0),
                reader.GetString(1));
        }

        return new DocumentState(null, roomId, "");
    }

    public async Task SaveDocumentAsync(
        string roomId,
        string title,
        string content,
        string? documentUpdate)
    {
        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            MERGE dbo.documents WITH (HOLDLOCK) AS target
            USING (SELECT @roomId AS room_id, @title AS title, @content AS content, @documentUpdate AS document_update) AS source
            ON target.room_id = source.room_id
            WHEN MATCHED THEN UPDATE SET
                title = source.title,
                content = source.content,
                document_update = source.document_update,
                updated_at = SYSUTCDATETIME()
            WHEN NOT MATCHED THEN
                INSERT (room_id, title, content, document_update)
                VALUES (source.room_id, source.title, source.content, source.document_update);
            """;
        command.Parameters.AddWithValue("@roomId", roomId);
        command.Parameters.AddWithValue("@title", title);
        command.Parameters.AddWithValue("@content", content);
        command.Parameters.AddWithValue("@documentUpdate", documentUpdate is null ? DBNull.Value : documentUpdate);
        await command.ExecuteNonQueryAsync();
    }

    public async Task<IReadOnlyList<ChatMessage>> GetMessagesAsync(string roomId)
    {
        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT TOP (100) id, user_name, text, created_at
            FROM dbo.messages
            WHERE room_id = @roomId
            ORDER BY id DESC
            """;
        command.Parameters.AddWithValue("@roomId", roomId);

        var messages = new List<ChatMessage>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            messages.Add(new ChatMessage(
                reader.GetInt64(0),
                reader.GetString(1),
                reader.GetString(2),
                reader.GetDateTime(3).ToString("O")));
        }

        messages.Reverse();
        return messages;
    }

    public async Task<ChatMessage> SaveMessageAsync(string roomId, string userName, string text)
    {
        var createdAt = DateTime.UtcNow;
        await using var connection = new SqlConnection(_connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            INSERT INTO dbo.messages(room_id, user_name, text, created_at)
            OUTPUT INSERTED.id
            VALUES (@roomId, @userName, @text, @createdAt)
            """;
        command.Parameters.AddWithValue("@roomId", roomId);
        command.Parameters.AddWithValue("@userName", userName);
        command.Parameters.AddWithValue("@text", text);
        command.Parameters.AddWithValue("@createdAt", createdAt);
        var id = (long)(await command.ExecuteScalarAsync() ?? 0L);
        return new ChatMessage(id, userName, text, createdAt.ToString("O"));
    }
}
