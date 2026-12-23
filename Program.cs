using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;

var builder = WebApplication.CreateBuilder(args);

var dataDir = Path.GetFullPath(builder.Configuration["DataDir"] ?? "data", builder.Environment.ContentRootPath);
Directory.CreateDirectory(dataDir);
var db = new Database(Path.Combine(dataDir, "marathon.db"));
db.Initialize(Path.Combine(builder.Environment.ContentRootPath, "catalog.json"));
var hasher = new PasswordHasher<string>();

// Create the admin account on first start. Its password can then be changed from the admin page.
var adminName = builder.Configuration["Admin:Username"] ?? "admin";
var adminPassword = builder.Configuration["Admin:Password"] ?? "admin";
if (!db.HasAdmin() && db.CreateUser(adminName, hasher.HashPassword(adminName, adminPassword), isAdmin: true) is null)
    Console.Error.WriteLine($"No admin account was created: '{adminName}' is already a normal user. Set Admin:Username to another name.");

// Admin command: dotnet run -- reset-password <username>
if (args is ["reset-password", var target])
{
    if (db.FindUser(target) is not { } found)
    {
        Console.Error.WriteLine($"No user named '{target}'.");
        return 1;
    }
    var temporary = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6));
    db.SetPassword(found.Id, hasher.HashPassword(found.Username, temporary));
    Console.WriteLine($"Temporary password for {found.Username}: {temporary}");
    return 0;
}

// Keep the cookie-signing keys next to the database so restarts don't sign everyone out.
builder.Services.AddDataProtection()
    .SetApplicationName("MarvelMarathon")
    .PersistKeysToFileSystem(new DirectoryInfo(Path.Combine(dataDir, "keys")));

builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme).AddCookie(options =>
{
    options.Cookie.Name = "marathon";
    options.Cookie.HttpOnly = true;
    // Lax cookies plus JSON-only request bodies protect the write endpoints from cross-site requests.
    options.Cookie.SameSite = SameSiteMode.Lax;
    options.ExpireTimeSpan = TimeSpan.FromDays(30);
    options.SlidingExpiration = true;
    options.Events.OnRedirectToLogin = context =>
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    };
    options.Events.OnRedirectToAccessDenied = context =>
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    };
    options.Events.OnValidatePrincipal = context =>
    {
        var user = db.FindUser(UserId(context.Principal!));
        if (user is null || user.Stamp != context.Principal!.FindFirstValue("stamp")) context.RejectPrincipal();
        return Task.CompletedTask;
    };
});
builder.Services.AddAuthorization();
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("credentials", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromMinutes(1) }));
});

var app = builder.Build();

app.Use((context, next) =>
{
    var headers = context.Response.Headers;
    headers.ContentSecurityPolicy = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'";
    headers.XContentTypeOptions = "nosniff";
    if (context.Request.Path.StartsWithSegments("/api")) headers.CacheControl = "no-store";
    return next();
});
app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    // Revalidate on each load so an updated app is picked up immediately.
    OnPrepareResponse = context => context.Context.Response.Headers.CacheControl = "no-cache",
});
app.UseRouting();
app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();

app.MapPost("/api/register", async (Credentials body, HttpContext http) =>
{
    var username = body.Username?.Trim() ?? "";
    if (!Regex.IsMatch(username, @"\A[A-Za-z0-9_-]{3,24}\z"))
        return Error(400, "Usernames are 3 to 24 characters: letters, numbers, hyphens and underscores.");
    if (PasswordProblem(body.Password) is { } problem) return Error(400, problem);

    var user = db.CreateUser(username, hasher.HashPassword(username, body.Password!));
    if (user is null) return Error(409, "That username is taken. Try another one.");
    await SignIn(http, user);
    return Results.Ok(new { user.Username });
}).RequireRateLimiting("credentials");

app.MapPost("/api/login", async (Credentials body, HttpContext http) =>
{
    var user = db.FindUser(body.Username?.Trim() ?? "");
    if (user is null || !PasswordMatches(user, body.Password))
        return Error(401, "Username or password is incorrect.");
    await SignIn(http, user);
    return Results.Ok(new { user.Username });
}).RequireRateLimiting("credentials");

app.MapPost("/api/logout", async (HttpContext http) =>
{
    await http.SignOutAsync();
    return Results.NoContent();
});

var api = app.MapGroup("/api").RequireAuthorization();

api.MapGet("/watchlist", (ClaimsPrincipal me) => new
{
    Username = me.Identity!.Name,
    IsAdmin = me.IsInRole("admin"),
    Titles = db.GetWatchlist(UserId(me)),
});

api.MapGet("/admin/users", (ClaimsPrincipal me) => new
{
    Users = db.GetUserSummaries(),
    UsesDefaultPassword = PasswordMatches(db.FindUser(UserId(me))!, adminPassword),
}).RequireAuthorization(policy => policy.RequireRole("admin"));

api.MapPut("/titles/{id:long}/status", (long id, StatusUpdate body, ClaimsPrincipal me) =>
{
    if (!Database.Statuses.Contains(body.Status)) return Error(400, "Unknown status.");
    return db.SetStatus(UserId(me), id, body.Status!) ? Results.NoContent() : Error(404, "Title not found.");
});

api.MapPost("/password", async (PasswordChange body, ClaimsPrincipal me, HttpContext http) =>
{
    var user = db.FindUser(UserId(me))!;
    if (!PasswordMatches(user, body.Current)) return Error(400, "Current password is incorrect.");
    if (PasswordProblem(body.New) is { } problem) return Error(400, problem);
    await SignIn(http, db.SetPassword(user.Id, hasher.HashPassword(user.Username, body.New!)));
    return Results.NoContent();
}).RequireRateLimiting("credentials");

app.Run();
return 0;

static long UserId(ClaimsPrincipal principal) => long.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

static IResult Error(int status, string message) => Results.Json(new { error = message }, statusCode: status);

static string? PasswordProblem(string? password) =>
    password is { Length: >= 8 and <= 128 } ? null : "Passwords need 8 to 128 characters.";

bool PasswordMatches(User user, string? password) =>
    password is { Length: <= 128 }
    && hasher.VerifyHashedPassword(user.Username, user.PasswordHash, password) != PasswordVerificationResult.Failed;

static Task SignIn(HttpContext http, User user)
{
    var identity = new ClaimsIdentity(
    [
        new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
        new Claim(ClaimTypes.Name, user.Username),
        new Claim("stamp", user.Stamp),
        new Claim(ClaimTypes.Role, user.IsAdmin ? "admin" : "user"),
    ], CookieAuthenticationDefaults.AuthenticationScheme);
    return http.SignInAsync(new ClaimsPrincipal(identity), new AuthenticationProperties { IsPersistent = true });
}

record Credentials(string? Username, string? Password);
record StatusUpdate(string? Status);
record PasswordChange(string? Current, string? New);
