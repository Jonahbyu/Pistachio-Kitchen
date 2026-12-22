# 🌿 The Pistachio Kitchen

A family cookbook that installs like an app. Plain HTML, CSS and JavaScript with no build step. Firebase handles accounts and sync.

## Use it

- **Install**: open the site, then **⋯ menu → Install app** (on an iPhone or iPad this shows the Add to Home Screen steps).
- **Chapters**: a recipe files itself under a tab by its tags (Soup, Main Dish, Dessert and so on). Tap a cook's name on a recipe to see everything from them.
- **Mine, All and Friends' feed**: Mine is your own cookbook, All adds everything your friends share with you, and the feed shows only what they post. New recipes friends can see are posted unless you untick it. For an older one, open it and choose **Post to friends**.
- **Offline**: once your recipes have loaded while signed in, they open without a connection. Anything you add or change offline syncs later.
- **Cook mode**: bigger text and the screen stays on. Tap ingredients and steps to tick them off.
- **Back up recipes** saves every recipe to a file. **Import recipes** adds them back and skips exact copies. It also accepts a corrections file, which edits existing recipes in place and leaves alone any that were changed by hand.

Without an account, recipes are stored only in that browser.

## Run it locally

```bash
npx serve .
```

This uses the real Firebase project, so sign in with care.

## Deploy

GitHub Pages serves the `main` branch. **Bump `APP_VERSION` in `version.js` with every deploy.** That names the offline cache and is how an app that is already open knows to offer a refresh.

`firestore.rules` is shared with other apps in the same Firebase project. Compare it with the live rules before deploying it.
