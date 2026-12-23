# Marvel Marathon

A web version of `Marvel_Watch_Tracker.xlsx`. Each person creates an account and marks 180 Marvel films,
shows and specials as Not watched, In progress or Watched. Everything is saved in a SQLite database.

- Watch status is private to each account.
- Runtimes are shared: when one person adds a runtime, everyone's hours use it. Type `2.1`, `2h 6m` or `126m`.
- As in the spreadsheet, only titles marked Watched count towards watched hours.

- Production companies come from each title's Wikipedia page (December 2026).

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

This uses plain HTTP, so only do it on a network you trust.

## Put it online

The `Dockerfile` runs the app on any host that supports containers **and a persistent disk**. The disk must be
mounted at `/data`; without it, all accounts and progress are erased on every restart or update. Run one
instance only, because the database is a single file.

On [Railway](https://railway.com), for example:

1. Push this repository to GitHub.
2. In Railway, create a project from the GitHub repository. It detects the `Dockerfile`.
3. Add a volume to the service with the mount path `/data`.
4. In the service's networking settings, generate a public domain. It comes with HTTPS.

Anyone who has the address can create an account and edit the shared runtimes.

Firebase Hosting only serves static files, so it can't run this app. Google Cloud Run can run the container, but
its storage isn't safe for a SQLite file; using Firebase would mean moving the data to a Google database first.

## Your data

Accounts and progress live in the `data` folder, which git ignores. To back up, stop the app and copy the folder.
Set `DataDir` in `appsettings.json` to keep it somewhere else.

## Forgotten password

Run this on the computer hosting the app. It prints a temporary password.

```
dotnet run -- reset-password <username>
```

On a container host, open a shell in the running service and use `dotnet MarvelMarathon.dll reset-password <username>`.

## Add titles

Add a line to `catalog.json`, including its `companies` list, and restart. Existing progress is kept. Changing a listed title's name, year or
collection creates a new entry instead of renaming the old one, and removing a line does not delete the title.
