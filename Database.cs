using System.Text.Json;
using Microsoft.Data.Sqlite;

/// <summary>Released titles have a Year. Announced ones may have a Release date instead: "2027", "2027-10" or "2027-12-17".</summary>
record CatalogEntry(string Collection, string Title, int Year, string Format, string[] Companies, int? Seasons, int? Minutes,
    string? Release);
record User(long Id, string Username, string PasswordHash, string Stamp, bool IsAdmin);
record CategoryTotal(string Name, int Watched, int Count, double Hours);
record UserSummary(string Username, string Joined, string? LastActive, List<CategoryTotal> Categories);
record TitleRow(long Id, string Collection, string Title, int Year, string Format, double? Runtime, string? Status, string[] Companies,
    int? Seasons, string? Release);

/// <summary>All SQL lives here. Each call opens a pooled connection, so instances are thread-safe.</summary>
class Database(string path)
{
    /// <summary>Titles in this collection are not out yet, so they have no watch status.</summary>
    public const string Announced = "Announced";
    public const string DefaultStatus = "Not watched";
    public static readonly string[] Statuses = [DefaultStatus, "In progress", "Watched"];

    readonly string _connectionString = new SqliteConnectionStringBuilder
    {
        DataSource = path,
        ForeignKeys = true,
    }.ToString();

    SqliteConnection Open()
    {
        var connection = new SqliteConnection(_connectionString);
        connection.Open();
        return connection;
    }

