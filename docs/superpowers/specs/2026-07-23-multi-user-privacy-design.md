# Multi-user accounts, friends, collections, and recipe privacy

**Date:** 2026-07-23
**Status:** Approved

## Problem

The Pistachio Kitchen app currently has no real multi-user model. Every signed-in
user reads and writes the same shared Firestore document
(`households/shared`), so there's no concept of recipe ownership, no way to
keep a recipe private, and no way to share a curated subset of recipes with
specific people. This spec adds:

- Recipe **visibility** (Private / Friends / Public)
- **Collections**: curated, shareable groups of recipes, distinct from tags
- **Friends**: mutual, request/accept relationships that unlock "Friends"
  visibility
- Self-service **sign-up** (today only sign-in exists)

## Data model (Firestore)

Replaces the single `households/shared` document with these top-level
collections:

### `users/{uid}`
```
{ username: string, email: string, createdAt: number }
```

### `usernames/{username}`
```
{ uid: string }
```
Exists purely to enforce global username uniqueness and provide a cheap
lookup-by-id for friend search. Created atomically with `users/{uid}` at
sign-up (both writes in one batch/transaction).

### `recipes/{recipeId}`
All existing recipe fields (`title`, `source`, `description`, `image`,
`prepTime`, `cookTime`, `servings`, `tags`, `ingredients`, `steps`, `notes`,
`created`), plus:
```
{
  ownerId: string,
  ownerUsername: string,   // denormalized for display without extra reads
  visibility: "private" | "friends" | "public",
  collectionIds: string[]  // collections this recipe belongs to
}
```

### `collections/{collectionId}`
```
{
  ownerId: string,
  name: string,
  recipeIds: string[],
  visibility: "private" | "friends" | "public",
  shareEnabled: boolean   // true once a share link has been generated
}
```

### `shareLinks/{shareId}`
```
{ collectionId: string, ownerId: string }
```
The document a share URL (`?shared=<shareId>`) actually resolves. `shareId`
is a random token, distinct from the collection's own document id (kept
private/stable). Deleted when the owner disables sharing.

### `friendRequests/{requestId}`
```
{ fromUid: string, toUid: string, status: "pending", createdAt: number }
```
Deleted once accepted or declined.

### `users/{uid}/friends/{friendUid}`
Presence-only document (empty or `{ since: number }`). Created on **both**
sides atomically when a request is accepted. Its existence is what security
rules check to grant "friends" visibility.

## Security rules

A new `firestore.rules` file is added to the repo (not previously tracked)
and is the enforcement point for all of the above — visibility is a
server-side guarantee, not a UI-only filter. Rules approximate:

- **`recipes/{id}` read** allowed if:
  - `request.auth.uid == resource.data.ownerId`, OR
  - `resource.data.visibility == 'public'`, OR
  - `resource.data.visibility == 'friends'` AND
    `exists(/databases/$(db)/documents/users/$(resource.data.ownerId)/friends/$(request.auth.uid))`, OR
  - `resource.data.sharedViaCount > 0`

  The last condition is how share links override recipe-level visibility.
  Firestore rules cannot run recursion or arbitrary reverse-joins, so
  membership-in-a-shared-collection can't be computed live from
  `collectionIds` at read time — instead each recipe carries a denormalized
  `sharedViaCount` (number of collections it currently belongs to that have
  an active share link). `cloud.js` keeps this field in sync via a batched
  update whenever a collection's `recipeIds` or `shareId` changes. This is a
  non-atomic read-then-write from the client (acceptable at this app's
  small/family scale; a concurrent edit race would at worst leave a count
  briefly off by one, self-correcting on the next edit).
