using System.Text.Json;
using Microsoft.Data.Sqlite;

/// <summary>Released titles have a Year. Announced ones may have a Release date instead: "2027", "2027-10" or "2027-12-17".</summary>
record CatalogEntry(string Collection, string Title, int Year, string Format, string[] Companies, int? Seasons, string? Release);
record User(long Id, string Username, string PasswordHash, string Stamp);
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
                runtime_hours REAL,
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

        AddColumnIfMissing("titles", "seasons", "INTEGER");
        AddColumnIfMissing("titles", "release", "TEXT");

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
                INSERT INTO titles (collection, title, year, format, position, seasons, release)
                VALUES ($collection, $title, $year, $format, $position, $seasons, $release)
                ON CONFLICT (collection, title, year)
                DO UPDATE SET format = excluded.format, position = excluded.position,
                              seasons = excluded.seasons, release = excluded.release
                RETURNING id
                """,
                ("$collection", entry.Collection), ("$title", entry.Title), ("$year", entry.Year),
                ("$format", entry.Format), ("$position", i),
                ("$seasons", entry.Seasons), ("$release", entry.Release));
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
            $"SELECT id, username, password_hash, stamp FROM users WHERE {where} = $value", ("$value", value));
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new User(reader.GetInt64(0), reader.GetString(1), reader.GetString(2), reader.GetString(3))
            : null;
    }

    public User? FindUser(string username) => FindUser("username", username);
    public User? FindUser(long id) => FindUser("id", id);

    /// <summary>Returns null when the username is already taken.</summary>
    public User? CreateUser(string username, string passwordHash)
    {
        var created = Execute("""
            INSERT INTO users (username, password_hash, stamp) VALUES ($username, $hash, $stamp)
            ON CONFLICT (username) DO NOTHING
            """, ("$username", username), ("$hash", passwordHash), ("$stamp", NewStamp()));
        return created == 1 ? FindUser(username) : null;
    }

    /// <summary>Changing the stamp signs the user out of every existing session.</summary>
    public User SetPassword(long userId, string passwordHash)
    {
        Execute("UPDATE users SET password_hash = $hash, stamp = $stamp WHERE id = $id",
            ("$hash", passwordHash), ("$stamp", NewStamp()), ("$id", userId));
        return FindUser(userId)!;
    }

    static string NewStamp() => Guid.NewGuid().ToString("N");

    public List<TitleRow> GetWatchlist(long userId)
    {
        using var connection = Open();
        using var command = Command(connection, """
            SELECT t.id, t.collection, t.title, t.year, t.format, t.runtime_hours,
                   CASE WHEN t.collection <> $announced THEN COALESCE(p.status, $default) END,
                   (SELECT json_group_array(c.name ORDER BY tc.position)
                    FROM title_companies tc JOIN companies c ON c.id = tc.company_id
                    WHERE tc.title_id = t.id),
                   t.seasons, t.release
            FROM titles t
            LEFT JOIN progress p ON p.title_id = t.id AND p.user_id = $user
            ORDER BY t.position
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

    /// <summary>Runtimes are facts about the title, so they are shared by all users.</summary>
    public bool SetRuntime(long titleId, double? hours) =>
        Execute("UPDATE titles SET runtime_hours = $hours WHERE id = $id AND collection <> $announced",
            ("$hours", hours), ("$id", titleId), ("$announced", Announced)) == 1;
}