    static SqliteCommand Command(SqliteConnection connection, string sql, params (string Name, object? Value)[] args)
    {
        var command = connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in args) command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return command;
    }

    int Execute(string sql, params (string, object?)[] args)
    {
        using var connection = Open();
        using var command = Command(connection, sql, args);
        return command.ExecuteNonQuery();
    }

    /// <summary>Creates tables and syncs the catalog. Released titles are only ever added or updated, so progress is never lost.</summary>
    public void Initialize(string catalogPath)
    {
        Execute("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS users (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                stamp         TEXT NOT NULL,
                created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS titles (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                collection    TEXT NOT NULL,
                title         TEXT NOT NULL,
                year          INTEGER NOT NULL,
                format        TEXT NOT NULL,
                position      INTEGER NOT NULL,
                UNIQUE (collection, title, year)
            );
            CREATE TABLE IF NOT EXISTS companies (
                id   INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE
            );
            CREATE TABLE IF NOT EXISTS title_companies (
                title_id   INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
                company_id INTEGER NOT NULL REFERENCES companies(id),
                position   INTEGER NOT NULL,
                PRIMARY KEY (title_id, company_id)
            );
            CREATE TABLE IF NOT EXISTS progress (
                user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                title_id   INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
                status     TEXT NOT NULL CHECK (status IN ('Not watched', 'In progress', 'Watched')),
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, title_id)
            );
            """);

        AddColumnIfMissing("users", "is_admin", "INTEGER NOT NULL DEFAULT 0");
        AddColumnIfMissing("titles", "seasons", "INTEGER");
        AddColumnIfMissing("titles", "release", "TEXT");
        AddColumnIfMissing("titles", "minutes", "INTEGER");

        var catalog = JsonSerializer.Deserialize<CatalogEntry[]>(File.ReadAllText(catalogPath), JsonSerializerOptions.Web)!;
        using var connection = Open();
        using var transaction = connection.BeginTransaction();
        // Nobody can have progress on announced titles, so rebuild them: they get renamed, rescheduled and released.
        using var clearAnnounced = Command(connection, "DELETE FROM titles WHERE collection = $announced", ("$announced", Announced));
        clearAnnounced.Transaction = transaction;
        clearAnnounced.ExecuteNonQuery();
        for (var i = 0; i < catalog.Length; i++)
        {
            var entry = catalog[i];
            using var command = Command(connection, """
                INSERT INTO titles (collection, title, year, format, position, seasons, minutes, release)
                VALUES ($collection, $title, $year, $format, $position, $seasons, $minutes, $release)
                ON CONFLICT (collection, title, year)
                DO UPDATE SET format = excluded.format, position = excluded.position,
                              seasons = excluded.seasons, minutes = excluded.minutes, release = excluded.release
                RETURNING id
                """,
                ("$collection", entry.Collection), ("$title", entry.Title), ("$year", entry.Year),
                ("$format", entry.Format), ("$position", i),
                ("$seasons", entry.Seasons), ("$minutes", entry.Minutes), ("$release", entry.Release));
            command.Transaction = transaction;
            SetCompanies(connection, transaction, (long)command.ExecuteScalar()!, entry.Companies);
        }
        transaction.Commit();
    }

    void AddColumnIfMissing(string table, string column, string type)
    {
        using var connection = Open();
        using var command = Command(connection, "SELECT COUNT(*) FROM pragma_table_info($table) WHERE name = $column",
            ("$table", table), ("$column", column));
        if ((long)command.ExecuteScalar()! == 0) Execute($"ALTER TABLE {table} ADD COLUMN {column} {type}");
    }

    static void SetCompanies(SqliteConnection connection, SqliteTransaction transaction, long titleId, string[] companies)
    {
        using var clear = Command(connection, "DELETE FROM title_companies WHERE title_id = $title", ("$title", titleId));
        clear.Transaction = transaction;
        clear.ExecuteNonQuery();
        for (var i = 0; i < companies.Length; i++)
        {
            using var insert = Command(connection, """
                INSERT INTO companies (name) VALUES ($name) ON CONFLICT (name) DO NOTHING;
                INSERT INTO title_companies (title_id, company_id, position)
                SELECT $title, id, $position FROM companies WHERE name = $name;
                """, ("$name", companies[i]), ("$title", titleId), ("$position", i));
            insert.Transaction = transaction;
            insert.ExecuteNonQuery();
        }
    }

    User? FindUser(string where, object value)
    {
        using var connection = Open();
        using var command = Command(connection,
            $"SELECT id, username, password_hash, stamp, is_admin FROM users WHERE {where} = $value", ("$value", value));
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new User(reader.GetInt64(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetBoolean(4))
            : null;
    }

    public User? FindUser(string username) => FindUser("username", username);
    public User? FindUser(long id) => FindUser("id", id);

    /// <summary>Returns null when the username is already taken.</summary>
    public User? CreateUser(string username, string passwordHash, bool isAdmin = false)
    {
        var created = Execute("""
            INSERT INTO users (username, password_hash, stamp, is_admin) VALUES ($username, $hash, $stamp, $admin)
            ON CONFLICT (username) DO NOTHING
            """, ("$username", username), ("$hash", passwordHash), ("$stamp", NewStamp()), ("$admin", isAdmin));
        return created == 1 ? FindUser(username) : null;
    }

    /// <summary>Changing the stamp signs the user out of every existing session.</summary>
    public User SetPassword(long userId, string passwordHash)
    {
        Execute("UPDATE users SET password_hash = $hash, stamp = $stamp WHERE id = $id",
            ("$hash", passwordHash), ("$stamp", NewStamp()), ("$id", userId));
        return FindUser(userId)!;
    }

    public bool HasAdmin()
    {
        using var connection = Open();
        using var command = Command(connection, "SELECT EXISTS (SELECT 1 FROM users WHERE is_admin = 1)");
        return (long)command.ExecuteScalar()! == 1;
    }

    /// <summary>Every non-admin user with watched titles and hours per released category, in catalog order.</summary>
    public List<UserSummary> GetUserSummaries()
    {
        using var connection = Open();
        using var command = Command(connection, """
            SELECT u.username, strftime('%Y-%m-%dT%H:%M:%SZ', u.created_at),
                   (SELECT strftime('%Y-%m-%dT%H:%M:%SZ', MAX(updated_at)) FROM progress WHERE user_id = u.id),
                   t.collection, COUNT(p.title_id), COUNT(*), COALESCE(SUM(CASE WHEN p.title_id IS NOT NULL THEN t.minutes END), 0) / 60.0
            FROM users u
            CROSS JOIN titles t
            LEFT JOIN progress p ON p.user_id = u.id AND p.title_id = t.id AND p.status = 'Watched'
            WHERE u.is_admin = 0 AND t.collection <> $announced
            GROUP BY u.id, t.collection
            ORDER BY u.id, MIN(t.position)
            """, ("$announced", Announced));
        using var reader = command.ExecuteReader();
        var users = new List<UserSummary>();
        while (reader.Read())
        {
            var username = reader.GetString(0);
            if (users.Count == 0 || users[^1].Username != username)
                users.Add(new UserSummary(username, reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2), []));
            users[^1].Categories.Add(new CategoryTotal(reader.GetString(3), reader.GetInt32(4), reader.GetInt32(5), reader.GetDouble(6)));
        }
        return users;
    }

    static string NewStamp() => Guid.NewGuid().ToString("N");

    /// <summary>Collections keep their catalog order; titles inside each are sorted by year.</summary>
    public List<TitleRow> GetWatchlist(long userId)
    {
        using var connection = Open();
        using var command = Command(connection, """
            SELECT t.id, t.collection, t.title, t.year, t.format, t.minutes / 60.0,
                   CASE WHEN t.collection <> $announced THEN COALESCE(p.status, $default) END,
                   (SELECT json_group_array(c.name ORDER BY tc.position)
                    FROM title_companies tc JOIN companies c ON c.id = tc.company_id
                    WHERE tc.title_id = t.id),
                   t.seasons, t.release
            FROM titles t
            LEFT JOIN progress p ON p.title_id = t.id AND p.user_id = $user
            ORDER BY MIN(t.position) OVER (PARTITION BY t.collection), t.year, t.position
            """, ("$user", userId), ("$default", DefaultStatus), ("$announced", Announced));
        using var reader = command.ExecuteReader();
        var rows = new List<TitleRow>();
        while (reader.Read())
        {
            rows.Add(new TitleRow(reader.GetInt64(0), reader.GetString(1), reader.GetString(2), reader.GetInt32(3),
                reader.GetString(4), reader.IsDBNull(5) ? null : reader.GetDouble(5),
                reader.IsDBNull(6) ? null : reader.GetString(6), JsonSerializer.Deserialize<string[]>(reader.GetString(7))!,
                reader.IsDBNull(8) ? null : reader.GetInt32(8), reader.IsDBNull(9) ? null : reader.GetString(9)));
        }
        return rows;
    }

    /// <summary>Returns false when the title does not exist or is not out yet.</summary>
    public bool SetStatus(long userId, long titleId, string status) => Execute("""
        INSERT INTO progress (user_id, title_id, status)
        SELECT $user, id, $status FROM titles WHERE id = $title AND collection <> $announced
        ON CONFLICT (user_id, title_id) DO UPDATE SET status = excluded.status, updated_at = CURRENT_TIMESTAMP
        """, ("$user", userId), ("$title", titleId), ("$status", status), ("$announced", Announced)) == 1;
}