- **`recipes/{id}` write** allowed only if `request.auth.uid == resource.data.ownerId` (or, on create, the new doc's `ownerId` is the caller).
- **`collections/{id}` read** (as a `get`-by-id, never a `list` query) allowed
  under the same private/friends/public logic, plus: **anyone (including
  unauthenticated)** may `get` a collection doc once its `shareEnabled` flag
  is true. Firestore rules cannot see a client's query filter values and
  `list` rules are all-or-nothing against the query's potential result set —
  there is no safe way to let an unauthenticated client run
  `where("shareId", "==", token)` against `collections` directly. Instead, a
  share URL embeds a random `shareId` naming a separate
  `shareLinks/{shareId}` doc (`{ collectionId, ownerId }`, publicly
  `get`-able, holding no sensitive data) — resolving a link is two safe
  `get()`s: `shareLinks/{shareId}` → `collections/{collectionId}`.
- **`collections/{id}` write** allowed only by `ownerId`. Listing (`allow
  list`) is restricted to signed-in users querying their own collections;
  no other list pattern is used.
- **`shareLinks/{shareId}` read**: public (`get` only, `list` denied).
  **Write**: only creatable/updatable/deletable by the `ownerId` named in the
  doc.
- **`usernames/{name}` read**: public (anyone, including unauthenticated) —
  needed for sign-up availability checks and friend search. **Write**: only
  creatable once, only by the matching `users/{uid}` owner, immutable after.
- **`users/{uid}` read**: public read of `username` only is acceptable;
  simplest is to allow full doc read since it contains no sensitive fields
  beyond email (email read restricted to the owner).
- **`friendRequests/{id}`**: readable/writable by `fromUid` or `toUid` only.
- **`users/{uid}/friends/{friendUid}`**: readable only by `uid` (the owner,
  for rendering their own friends list) and writable only by the accept
  transaction (which writes both sides at once). Other users' recipe-read
  rules still check friendship via `exists()` on this path — in Firestore
  rules, `exists()`/`get()` can check a document regardless of that
  document's own read rule, so a non-friend's read of *your* recipe can
  confirm friendship without needing open read access to the subcollection
  itself.

## Auth & onboarding

- Add a **sign-up form** next to the existing sign-in form: email, password,
  username. Before submit, check `usernames/{username}` existence to give
  instant "taken" feedback; the actual create is still atomic/transactional
  server-side to close the race condition.
- Username is permanent for v1 — no rename flow.

## Friends

- **Add friend** UI: search by exact username → shows a result card with an
  "Add" button → writes a `friendRequests` doc.
- **Requests inbox**: a badge/list of incoming pending requests with
  Accept/Decline actions. Accept runs a batched write creating both
  `users/{a}/friends/{b}` and `users/{b}/friends/{a}`, then deletes the
  request doc.
- **Friend profile page**: a new view reachable from your friends list,
  showing a recipe grid scoped to `where ownerId == friendUid` filtered to
  recipes with `visibility in ["friends", "public"]`. Reuses the existing
  card-grid rendering.
- No unfriend/remove flow in this pass (explicitly out of scope).

## Recipe visibility

- The recipe editor gains a **visibility selector**: Private / Friends /
  Public. New recipes default to **Private**.
- Your own home grid (`#gridView`) always shows all of your own recipes
  regardless of visibility — visibility only governs what other users can
  see, not what you see of your own cookbook.
- Other users' recipes are only ever seen via their friend profile page or
  a shared collection link — never mixed into your own grid.

## Collections

- A new **Collections** section, separate from the tag filter bar. A
  collection is a named, curated list of recipe references (`recipeIds`)
  that a user builds explicitly (e.g. an "Add to collection…" action on a
  recipe).
- Each collection has its own visibility (Private/Friends/Public) and an
  optional **Share link** action that creates a `shareLinks/{shareId}` doc
  pointing at the collection and produces a URL like `?shared=<shareId>`.
- **Opening a share link requires no login.** The app checks for a `shared`
  query param on load and, if present, fetches that collection doc plus its
  recipes in a dedicated read-only view — bypassing normal auth.
- Sharing a collection **exposes every recipe in it** to anyone who can view
  the collection, regardless of each recipe's own individual visibility
  setting (e.g. a Private recipe added to a Public-shared collection becomes
  viewable through that collection). This is intentional: adding a recipe to
  a shared collection is treated as an explicit act of sharing it.
- A collection is not a tag — it does not appear in the tag filter bar and
  is not usable as a search/filter facet in this pass.

## Migration of existing data

On first load after this ships, a one-time migration script reads the
existing `households/shared` document's `recipes` array and writes each
recipe as an individual `recipes/{id}` document with:
- `ownerId` = the uid for `jonahbyu@gmail.com`
- `visibility` = `"public"` (matches today's de facto fully-shared behavior)

This migration runs once (guarded by a flag doc, e.g.
`migrations/householdToRecipes` with a `done: true` marker) and is not
re-triggered on subsequent loads.

## Explicitly out of scope

- Username changes/renames
- A global "browse all public recipes across all users" directory or search
- Comments, likes, ratings, or other social interactions on recipes
- Unfriend/remove-friend flow
- Collections as a filter/search facet alongside tags

## Testing considerations

- Security rules should be covered by the Firebase Emulator Suite rules
  tests (or manually verified against the deployed rules) for: owner read/
  write, friends-only read by a friend vs. non-friend, public read by an
  anonymous/unauthenticated client, and shared-collection read bypassing
  recipe-level visibility.
- Manual verification in-browser: sign up two test accounts, friend them,
  set recipes to each visibility level, confirm what each account (and a
  logged-out browser) can and cannot see.
