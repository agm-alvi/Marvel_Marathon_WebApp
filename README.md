# Marvel Marathon

Track which Marvel films, shows and specials you have watched, and how many hours that adds up to.
Based on `Marvel_Watch_Tracker.xlsx`.

- **Site:** plain HTML, CSS and JavaScript in `site`, published by GitHub Pages. There is no server and no build step.
- **Titles:** `site/marvel_catalog.json`. Edit it on GitHub and the site updates within a few minutes.
- **Accounts and progress:** Firebase Authentication and Firestore. `firestore.rules` decides who can read and write what.
  **Pushing to GitHub does not publish it.** After changing it, paste it into the Firebase console again (step 5 below), before pushing the site.

## How it works

- Tick a title to mark it Watched, or press Start to mark it In progress.
- Shows with more than one season have a Seasons menu for ticking them one by one. Ticking the show marks every season.
- Hours count Watched titles and watched seasons. A started title's square is part yellow, by how much of it is watched,
  and part blue. If nothing is finished yet, it is drawn as halfway through the film or the first season.
- Your list is private to you and your friends. Admins can also see everyone's name, email and totals.
- Friends: search by name or exact email and send a request. Once it is accepted, you can both compare lists.
- The bell shows friend requests and what friends have finished since you became friends. It only updates while the site
  is open; nothing is sent by email or to phones.
- Show lengths are estimates: episodes times typical episode length.
- Announced titles are not out yet. They can't be marked and don't count towards totals.
- Lengths, companies, seasons and release dates come mostly from Wikipedia (December 2026).

## Set up

**In the [Firebase console](https://console.firebase.google.com)** (the free Spark plan is enough):

1. Create a project. Google Analytics is not needed.
2. Authentication: get started, then turn on **Google** and **Email/Password** as sign-in methods.
3. Authentication > Settings > Authorized domains: add `agm-alvi.github.io`.
4. Firestore Database: create a database in **production mode**, Standard edition.
5. Firestore Database > Rules: replace everything with the contents of `firestore.rules` and publish.
6. Project settings > General > Your apps: add a **Web app** and copy its `firebaseConfig` values into
   `site/firebase-config.js`. They are safe to publish.

**On GitHub:** Settings > Pages > Source: choose **GitHub Actions**. Every push to `main` then publishes the site to
https://agm-alvi.github.io/Marvel_Marathon_WebApp/.

## Make someone an admin

1. They log in to the site once.
2. In the Firebase console, open Authentication > Users and copy their **User UID**.
3. In Firestore, create a collection called `admins` with a document whose ID is that UID. Add any field, such as `admin: true`.

They see **All users** in the menu under their name after refreshing the site. To undo it, delete the document.

## Update the catalog

Every title needs a unique `id`. Progress is stored under it, so **never change the `id` of a title that is already out**.
Everything else can be edited freely. The publish step checks the file and stops if something is missing.

- **New season:** change the show's `seasons` and `minutes`, the total length of all episodes, and add the season's
  length to `seasonMinutes`. These must add up to `minutes`. Shows with one season don't need `seasonMinutes`.
  Anyone who had marked the whole show Watched keeps it as Watched, including the new season.
- **Announced title comes out:** change its `collection`, for example to `MCU Movies`, and replace `release` with `year`
  and `minutes`.
- **New announcement:** add a line with `"collection": "Announced"`. `release` can be `"2027"`, `"2027-10"`, `"2027-12-17"`
  or left out.

## Run it on your computer

Serve the `site` folder with any static web server and open it at `http://localhost`. Opening `index.html` directly does
not work. Google login also needs `localhost` in Firebase's authorized domains.
