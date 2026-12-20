using System.Collections.Concurrent;
using CollaborativePlatform;
using Microsoft.AspNetCore.SignalR;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
        policy
            .SetIsOriginAllowed(origin =>
                origin.StartsWith("http://localhost:", StringComparison.Ordinal)
                || origin.StartsWith("http://127.0.0.1:", StringComparison.Ordinal))
            .AllowAnyHeader()
            .AllowAnyMethod()
            .AllowCredentials());
});
builder.Services.AddSignalR();

var configuredDatabase = builder.Configuration["DATABASE_URL"]
    ?? builder.Configuration.GetConnectionString("Default")
    ?? throw new InvalidOperationException(
        "Set DATABASE_URL or ConnectionStrings:Default to a PostgreSQL connection string.");
var store = new RoomStore(BuildConnectionString(configuredDatabase));
await store.InitializeAsync();
builder.Services.AddSingleton(store);
builder.Services.AddSingleton(new ConcurrentDictionary<string, ConcurrentDictionary<string, RoomUser>>());
builder.Services.AddSingleton(new ConcurrentDictionary<string, ConcurrentDictionary<string, CursorUpdatePayload>>());
builder.Services.AddSingleton(new ConcurrentDictionary<string, string>());
builder.Services.AddSingleton(new ConcurrentDictionary<string, DocumentState>());

var app = builder.Build();

app.UseCors();
app.MapHub<CollaborationHub>("/hub/collaboration");
app.MapGet("/health", () => Results.Ok(new
{
    status = "healthy",
    backend = "aspnet-core",
    framework = "net10.0"
}));
app.MapGet("/", () => Results.Redirect("/health"));

app.Run();

static string BuildConnectionString(string configuredDatabase)
{
    if (!Uri.TryCreate(configuredDatabase, UriKind.Absolute, out var uri)
        || uri.Scheme is not ("postgres" or "postgresql"))
    {
        return configuredDatabase;
    }

    var credentials = uri.UserInfo.Split(':', 2);
    var connectionString = new NpgsqlConnectionStringBuilder
    {
        Host = uri.Host,
        Port = uri.IsDefaultPort ? 5432 : uri.Port,
        Username = Uri.UnescapeDataString(credentials[0]),
        Password = credentials.Length > 1 ? Uri.UnescapeDataString(credentials[1]) : "",
        Database = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'))
    };

    foreach (var parameter in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
    {
        var parts = parameter.Split('=', 2);
        if (parts.Length == 2
            && Uri.UnescapeDataString(parts[0]).Equals("sslmode", StringComparison.OrdinalIgnoreCase))
        {
            var sslMode = Uri.UnescapeDataString(parts[1]).Replace("-", "", StringComparison.Ordinal);
            connectionString.SslMode = Enum.Parse<SslMode>(sslMode, ignoreCase: true);
        }
    }

    return connectionString.ConnectionString;
}
