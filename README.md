# Marvel Marathon

A web version of `Marvel_Watch_Tracker.xlsx`. Each person creates an account and marks Marvel films, shows
and specials as Not watched, In progress or Watched. Everything is saved in a SQLite database.

- Watch status is private to each account, except that the admin can see everyone's totals.
- Marking a title Watched adds its duration to your total watch time. Show durations are estimates: episodes times
  typical episode length.
- Durations are fixed. Only the person running the app can change them, in `catalog.json`.
- Titles can be sorted by year, name or length within each category. The choice is remembered on that device.
- Tick a title to mark it Watched, or press Start to mark it In progress. Every change can be undone for a few seconds.
- Up next suggests what you have started, then the next titles you have not watched in the selected category.
- As in the spreadsheet, only titles marked Watched count towards watched hours.
- The Announced category lists titles that are not out yet, with their release dates. They can't be marked and don't
  count towards totals.
- Shows list how many seasons are out.
- Durations, production companies, seasons and release dates come mostly from Wikipedia (December 2026).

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

Anyone who has the address can create an account.

Firebase Hosting only serves static files, so it can't run this app. Google Cloud Run can run the container, but
its storage isn't safe for a SQLite file; using Firebase would mean moving the data to a Google database first.

## Admin page

Log in as `admin` with the password `admin` to see every user with their watched titles and hours per category.
The account is created on first start from the `Admin` section of `appsettings.json`.

**Change the password before putting the app online.** The starting password is public in this repository. Log in as
admin and choose Change password. The new one is kept, and `appsettings.json` is not used again.

## Your data

Accounts and progress live in the `data` folder, which git ignores. To back up, stop the app and copy the folder.
Set `DataDir` in `appsettings.json` to keep it somewhere else.

## Forgotten password

Run this on the computer hosting the app. It prints a temporary password.

```
dotnet run -- reset-password <username>
```

On a container host, open a shell in the running service and use `dotnet MarvelMarathon.dll reset-password <username>`.

## Update the catalog

Edit `catalog.json` and restart. Nothing updates by itself, so do this when a title comes out or a show gets a new season.

- **New season:** change the show's `seasons` number and its `minutes`, the total length of all episodes.
- **Announced title comes out:** change its `collection`, for example to `MCU Movies`, and replace `release` with `year`
  and `minutes`.
- **New announcement:** add a line with `"collection": "Announced"`. `release` can be `"2027"`, `"2027-10"`, `"2027-12-17"`
  or left out.

Progress is kept. Renaming a released title, or changing its year or collection, creates a new entry instead of updating
the old one, and removing its line does not delete it. Announced titles have no such limits.
