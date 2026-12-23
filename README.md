# Marvel Marathon

A web version of `Marvel_Watch_Tracker.xlsx`. Each person creates an account and marks 180 Marvel films,
shows and specials as Not watched, In progress or Watched. Everything is saved in a SQLite database.

- Watch status is private to each account.
- Runtimes are shared: when one person adds a runtime, everyone's hours use it. Type `2.1`, `2h 6m` or `126m`.
- As in the spreadsheet, only titles marked Watched count towards watched hours.

## Run it

Requires the [.NET 10 SDK](https://dotnet.microsoft.com/download).

```
dotnet run
```

Open http://localhost:5080. Only this computer can reach it by default. To let other people on your
network use it, run the command below and give them `http://<your computer's IP address>:5080`.
Windows may ask you to allow it through the firewall.

```
dotnet run -- --urls http://0.0.0.0:5080
```

This uses plain HTTP, so only do it on a network you trust. To put the app on the internet, host it behind
HTTPS on a server with a persistent disk. Anyone who can open the site can create an account. If it sits
behind a reverse proxy, also set `ASPNETCORE_FORWARDEDHEADERS_ENABLED=true`.

## Your data

Accounts and progress live in the `data` folder, which git ignores. To back up, stop the app and copy the folder.
Set `DataDir` in `appsettings.json` to keep it somewhere else.

## Forgotten password

Run this on the computer hosting the app. It prints a temporary password.

```
dotnet run -- reset-password <username>
```

## Add titles

Add a line to `catalog.json` and restart. Existing progress is kept. Changing a listed title's name, year or
collection creates a new entry instead of renaming the old one, and removing a line does not delete the title.
