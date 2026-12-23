using System.Collections.Concurrent;
using CollaborativePlatform;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Data.SqlClient;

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
        "Set DATABASE_URL or ConnectionStrings:Default to a Microsoft SQL Server connection string.");
var store = new RoomStore(configuredDatabase);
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
