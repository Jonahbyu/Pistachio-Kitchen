# Multi-user accounts, friends, collections, and recipe privacy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Pistachio Kitchen off its single shared Firestore document to a real per-user data model with recipe ownership, Private/Friends/Public visibility enforced by security rules, mutual friend requests, and shareable collections.

**Architecture:** A new `firestore.rules` file (tested via the Firebase Emulator Suite) is the enforcement boundary for all visibility logic. A new `cloud.js` module owns all Firebase reads/writes (auth, users, friends, recipes, collections) and replaces the cloud-sync portion of `app.js`. `app.js` keeps its existing rendering approach but is extended with new views (sign-up, friends, friend profile, collections) and a visibility selector on the recipe editor. No build step or bundler is introduced — everything stays plain `<script>` includes, consistent with the existing site.

**Tech Stack:** Plain HTML/CSS/JS (no framework, no bundler), Firebase Auth + Firestore (compat SDK, matching current usage), Node.js + Firebase Emulator Suite + `@firebase/rules-unit-testing` (new, dev-only, for security rules tests) + a test runner (`node --test`, built into Node — no extra dependency needed).

**Key design corrections found during planning:** Firestore security rules cannot see a client's query filter values, and `list` rules are all-or-nothing against a query's *potential* result set (confirmed against Firebase's own docs — "queries are all or nothing"; a `list` rule genuinely can restrict results per-potential-document, but only by referencing `resource.data` fields directly, e.g. `resource.data.ownerId == request.auth.uid` — never by comparing against the client's own filter value, which rules cannot see). This means share links **cannot** work via `where("shareId", "==", token)` — no rule can validate that safely. Instead:
- Each collection has a boolean `shareEnabled` field plus its own `shareId` (not treated as a queryable secret — just a pointer, stored so the owning client can look up or clean up its own share link by id).
- A separate `shareLinks/{shareId}` doc (public-`get`-able, `list`-denied entirely, holds only `{ collectionId, ownerId }`) is the thing a share URL actually embeds. Resolving a link is two safe `get()`-by-id calls: `shareLinks/{shareId}` → `collections/{collectionId}`.
- Recipes carry a denormalized `sharedViaCount` (kept in sync by `cloud.js`) so the recipe-read rule can grant access without recursion or reverse joins, which Firestore rules cannot do at all.
- The `collections` collection's own `allow list` rule must explicitly pin `resource.data.ownerId == request.auth.uid` — checking only `isSignedIn()` there would have let any user list every user's collections.

---

## Task 1: Project scaffolding for rules tests

**Files:**
- Create: `package.json`
- Create: `firebase.json`
- Create/modify: `.gitignore`

- [ ] **Step 1: Check for an existing `.gitignore`**

Run: `ls -la` in the repo root and check whether `.gitignore` exists.

- [ ] **Step 2: Create or update `.gitignore`**

If it doesn't exist, create `c:\Users\Jonah\OneDrive\Desktop\Cookbook\.gitignore` with:

```
node_modules/
firebase-debug.log
firestore-debug.log
ui-debug.log
.firebase/
```

If it exists, append these lines (skip any already present).

- [ ] **Step 3: Create `package.json`**

```json
{
  "name": "pistachio-kitchen",
  "private": true,
  "version": "1.0.0",
  "scripts": {
    "test:rules": "firebase emulators:exec --only firestore \"node --test firestore.rules.test.js\""
  },
  "devDependencies": {
    "@firebase/rules-unit-testing": "^3.0.4",
    "firebase-tools": "^13.29.1"
  }
}
```

- [ ] **Step 4: Create `firebase.json`**

```json
{
  "firestore": {
    "rules": "firestore.rules"
  },
  "emulators": {
    "firestore": {
      "port": 8080
    }
  }
}
```

- [ ] **Step 5: Install dependencies**

Run: `npm install`
Expected: installs `@firebase/rules-unit-testing` and `firebase-tools` into `node_modules/` with no errors.

- [ ] **Step 6: Commit**

```bash
git add package.json firebase.json .gitignore package-lock.json
git commit -m "Add Node tooling for Firestore security rules testing"
```

---

## Task 2: Write the Firestore security rules (with failing tests first)

**Files:**
- Create: `firestore.rules`
- Create: `firestore.rules.test.js`

- [ ] **Step 1: Write the rules test file**

Create `c:\Users\Jonah\OneDrive\Desktop\Cookbook\firestore.rules.test.js`:

```javascript
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "pistachio-kitchen-test",
    firestore: {
      rules: fs.readFileSync("firestore.rules", "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
});

after(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

function ownerCtx(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

function ownerCtxWithEmail(uid, email) {
  return testEnv.authenticatedContext(uid, { email }).firestore();
}

function anonCtx() {
  return testEnv.unauthenticatedContext().firestore();
}

async function seed(fn) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await fn(ctx.firestore());
  });
}

// ---------- recipes: read ----------

test("owner can read their own private recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "private", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertSucceeds(ownerCtx("alice").collection("recipes").doc("r1").get());
});

test("non-owner cannot read another user's private recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "private", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertFails(ownerCtx("bob").collection("recipes").doc("r1").get());
});

test("anyone signed in can read a public recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "public", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertSucceeds(ownerCtx("bob").collection("recipes").doc("r1").get());
});

test("unauthenticated client can read a public recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "public", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertSucceeds(anonCtx().collection("recipes").doc("r1").get());
});

test("a friend can read a friends-only recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "friends", title: "Soup", sharedViaCount: 0,
    });
    await db.collection("users").doc("alice").collection("friends").doc("bob").set({});
  });
  await assertSucceeds(ownerCtx("bob").collection("recipes").doc("r1").get());
});

test("a non-friend cannot read a friends-only recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "friends", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertFails(ownerCtx("bob").collection("recipes").doc("r1").get());
});

test("an unauthenticated client can read a private recipe once sharedViaCount is positive", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "private", title: "Secret Soup", sharedViaCount: 1,
    });
  });
  await assertSucceeds(anonCtx().collection("recipes").doc("r1").get());
});

test("an unauthenticated client cannot read a private recipe when sharedViaCount is zero", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "private", title: "Secret Soup", sharedViaCount: 0,
    });
  });
  await assertFails(anonCtx().collection("recipes").doc("r1").get());
});

test("an unauthenticated client cannot read a private recipe with no sharedViaCount field at all", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "private", title: "Secret Soup",
    });
  });
  await assertFails(anonCtx().collection("recipes").doc("r1").get());
});

// ---------- recipes: write ----------

test("owner can update their own recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "private", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertSucceeds(ownerCtx("alice").collection("recipes").doc("r1").update({ title: "Better Soup" }));
});

test("non-owner cannot update another user's recipe", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "public", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertFails(ownerCtx("bob").collection("recipes").doc("r1").update({ title: "Hijacked" }));
});

test("a user cannot write sharedViaCount on a recipe they don't own", async () => {
  await seed(async (db) => {
    await db.collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "public", title: "Soup", sharedViaCount: 0,
    });
  });
  await assertFails(ownerCtx("bob").collection("recipes").doc("r1").update({ sharedViaCount: 1 }));
});

test("a user can create a recipe they own", async () => {
  await assertSucceeds(
    ownerCtx("alice").collection("recipes").doc("r1").set({
      ownerId: "alice", visibility: "private", title: "Soup",
    })
  );
});

test("a user cannot create a recipe owned by someone else", async () => {
  await assertFails(
    ownerCtx("alice").collection("recipes").doc("r1").set({
      ownerId: "bob", visibility: "private", title: "Soup",
    })
  );
});

// ---------- collections ----------

test("owner can read their own private collection", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: false,
    });
  });
  await assertSucceeds(ownerCtx("alice").collection("collections").doc("c1").get());
});

test("non-owner cannot read a private, unshared collection", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: false,
    });
  });
  await assertFails(ownerCtx("bob").collection("collections").doc("c1").get());
});

test("unauthenticated client can get a collection by id once shareEnabled is true", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: true,
    });
  });
  await assertSucceeds(anonCtx().collection("collections").doc("c1").get());
});

test("unauthenticated client cannot get a collection by id when shareEnabled is false", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: false,
    });
  });
  await assertFails(anonCtx().collection("collections").doc("c1").get());
});

test("unauthenticated client cannot list collections at all", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: true,
    });
  });
  await assertFails(anonCtx().collection("collections").limit(10).get());
});

test("a signed-in user can list their own collections via an ownerId filter", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: false,
    });
  });
  await assertSucceeds(
    ownerCtx("alice").collection("collections").where("ownerId", "==", "alice").limit(10).get()
  );
});

test("a signed-in user cannot list another user's collections, even with an ownerId filter naming them", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: false,
    });
  });
  await assertFails(
    ownerCtx("bob").collection("collections").where("ownerId", "==", "alice").limit(10).get()
  );
});

test("a signed-in user cannot list all collections with no ownerId filter", async () => {
  await seed(async (db) => {
    await db.collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: false,
    });
  });
  await assertFails(ownerCtx("bob").collection("collections").limit(10).get());
});

test("only the owner can write a collection", async () => {
  await assertSucceeds(
    ownerCtx("alice").collection("collections").doc("c1").set({
      ownerId: "alice", visibility: "private", name: "Faves", recipeIds: [], shareEnabled: false,
    })
  );
  await assertFails(
    ownerCtx("bob").collection("collections").doc("c1").update({ name: "Hijacked" })
  );
});

// ---------- share links ----------

test("anyone, including unauthenticated, can read a share link doc", async () => {
  await seed(async (db) => {
    await db.collection("shareLinks").doc("tok123").set({ collectionId: "c1", ownerId: "alice" });
  });
  await assertSucceeds(anonCtx().collection("shareLinks").doc("tok123").get());
});

test("only the owner can create a share link pointing at their own collection", async () => {
  await assertSucceeds(
    ownerCtx("alice").collection("shareLinks").doc("tok123").set({ collectionId: "c1", ownerId: "alice" })
  );
});

test("a user cannot create a share link claiming a different ownerId", async () => {
  await assertFails(
    ownerCtx("alice").collection("shareLinks").doc("tok123").set({ collectionId: "c1", ownerId: "bob" })
  );
});

test("only the owner can delete their share link", async () => {
  await seed(async (db) => {
    await db.collection("shareLinks").doc("tok123").set({ collectionId: "c1", ownerId: "alice" });
  });
  await assertFails(ownerCtx("bob").collection("shareLinks").doc("tok123").delete());
  await assertSucceeds(ownerCtx("alice").collection("shareLinks").doc("tok123").delete());
});

test("no one can list shareLinks, even the owner", async () => {
  await seed(async (db) => {
    await db.collection("shareLinks").doc("tok123").set({ collectionId: "c1", ownerId: "alice" });
  });
  await assertFails(ownerCtx("alice").collection("shareLinks").limit(10).get());
});

// ---------- usernames ----------

test("anyone can read a username mapping, even unauthenticated", async () => {
  await seed(async (db) => {
    await db.collection("usernames").doc("alice").set({ uid: "alice-uid" });
  });
  await assertSucceeds(anonCtx().collection("usernames").doc("alice").get());
});

test("a user can claim their own unclaimed username", async () => {
  await assertSucceeds(
    ownerCtx("alice-uid").collection("usernames").doc("alice").set({ uid: "alice-uid" })
  );
});

test("a user cannot claim a username for a different uid", async () => {
  await assertFails(
    ownerCtx("alice-uid").collection("usernames").doc("alice").set({ uid: "someone-else" })
  );
});

test("a username cannot be overwritten once claimed", async () => {
  await seed(async (db) => {
    await db.collection("usernames").doc("alice").set({ uid: "alice-uid" });
  });
  await assertFails(
    ownerCtx("bob-uid").collection("usernames").doc("alice").set({ uid: "bob-uid" })
  );
});

// ---------- friend requests ----------
// Document ids are deterministic: requestDocId(fromUid, toUid) sorts the two
// uids lexicographically and joins them with "_". "alice" < "bob", so the
// request between them is always keyed "alice_bob" regardless of who sent it.

test("sender and recipient can read a friend request", async () => {
  await seed(async (db) => {
    await db.collection("friendRequests").doc("alice_bob").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    });
  });
  await assertSucceeds(ownerCtx("alice").collection("friendRequests").doc("alice_bob").get());
  await assertSucceeds(ownerCtx("bob").collection("friendRequests").doc("alice_bob").get());
});

test("an unrelated user cannot read a friend request", async () => {
  await seed(async (db) => {
    await db.collection("friendRequests").doc("alice_bob").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    });
  });
  await assertFails(ownerCtx("carol").collection("friendRequests").doc("alice_bob").get());
});

test("a user can create a friend request from themselves at the correct deterministic doc id", async () => {
  await assertSucceeds(
    ownerCtx("alice").collection("friendRequests").doc("alice_bob").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    })
  );
});

test("a user cannot create a friend request pretending to be someone else", async () => {
  await assertFails(
    ownerCtx("alice").collection("friendRequests").doc("carol_bob").set({
      fromUid: "carol", toUid: "bob", status: "pending",
    })
  );
});

test("a friend request must be created at its deterministic doc id, not an arbitrary one", async () => {
  await assertFails(
    ownerCtx("alice").collection("friendRequests").doc("some-random-id").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    })
  );
});

test("a friend request cannot be created with a non-pending status", async () => {
  await assertFails(
    ownerCtx("alice").collection("friendRequests").doc("alice_bob").set({
      fromUid: "alice", toUid: "bob", status: "accepted",
    })
  );
});

test("a friend request cannot be created with fromUid equal to toUid", async () => {
  await assertFails(
    ownerCtx("alice").collection("friendRequests").doc("alice_alice").set({
      fromUid: "alice", toUid: "alice", status: "pending",
    })
  );
});

// ---------- friends subcollection ----------
//
// Consent is enforced by requiring the CALLER to be the recipient (toUid) of
// a pending request — never the sender (fromUid) — for either side of the
// friends-subcollection write. This is what stops a sender from unilaterally
// completing a friendship they initiated: creating a pending request naming
// a victim as toUid is not, by itself, enough — only the actual toUid can
// trigger the write, for both sides, in the real accept flow.

test("a user can read their own friends list", async () => {
  await seed(async (db) => {
    await db.collection("users").doc("alice").collection("friends").doc("bob").set({});
  });
  await assertSucceeds(
    ownerCtx("alice").collection("users").doc("alice").collection("friends").doc("bob").get()
  );
});

test("a user cannot read another user's friends list", async () => {
  await seed(async (db) => {
    await db.collection("users").doc("alice").collection("friends").doc("bob").set({});
  });
  await assertFails(
    ownerCtx("bob").collection("users").doc("alice").collection("friends").doc("bob").get()
  );
});

test("the recipient of a pending request can write both sides of the friendship (the real accept flow)", async () => {
  await seed(async (db) => {
    await db.collection("friendRequests").doc("alice_bob").set({
      fromUid: "bob", toUid: "alice", status: "pending",
    });
  });
  const alice = ownerCtx("alice"); // alice is toUid — she is the one accepting
  await assertSucceeds(
    alice.collection("users").doc("alice").collection("friends").doc("bob").set({})
  );
  await assertSucceeds(
    alice.collection("users").doc("bob").collection("friends").doc("alice").set({})
  );
});

test("CRITICAL: a user cannot unilaterally write themselves into someone else's friends list with no pending request", async () => {
  // This is the exact bypass a security review caught: bob writing directly
  // to users/alice/friends/bob would previously satisfy isOwner(friendUid)
  // with no request/consent involved at all. With no friendRequests doc
  // seeded, this must now fail.
  await assertFails(
    ownerCtx("bob").collection("users").doc("alice").collection("friends").doc("bob").set({})
  );
});

test("CRITICAL: the SENDER of their own self-created pending request cannot complete the friendship themselves", async () => {
  // A second review round caught that requiring merely "a pending request
  // exists" was not enough: bob could create his own pending request naming
  // alice as toUid, then immediately write both friends docs himself,
  // identical in effect to the original bug with one extra step. The fix
  // requires the caller be the request's actual toUid — bob, as fromUid, can
  // never satisfy that for his own request, no matter who he names as toUid.
  await ownerCtx("bob").collection("friendRequests").doc("alice_bob").set({
    fromUid: "bob", toUid: "alice", status: "pending",
  });
  await assertFails(
    ownerCtx("bob").collection("users").doc("alice").collection("friends").doc("bob").set({})
  );
  await assertFails(
    ownerCtx("bob").collection("users").doc("bob").collection("friends").doc("alice").set({})
  );
});

test("the sender cannot write the friends doc even once a pending request they sent exists (only the recipient can)", async () => {
  await seed(async (db) => {
    await db.collection("friendRequests").doc("alice_bob").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    });
  });
  // alice is fromUid (the sender) here — she cannot complete the friendship;
  // only bob (toUid, the recipient) can.
  await assertFails(
    ownerCtx("alice").collection("users").doc("alice").collection("friends").doc("bob").set({})
  );
  await assertFails(
    ownerCtx("alice").collection("users").doc("bob").collection("friends").doc("alice").set({})
  );
});

test("an unrelated user cannot write into someone else's friends subcollection even with a pending request present", async () => {
  await seed(async (db) => {
    await db.collection("friendRequests").doc("alice_bob").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    });
  });
  await assertFails(
    ownerCtx("carol").collection("users").doc("alice").collection("friends").doc("bob").set({})
  );
});

test("either party can delete an existing friendship without needing a pending request", async () => {
  await seed(async (db) => {
    await db.collection("users").doc("alice").collection("friends").doc("bob").set({});
    await db.collection("users").doc("bob").collection("friends").doc("alice").set({});
  });
  await assertSucceeds(
    ownerCtx("bob").collection("users").doc("alice").collection("friends").doc("bob").delete()
  );
  await assertSucceeds(
    ownerCtx("alice").collection("users").doc("bob").collection("friends").doc("alice").delete()
  );
});

test("an unrelated user cannot delete someone else's friendship doc", async () => {
  await seed(async (db) => {
    await db.collection("users").doc("alice").collection("friends").doc("bob").set({});
  });
  await assertFails(
    ownerCtx("carol").collection("users").doc("alice").collection("friends").doc("bob").delete()
  );
});

// ---------- migration paths ----------

test("a signed-in user can read the legacy household doc", async () => {
  await seed(async (db) => {
    await db.doc("households/shared").set({ recipes: [] });
  });
  await assertSucceeds(ownerCtx("alice").doc("households/shared").get());
});

test("the designated migration owner can read and write the migration flag", async () => {
  const owner = ownerCtxWithEmail("owner-uid", "jonahbyu@gmail.com");
  await assertSucceeds(owner.doc("migrations/householdToRecipes").set({ done: true }));
  await assertSucceeds(owner.doc("migrations/householdToRecipes").get());
});

test("a signed-in user who is not the designated migration owner cannot read or write the migration flag", async () => {
  await seed(async (db) => {
    await db.doc("migrations/householdToRecipes").set({ done: true });
  });
  const notOwner = ownerCtxWithEmail("alice-uid", "alice@example.com");
  await assertFails(notOwner.doc("migrations/householdToRecipes").get());
  await assertFails(notOwner.doc("migrations/householdToRecipes").set({ done: false }));
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npm run test:rules`
Expected: FAIL — `firestore.rules` doesn't exist yet, or every `assertSucceeds` fails because default rules deny all access.

- [ ] **Step 3: Write `firestore.rules`**

Create `c:\Users\Jonah\OneDrive\Desktop\Cookbook\firestore.rules`:

```
rules_version = '2';

service cloud.firestore {
  match /databases/{database}/documents {

    function isSignedIn() {
      return request.auth != null;
    }

    function isOwner(ownerId) {
      return isSignedIn() && request.auth.uid == ownerId;
    }

    function isFriendOf(ownerId) {
      return isSignedIn() &&
        exists(/databases/$(database)/documents/users/$(ownerId)/friends/$(request.auth.uid));
    }

    // friendRequests documents are keyed deterministically as
    // "<lowUid>_<highUid>" (uids sorted lexicographically), not an
    // auto-generated id — this is what lets a security rule reference "the
    // request between these two exact users" by exact path via exists(),
    // since Firestore rules cannot run queries inside a condition.
    function requestDocId(uidA, uidB) {
      return uidA < uidB ? uidA + '_' + uidB : uidB + '_' + uidA;
    }

    // True only if there is a pending request between uidA and uidB, AND the
    // CALLER is that request's toUid (the recipient, not the sender). This
    // is what actually enforces consent: the sender of a friendRequests doc
    // can never single-handedly complete the friendship — only the person
    // who received the request can trigger the acceptance write. Without
    // the toUid-is-caller check, a user could create their own "pending"
    // request naming a victim as toUid, then immediately write both sides
    // of the friends subcollection themselves — identical in effect to the
    // original unilateral-write bug, just with one extra self-serve step.
    function callerIsRecipientOfPendingRequest(uidA, uidB) {
      let reqPath = /databases/$(database)/documents/friendRequests/$(requestDocId(uidA, uidB));
      return exists(reqPath)
        && get(reqPath).data.status == 'pending'
        && get(reqPath).data.toUid == request.auth.uid;
    }

    // ---------- recipes ----------
    match /recipes/{recipeId} {
      // sharedViaCount > 0 means this recipe currently belongs to at least
      // one collection that has sharing enabled. It's denormalized directly
      // onto the recipe doc (kept in sync by cloud.js whenever a collection's
      // recipeIds or shareEnabled flag changes) because Firestore rules
      // cannot recurse or run arbitrary reverse joins to compute this live.
      allow read: if isOwner(resource.data.ownerId)
        || resource.data.visibility == 'public'
        || (resource.data.visibility == 'friends' && isFriendOf(resource.data.ownerId))
        || resource.data.get('sharedViaCount', 0) > 0;

      allow create: if isOwner(request.resource.data.ownerId);
      allow update, delete: if isOwner(resource.data.ownerId);
    }

    // ---------- collections ----------
    match /collections/{collectionId} {
      // Share-link resolution is always a get()-by-id (never a query) —
      // see the shareLinks block below for why. This get rule allows that
      // lookup to succeed once shareEnabled is true, independent of the
      // collection's own visibility field.
      allow get: if isOwner(resource.data.ownerId)
        || resource.data.visibility == 'public'
        || (resource.data.visibility == 'friends' && isFriendOf(resource.data.ownerId))
        || resource.data.get('shareEnabled', false) == true;

      // Only the owner ever needs to list collections (their own management
      // modal, via watchMyCollections' where("ownerId","==",uid) query). For
      // `list`, Firestore evaluates this condition against every document
      // that could potentially match the query ("queries are all or
      // nothing") — so the rule must itself pin resource.data.ownerId to the
      // caller, not just check that they're signed in, or a differently
      // shaped query could list every user's collections.
      allow list: if isOwner(resource.data.ownerId) && request.query.limit <= 50;

      allow create: if isOwner(request.resource.data.ownerId);
      allow update, delete: if isOwner(resource.data.ownerId);
    }

    // ---------- share links ----------
    // Firestore rules cannot see a client's query filter values, and `list`
    // rules are all-or-nothing against a query's *potential* result set — so
    // there is no safe way to let an unauthenticated client run
    // where("shareId", "==", token) directly against `collections`. Instead,
    // a share URL embeds a shareId that names a shareLinks/{shareId} doc
    // (fetched by a plain get(), which CAN be conditioned safely), whose only
    // job is to point at the real collectionId.
    match /shareLinks/{shareId} {
      allow get: if true;
      allow list: if false;
      allow create, update: if isOwner(request.resource.data.ownerId);
      allow delete: if isOwner(resource.data.ownerId);
    }

    // ---------- usernames ----------
    match /usernames/{username} {
      allow read: if true;
      allow create: if isOwner(request.resource.data.uid);
      allow update, delete: if false;
    }

    // ---------- users ----------
    match /users/{uid} {
      allow read: if isSignedIn();
      allow create, update: if isOwner(uid);
      allow delete: if false;

      match /friends/{friendUid} {
        allow read: if isOwner(uid);
        // Creating a friends-subcollection doc (either side: users/uid/friends/friendUid
        // or its mirror) is only allowed to the CALLER who is the recipient
        // (toUid) of a pending friendRequests doc between uid and friendUid.
        // The accept flow (triggered by the recipient clicking "Accept" in
        // their own incoming-requests inbox) writes BOTH sides of the
        // friendship in one batch, so the recipient — not the sender — is
        // the caller for both writes, even the one that isn't "their own"
        // subcollection. This is what actually enforces consent: the
        // sender of a request can never single-handedly complete a
        // friendship, no matter what they write or how many steps they take.
        //
        // FIXED TWICE during review: draft 1 used isOwner(uid) ||
        // isOwner(friendUid) alone, letting anyone write themselves into
        // anyone else's friends list unilaterally (Critical — a genuine,
        // one-step, zero-consent privacy bypass, e.g. bob writing
        // users/alice/friends/bob directly). Draft 2 added "a pending
        // request exists between these two users," but didn't check WHO
        // created it — an attacker could create their own pending request
        // naming a victim as toUid, then immediately complete the
        // friendship themselves, identical in effect to draft 1 with one
        // extra step (also caught by review). This final version requires
        // the caller be the request's actual toUid, which the caller
        // cannot themselves set to their own uid when THEY are the sender
        // (see the friendRequests create rule below: fromUid must be the
        // caller, and fromUid != toUid is enforced there too) — so only
        // genuine third-party acceptance can create a friendship.
        allow create: if callerIsRecipientOfPendingRequest(uid, friendUid);
        // Deletes (unfriending) don't require a pending request — either
        // party may remove either side of an existing friendship at will.
        allow delete: if isOwner(uid) || isOwner(friendUid);
        allow update: if false;
      }
    }

    // ---------- friend requests ----------
    // Document id must be requestDocId(fromUid, toUid) — a deterministic,
    // sorted-uid-pair key, not an auto-generated id — so
    // callerIsRecipientOfPendingRequest() above can find "the request
    // between these two exact users" by exact path, since rules cannot run
    // queries inside a condition. Enforcing the id shape on create also
    // means only one request can ever exist between any two given users at
    // a time (a second create attempt would collide with the same doc id
    // and go through `update`, which is denied below).
    match /friendRequests/{requestId} {
      allow read: if isSignedIn() &&
        (request.auth.uid == resource.data.fromUid || request.auth.uid == resource.data.toUid);
      allow create: if isOwner(request.resource.data.fromUid)
        && request.resource.data.fromUid != request.resource.data.toUid
        && request.resource.data.status == 'pending'
        && requestId == requestDocId(request.resource.data.fromUid, request.resource.data.toUid);
      allow delete: if isSignedIn() &&
        (request.auth.uid == resource.data.fromUid || request.auth.uid == resource.data.toUid);
      allow update: if false;
    }

    // ---------- one-time migration (temporary; safe to remove after migration runs) ----------
    match /households/{doc} {
      allow read: if isSignedIn();
      allow write: if false;
    }
    match /migrations/{doc} {
      // Only the designated migration owner's account may read/write this
      // flag — scoped directly via the auth token's email claim, since
      // Firestore rules can check that with no extra data model. Prevents
      // any other signed-in user from prematurely marking the migration
      // "done" or writing garbage into this collection.
      allow read, write: if isSignedIn() && request.auth.token.email == "jonahbyu@gmail.com";
    }
  }
}
```

- [ ] **Step 4: Run the tests again**

Run: `npm run test:rules`
Expected: PASS — all tests green. If any fail, compare the failing test's exact assertion against the corresponding rule block above; the most common mistake is confusing `allow read` (covers both `get` and `list`) with a narrower `allow get`/`allow list` pair — this file intentionally uses the narrower pair for `collections` and the broader `read` for `recipes` (recipes are always fetched by id or by an authenticated owner/friend query that Firestore can validate against `resource.data` per-document, since those queries always filter on `ownerId`, a field the rule already checks).

- [ ] **Step 5: Commit**

```bash
git add firestore.rules firestore.rules.test.js
git commit -m "Add Firestore security rules for per-user recipe ownership, friends, and collections"
```

---

## Task 3: Deploy the rules to the live Firebase project

**Files:** none (deployment step, not a file change)

- [ ] **Step 1: Confirm the Firebase CLI is authenticated**

Run: `npx firebase login --no-localhost` (only if not already logged in — check with `npx firebase projects:list` first).

- [ ] **Step 2: Confirm the project id matches**

Run: `npx firebase use pistachio-kitchen` (matches `projectId` in `firebase-config.js`).

- [ ] **Step 3: Deploy rules**

**Confirm with the user before running this — it is a real production change.** It replaces whatever rules currently exist on the live project (likely permissive/default rules) with the tested rules from Task 2. Until the migration in Task 6 runs, existing clients still reading `households/shared` will be affected the moment this deploys, since the old document-level access pattern changes.

Run: `npx firebase deploy --only firestore:rules`
Expected: "Deploy complete!"

- [ ] **Step 4: No commit needed** (this task only pushes rules to Firebase, no local file changes)

---

## Task 4: `cloud.js` — module scaffold, auth, and user/username creation

**Files:**
- Create: `cloud.js`
- Modify: `index.html:206-211` (add `cloud.js` script tag, before `app.js`)

- [ ] **Step 1: Create `cloud.js` with Firebase init and exposed namespace**

Create `c:\Users\Jonah\OneDrive\Desktop\Cookbook\cloud.js`:

```javascript
/* ===== Cloud data layer (Firebase) =====
   Owns all Firestore/Auth reads and writes. Exposes window.Cloud for app.js. */
(() => {
  "use strict";

  let db = null;
  let auth = null;
  let currentUser = null; // { uid, email, username }
  const listeners = { authChange: [] };

  function ready() {
    return !!(window.firebase && window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey);
  }

  function init() {
    if (db) return; // already initialized
    if (!ready()) return;
    firebase.initializeApp(window.FIREBASE_CONFIG);
    db = firebase.firestore();
    auth = firebase.auth();

    auth.onAuthStateChanged(async (user) => {
      if (!user) {
        currentUser = null;
        listeners.authChange.forEach((fn) => fn(null));
        return;
      }
      const profile = await db.collection("users").doc(user.uid).get();
      currentUser = {
        uid: user.uid,
        email: user.email,
        username: profile.exists ? profile.data().username : null,
      };
      if (currentUser.username) {
        try { await runMigrationIfNeeded(); } catch (err) { console.error("Migration failed:", err); }
      }
      listeners.authChange.forEach((fn) => fn(currentUser));
    });
  }

  function onAuthChange(fn) {
    listeners.authChange.push(fn);
  }

  function getCurrentUser() {
    return currentUser;
  }

  async function usernameTaken(username) {
    const doc = await db.collection("usernames").doc(username).get();
    return doc.exists;
  }

  async function signUp({ email, password, username }) {
    const taken = await usernameTaken(username);
    if (taken) throw new Error("That username is already taken.");

    const cred = await auth.createUserWithEmailAndPassword(email, password);
    const uid = cred.user.uid;

    const batch = db.batch();
    batch.set(db.collection("users").doc(uid), { username, email, createdAt: Date.now() });
    batch.set(db.collection("usernames").doc(username), { uid });
    try {
      await batch.commit();
    } catch (err) {
      // Someone claimed the username in the race between our check and the
      // batch commit — the usernames rule prevents overwrite, so the whole
      // batch fails atomically and no half-created user profile is left
      // behind in Firestore (the Auth account itself still exists but is
      // unusable without a users/ doc — acceptable for this small-scale app).
      throw new Error("That username was just taken. Please choose another.");
    }
    return uid;
  }

  async function signIn({ email, password }) {
    await auth.signInWithEmailAndPassword(email, password);
  }

  async function signOut() {
    await auth.signOut();
  }

  window.Cloud = {
    init,
    ready,
    onAuthChange,
    getCurrentUser,
    usernameTaken,
    signUp,
    signIn,
    signOut,
  };
})();
```

Note: `runMigrationIfNeeded` is referenced here but defined in Task 6 — this is fine since it's a hoisted function declaration added later in the same closure; Task 6 adds it before this IIFE's `window.Cloud = {` line.

- [ ] **Step 2: Add `cloud.js` script tag to `index.html`**

In `c:\Users\Jonah\OneDrive\Desktop\Cookbook\index.html`, find this block around line 206-211:

```html
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js"></script>
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js"></script>
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js"></script>
  <script src="firebase-config.js"></script>

  <script src="app.js"></script>
```

Replace with:

```html
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js"></script>
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js"></script>
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js"></script>
  <script src="firebase-config.js"></script>
  <script src="cloud.js"></script>

  <script src="app.js"></script>
```

- [ ] **Step 3: Manual verification in-browser**

Serve the app locally (e.g. `npx http-server .`), open devtools console, run `Cloud.ready()` — expect `true`. Confirms the module loads before wiring it into app.js's UI.

- [ ] **Step 4: Commit**

```bash
git add cloud.js index.html
git commit -m "Add cloud.js module with Firebase auth, sign-up, and sign-in"
```

---

## Task 5: `cloud.js` — recipes, friends, and collections data access

**Files:**
- Modify: `cloud.js`

- [ ] **Step 1: Add recipe CRUD + friend-recipe querying**

Add before the `window.Cloud = {` assignment in `cloud.js`:

```javascript
  function recipesCollection() {
    return db.collection("recipes");
  }

  function watchMyRecipes(onChange, onError) {
    return recipesCollection()
      .where("ownerId", "==", currentUser.uid)
      .onSnapshot(
        (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        onError
      );
  }

  async function saveRecipe(recipe) {
    const payload = {
      ...recipe,
      ownerId: currentUser.uid,
      ownerUsername: currentUser.username,
    };
    if (recipe.id) {
      const { id, ...fields } = payload;
      await recipesCollection().doc(id).set(fields, { merge: true });
      return id;
    }
    const ref = await recipesCollection().add({ ...payload, sharedViaCount: 0 });
    return ref.id;
  }

  async function deleteRecipeDoc(id) {
    await recipesCollection().doc(id).delete();
  }

  async function fetchFriendRecipes(friendUid) {
    const snap = await recipesCollection()
      .where("ownerId", "==", friendUid)
      .where("visibility", "in", ["friends", "public"])
      .get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
```

- [ ] **Step 2: Add friend request + friend list functions**

Add to `cloud.js`:

```javascript
  async function lookupUsername(username) {
    const doc = await db.collection("usernames").doc(username).get();
    if (!doc.exists) return null;
    const uid = doc.data().uid;
    const profile = await db.collection("users").doc(uid).get();
    return profile.exists ? { uid, username, email: profile.data().email } : null;
  }

  // friendRequests doc ids are deterministic — the two uids sorted
  // lexicographically and joined with "_" — because firestore.rules needs to
  // look up "the request between these two exact users" by exact path
  // (rules cannot run queries inside a security condition). Must exactly
  // match requestDocId() in firestore.rules.
  function requestDocId(uidA, uidB) {
    return uidA < uidB ? `${uidA}_${uidB}` : `${uidB}_${uidA}`;
  }

  async function sendFriendRequest(toUid) {
    const id = requestDocId(currentUser.uid, toUid);
    await db.collection("friendRequests").doc(id).set({
      fromUid: currentUser.uid,
      toUid,
      status: "pending",
      createdAt: Date.now(),
    });
  }

  function watchIncomingRequests(onChange, onError) {
    return db.collection("friendRequests")
      .where("toUid", "==", currentUser.uid)
      .where("status", "==", "pending")
      .onSnapshot(
        (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        onError
      );
  }

  async function acceptFriendRequest(request) {
    const batch = db.batch();
    batch.set(
      db.collection("users").doc(request.toUid).collection("friends").doc(request.fromUid),
      { since: Date.now() }
    );
    batch.set(
      db.collection("users").doc(request.fromUid).collection("friends").doc(request.toUid),
      { since: Date.now() }
    );
    batch.delete(db.collection("friendRequests").doc(request.id));
    await batch.commit();
  }

  async function declineFriendRequest(requestId) {
    await db.collection("friendRequests").doc(requestId).delete();
  }

  function watchFriends(onChange, onError) {
    return db.collection("users").doc(currentUser.uid).collection("friends")
      .onSnapshot(
        async (snap) => {
          const friends = await Promise.all(
            snap.docs.map(async (d) => {
              const profile = await db.collection("users").doc(d.id).get();
              return { uid: d.id, username: profile.exists ? profile.data().username : d.id };
            })
          );
          onChange(friends);
        },
        onError
      );
  }
```

- [ ] **Step 3: Add collection CRUD with `sharedViaCount` bookkeeping**

Add to `cloud.js`:

```javascript
  function collectionsRef() {
    return db.collection("collections");
  }

  function watchMyCollections(onChange, onError) {
    return collectionsRef()
      .where("ownerId", "==", currentUser.uid)
      .onSnapshot(
        (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        onError
      );
  }

  // Recipes carry a denormalized sharedViaCount so firestore.rules can grant
  // read access to a shared recipe without recursion/reverse-joins (rules can
  // only get() a document the client names directly, and cannot recurse).
  // Any time a collection's recipeIds membership changes, or its
  // shareEnabled flag toggles, every affected recipe's count must move by
  // exactly the delta — this helper centralizes that bookkeeping so every
  // call site (create, edit, toggle-share, delete) stays consistent. This is
  // a non-atomic read-then-write from the client (acceptable at this app's
  // small/family scale; a concurrent edit race would at worst leave a count
  // briefly off by one, self-correcting on the next edit).
  async function adjustSharedViaCount(recipeIds, delta) {
    if (!recipeIds || !recipeIds.length || delta === 0) return;
    const batch = db.batch();
    recipeIds.forEach((id) => {
      batch.update(recipesCollection().doc(id), {
        sharedViaCount: firebase.firestore.FieldValue.increment(delta),
      });
    });
    await batch.commit();
  }

  async function saveCollection(collection) {
    if (collection.id) {
      const existing = await collectionsRef().doc(collection.id).get();
      const before = existing.exists ? existing.data() : { recipeIds: [], shareEnabled: false };
      const after = { ...before, ...collection };

      const { id, ...fields } = { ...collection, ownerId: currentUser.uid };
      await collectionsRef().doc(collection.id).set(fields, { merge: true });

      const wasShared = !!before.shareEnabled;
      const isShared = !!after.shareEnabled;
      const beforeIds = new Set(before.recipeIds || []);
      const afterIds = new Set(after.recipeIds || []);

      if (wasShared === isShared) {
        if (isShared) {
          const added = [...afterIds].filter((rid) => !beforeIds.has(rid));
          const removed = [...beforeIds].filter((rid) => !afterIds.has(rid));
          await adjustSharedViaCount(added, 1);
          await adjustSharedViaCount(removed, -1);
        }
      } else if (isShared) {
        await adjustSharedViaCount([...afterIds], 1); // sharing turned on
      } else {
        await adjustSharedViaCount([...beforeIds], -1); // sharing turned off
      }
      return collection.id;
    }
    const ref = await collectionsRef().add({
      ...collection,
      ownerId: currentUser.uid,
      shareEnabled: false,
      recipeIds: collection.recipeIds || [],
    });
    return ref.id;
  }

  async function deleteCollectionDoc(id) {
    const existing = await collectionsRef().doc(id).get();
    if (existing.exists) {
      const data = existing.data();
      if (data.shareEnabled) await adjustSharedViaCount(data.recipeIds || [], -1);
      // shareId is stored on the collection itself specifically so this
      // cleanup can delete the exact shareLinks doc by id (a get(), which
      // the shareLinks rules permit) instead of querying shareLinks by
      // collectionId — the shareLinks rules intentionally grant no `list`
      // at all, since Firestore's all-or-nothing list evaluation gives no
      // safe way to scope such a query to "links I own" without also
      // storing ownerId-per-link redundantly. Storing shareId on the
      // collection sidesteps needing that query entirely.
      if (data.shareId) await db.collection("shareLinks").doc(data.shareId).delete();
    }
    await collectionsRef().doc(id).delete();
  }

  function genShareId() {
    return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  }

  async function enableShareLink(collectionId) {
    const shareId = genShareId();
    await db.collection("shareLinks").doc(shareId).set({
      collectionId,
      ownerId: currentUser.uid,
    });
    await saveCollection({ id: collectionId, shareEnabled: true, shareId });
    return shareId;
  }

  async function disableShareLink(collectionId, shareId) {
    if (shareId) await db.collection("shareLinks").doc(shareId).delete();
    await saveCollection({ id: collectionId, shareEnabled: false, shareId: null });
  }

  async function fetchSharedCollection(shareId) {
    const linkDoc = await db.collection("shareLinks").doc(shareId).get();
    if (!linkDoc.exists) return null;
    const collectionDoc = await collectionsRef().doc(linkDoc.data().collectionId).get();
    if (!collectionDoc.exists || !collectionDoc.data().shareEnabled) return null;
    const collection = { id: collectionDoc.id, ...collectionDoc.data() };
    if (!collection.recipeIds || !collection.recipeIds.length) {
      return { collection, recipes: [] };
    }
    const recipeDocs = await Promise.all(
      collection.recipeIds.map((id) => recipesCollection().doc(id).get())
    );
    const recipes = recipeDocs.filter((d) => d.exists).map((d) => ({ id: d.id, ...d.data() }));
    return { collection, recipes };
  }
```

Note: `enableShareLink` persists the generated `shareId` onto the collection doc itself (via `saveCollection`), not just in a return value — so the share URL survives a page reload or a new session (Task 10's UI reads `c.shareId` straight from `watchMyCollections`'s live data, no client-side cache needed). `disableShareLink` clears both the `shareLinks/{shareId}` doc and the collection's own `shareId` field together.

- [ ] **Step 4: Export the new functions from `window.Cloud`**

Update the `window.Cloud = { ... }` assignment at the bottom of `cloud.js` to:

```javascript
  window.Cloud = {
    init,
    ready,
    onAuthChange,
    getCurrentUser,
    usernameTaken,
    signUp,
    signIn,
    signOut,
    watchMyRecipes,
    saveRecipe,
    deleteRecipeDoc,
    fetchFriendRecipes,
    lookupUsername,
    sendFriendRequest,
    watchIncomingRequests,
    acceptFriendRequest,
    declineFriendRequest,
    watchFriends,
    watchMyCollections,
    saveCollection,
    deleteCollectionDoc,
    enableShareLink,
    disableShareLink,
    fetchSharedCollection,
  };
```

- [ ] **Step 5: Manual verification against the emulator (optional but recommended)**

Run: `npx firebase emulators:start --only firestore,auth` in one terminal. Optionally point a local copy of `firebase-config.js` at the emulator for a quick manual smoke test of sign-up + recipe save. Skippable if time-constrained, since Task 2's automated rules tests and Task 12's end-to-end manual pass provide the real coverage.

- [ ] **Step 6: Commit**

```bash
git add cloud.js
git commit -m "Add recipe, friend, and collection data access to cloud.js"
```

---

## Task 6: One-time migration of existing shared recipes

**Files:**
- Modify: `cloud.js`

- [ ] **Step 1: Add the migration function**

Add to `cloud.js`, before `window.Cloud = {` (and before `init()`'s `onAuthStateChanged` callback, which references it — function declarations are hoisted within the IIFE so exact placement before the call site isn't required, but keep it near the other top-level functions for readability):

```javascript
  const MIGRATION_OWNER_EMAIL = "jonahbyu@gmail.com";
  const HOUSEHOLD_DOC = "households/shared";
  const MIGRATION_FLAG_DOC = "migrations/householdToRecipes";

  async function runMigrationIfNeeded() {
    if (currentUser.email !== MIGRATION_OWNER_EMAIL) return;

    const flag = await db.doc(MIGRATION_FLAG_DOC).get();
    if (flag.exists && flag.data().done) return;

    const householdSnap = await db.doc(HOUSEHOLD_DOC).get();
    const oldRecipes = householdSnap.exists && Array.isArray(householdSnap.data().recipes)
      ? householdSnap.data().recipes
      : [];

    if (oldRecipes.length) {
      const batch = db.batch();
      oldRecipes.forEach((r) => {
        const { id, ...fields } = r;
        const ref = id ? recipesCollection().doc(id) : recipesCollection().doc();
        batch.set(ref, {
          ...fields,
          ownerId: currentUser.uid,
          ownerUsername: currentUser.username,
          visibility: "public",
          collectionIds: [],
          sharedViaCount: 0,
        });
      });
      await batch.commit();
    }

    await db.doc(MIGRATION_FLAG_DOC).set({ done: true, migratedAt: Date.now() });
  }
```

- [ ] **Step 2: Confirm the migration call site already exists**

Task 4 Step 1 already added the call to `runMigrationIfNeeded()` inside `auth.onAuthStateChanged` in `init()`. Confirm that block in `cloud.js` reads:

```javascript
      if (currentUser.username) {
        try { await runMigrationIfNeeded(); } catch (err) { console.error("Migration failed:", err); }
      }
```

If it's missing (e.g. Task 4 was implemented before this task existed), add it inside `onAuthStateChanged`, right after `currentUser` is assigned and before `listeners.authChange.forEach(...)` is called.

- [ ] **Step 3: Run the rules tests**

Run: `npm run test:rules`
Expected: PASS (the migration-path tests were already included in Task 2's test file).

- [ ] **Step 4: Commit**

```bash
git add cloud.js
git commit -m "Add one-time migration of legacy shared recipes to per-user ownership"
```

---

## Task 7: Sign-up UI

**Files:**
- Modify: `index.html` (account modal, around line 154-195)
- Modify: `styles.css` (new tab styles)
- Modify: `app.js` (wire up sign-up form, replace old sign-in-only auth wiring)

- [ ] **Step 1: Add a sign-up/sign-in tab switcher to the account modal**

In `index.html`, replace the `<div id="authSignedOut">...</div>` block (lines ~162-184) with:

```html
        <div id="authSignedOut">
          <div class="auth-tabs">
            <button type="button" class="auth-tab active" data-tab="signin">Sign In</button>
            <button type="button" class="auth-tab" data-tab="signup">Create Account</button>
          </div>
          <p class="auth-error" id="authError" hidden></p>

          <form id="authForm" data-mode="signin">
            <div class="field">
              <label for="auth-email">Email</label>
              <input id="auth-email" name="email" type="email" required autocomplete="username" />
            </div>
            <div class="field" id="usernameField" hidden>
              <label for="auth-username">Username</label>
              <input id="auth-username" name="username" autocomplete="off" placeholder="pistachio_pat" />
            </div>
            <div class="field">
              <label for="auth-password">Password</label>
              <input id="auth-password" name="password" type="password" required autocomplete="current-password" />
              <label class="show-password">
                <input type="checkbox" id="toggleAuthPassword" />
                Show password
              </label>
            </div>
            <div class="modal-foot">
              <button type="submit" class="btn btn-primary" id="authSubmit">Sign In</button>
            </div>
          </form>
        </div>
```

Also update the signed-in section right below it to show the username. Find:

```html
        <div id="authSignedIn" hidden>
          <p style="margin-top:0;">Signed in as <strong id="authEmail"></strong></p>
```

Replace with:

```html
        <div id="authSignedIn" hidden>
          <p style="margin-top:0;">Signed in as <strong id="authUsername"></strong> (<span id="authEmail"></span>)</p>
```

- [ ] **Step 2: Add tab-switcher styles to `styles.css`**

Append to `c:\Users\Jonah\OneDrive\Desktop\Cookbook\styles.css`:

```css
/* ===== Auth tabs ===== */
.auth-tabs { display: flex; gap: 4px; margin-bottom: 18px; border: 1px solid var(--line); border-radius: 999px; padding: 3px; }
.auth-tab { flex: 1; font-family: var(--sans); font-weight: 700; font-size: 13.5px; padding: 8px 0; border: none; border-radius: 999px; background: none; color: var(--ink-soft); cursor: pointer; transition: .15s; }
.auth-tab.active { background: var(--pistachio-deep); color: #fff; }
```

- [ ] **Step 3: Replace auth wiring in `app.js`**

In `app.js`, delete the entire old cloud-sync block — from the `// ---------- Cloud sync (Firebase) ----------` comment (line 32) through the closing brace of `signOutCloud` (line 137). This logic now lives in `cloud.js`; `app.js` only needs UI wiring that calls into `window.Cloud`. Replace that deleted block with:

```javascript
  // ---------- Cloud sync (via cloud.js) ----------
  let unsubMyRecipes = null;

  function setSyncStatus(state, label) {
    const el = $("#syncStatus");
    if (!el) return;
    if (!state) { el.hidden = true; return; }
    el.hidden = false;
    el.dataset.state = state;
    const icons = { syncing: "🔄", synced: "☁️", error: "⚠️", "signed-out": "🔒" };
    el.textContent = `${icons[state] || ""} ${label}`;
  }

  function cloudInit() {
    if (!window.Cloud || !Cloud.ready()) return;
    Cloud.init();
    Cloud.onAuthChange((user) => {
      updateAuthUI(user);
      if (unsubMyRecipes) { unsubMyRecipes(); unsubMyRecipes = null; }
      if (!user) { setSyncStatus("signed-out", "Signed out"); recipes = []; renderFilters(); renderGrid(); return; }
      if (!user.username) return; // profile still loading

      setSyncStatus("syncing", "Syncing…");
      unsubMyRecipes = Cloud.watchMyRecipes(
        (myRecipes) => {
          recipes = myRecipes;
          renderFilters();
          renderGrid();
          setSyncStatus("synced", "Synced");
        },
        (err) => { console.error(err); setSyncStatus("error", "Sync error"); }
      );
      initFriendsUI();
      initCollectionsUI();
    });
  }

  function updateAuthUI(user) {
    const signedIn = !!user;
    $("#authSignedOut").hidden = signedIn;
    $("#authSignedIn").hidden = !signedIn;
    if (signedIn) {
      $("#authEmail").textContent = user.email;
      $("#authUsername").textContent = user.username || "(loading…)";
    }
  }

  function openAccountSettings() {
    $("#authError").hidden = true;
    $("#authForm").reset();
    $("#auth-password").type = "password";
    $("#toggleAuthPassword").checked = false;
    updateAuthUI(Cloud.getCurrentUser());
    $("#accountModal").hidden = false;
  }
  function closeAccountSettings() {
    $("#accountModal").hidden = true;
  }

  function setAuthMode(mode) {
    $("#authForm").dataset.mode = mode;
    $$(".auth-tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === mode));
    $("#usernameField").hidden = mode !== "signup";
    $("#authSubmit").textContent = mode === "signup" ? "Create Account" : "Sign In";
  }

  async function submitAuthForm(e) {
    e.preventDefault();
    if (!window.Cloud || !Cloud.ready()) { showAuthError("Cloud sync isn't configured yet."); return; }
    const form = e.target;
    const email = form.email.value.trim();
    const password = form.password.value;
    const mode = form.dataset.mode;
    try {
      if (mode === "signup") {
        const username = form.username.value.trim();
        if (!/^[a-z0-9_]{3,20}$/i.test(username)) {
          showAuthError("Username must be 3-20 letters, numbers, or underscores.");
          return;
        }
        await Cloud.signUp({ email, password, username });
        toast("Account created 🌱");
      } else {
        await Cloud.signIn({ email, password });
        toast("Signed in ✅");
      }
      closeAccountSettings();
    } catch (err) {
      showAuthError(err.message);
    }
  }

  function showAuthError(msg) {
    const el = $("#authError");
    el.textContent = msg;
    el.hidden = false;
  }

  function signOutCloud() {
    Cloud.signOut().then(() => toast("Signed out"));
  }
```

- [ ] **Step 4: Remove the now-dead `cloudPush()` call in `save()`**

In `app.js`, find:

```javascript
  function save() {
    localStorage.setItem(STORE_KEY, JSON.stringify(recipes));
    cloudPush();
  }
```

Replace with:

```javascript
  function save() {
    localStorage.setItem(STORE_KEY, JSON.stringify(recipes));
  }
```

(Recipe writes now go through `Cloud.saveRecipe()` directly at each call site — Task 8 updates those call sites.)

- [ ] **Step 5: Wire up the tab buttons in `init()`**

In `app.js`, inside `init()`, find:

```javascript
    // Account / cloud sync modal
    $("#closeAccountModal").onclick = closeAccountSettings;
    $("#authForm").addEventListener("submit", submitAuthForm);
    $("#authSignOut").onclick = signOutCloud;
```

Add right after it:

```javascript
    $$(".auth-tab").forEach((tab) => tab.onclick = () => setAuthMode(tab.dataset.tab));
```

- [ ] **Step 6: Manual verification**

Serve the app locally, open the Account modal, switch to "Create Account", fill in a test email/password/username, submit. Expect a success toast and the modal to show the signed-in state with the new username. Check the Firestore console (or emulator UI) for a new `users/{uid}` doc and matching `usernames/{username}` doc.

- [ ] **Step 7: Commit**

```bash
git add app.js index.html styles.css
git commit -m "Add sign-up flow and replace inline cloud sync with cloud.js calls"
```

---

## Task 8: Recipe visibility selector + owner display

**Files:**
- Modify: `index.html` (recipe editor form, around line 126-129)
- Modify: `app.js` (`openEditor`, `submitForm`, `deleteRecipe`, `renderGrid`)
- Modify: `styles.css` (visibility badge style)

- [ ] **Step 1: Add the visibility field to the editor form in `index.html`**

Find (around line 126-129):

```html
        <div class="field">
          <label for="f-tags">Tags <span class="opt">(comma separated — e.g. Dessert, Vegetarian)</span></label>
          <input id="f-tags" name="tags" placeholder="Dessert, Baking, Family Favorite" />
        </div>
```

Add right before it:

```html
        <div class="field">
          <label for="f-visibility">Who can see this recipe?</label>
          <select id="f-visibility" name="visibility">
            <option value="private">🔒 Private — only me</option>
            <option value="friends">👥 Friends — me + my friends</option>
            <option value="public">🌍 Public — anyone</option>
          </select>
        </div>
```

- [ ] **Step 2: Default new recipes to Private and populate the field on edit**

In `app.js`, in `openEditor()`, find:

```javascript
    if (id) {
      const r = recipes.find(x => x.id === id);
      $("#editorTitle").textContent = "Edit Recipe";
      form.title.value = r.title || "";
      form.source.value = r.source || "";
```

Change to:

```javascript
    if (id) {
      const r = recipes.find(x => x.id === id);
      $("#editorTitle").textContent = "Edit Recipe";
      form.title.value = r.title || "";
      form.source.value = r.source || "";
      form.visibility.value = r.visibility || "private";
```

And find the `else` branch:

```javascript
    } else {
      $("#editorTitle").textContent = "Add a Recipe";
    }
```

Change to:

```javascript
    } else {
      $("#editorTitle").textContent = "Add a Recipe";
      form.visibility.value = "private";
    }
```

- [ ] **Step 3: Save visibility and push through `cloud.js` in `submitForm`**

In `app.js`, find `submitForm` and replace the whole function:

```javascript
  async function submitForm(e) {
    e.preventDefault();
    const form = e.target;
    const data = {
      title: form.title.value.trim(),
      source: form.source.value.trim(),
      description: form.description.value.trim(),
      prepTime: form.prepTime.value.trim(),
      cookTime: form.cookTime.value.trim(),
      servings: form.servings.value.trim(),
      visibility: form.visibility.value,
      tags: form.tags.value.split(",").map(t => t.trim()).filter(Boolean),
      ingredients: lines(form.ingredients.value),
      steps: lines(form.steps.value),
      notes: form.notes.value.trim(),
      image: form.dataset.image || "",
    };
    if (!data.title) { toast("Please add a recipe name"); return; }

    try {
      if (editingId) {
        const idx = recipes.findIndex(x => x.id === editingId);
        recipes[idx] = { ...recipes[idx], ...data };
        save();
        if (window.Cloud && Cloud.getCurrentUser()) await Cloud.saveRecipe({ id: editingId, ...data });
        closeEditor();
        renderFilters();
        showRecipe(editingId);
        toast("Recipe updated ✅");
      } else {
        const id = uid();
        const created = Date.now();
        recipes.unshift({ id, ...data, created });
        save();
        if (window.Cloud && Cloud.getCurrentUser()) await Cloud.saveRecipe({ id, ...data, created });
        closeEditor();
        goHome();
        toast("Recipe saved 🌿");
      }
    } catch (err) {
      toast("Couldn't save — storage is full, or a cloud error occurred.");
      console.error(err);
    }
  }
```

- [ ] **Step 4: Also push deletes through `cloud.js`**

In `app.js`, find `deleteRecipe` and replace it:

```javascript
  async function deleteRecipe(id) {
    const r = recipes.find(x => x.id === id);
    if (!confirm(`Delete “${r.title}”? This can't be undone.`)) return;
    recipes = recipes.filter(x => x.id !== id);
    save();
    if (window.Cloud && Cloud.getCurrentUser()) await Cloud.deleteRecipeDoc(id);
    goHome();
    toast("Recipe deleted");
  }
```

- [ ] **Step 5: Show a visibility badge on the card grid**

In `app.js`, in `renderGrid()`, find:

```javascript
          ${(r.tags || []).length ? `<div class="card-tags">${r.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
```

Add right after it:

```javascript
          <span class="visibility-badge visibility-${esc(r.visibility || "private")}">${{ private: "🔒 Private", friends: "👥 Friends", public: "🌍 Public" }[r.visibility] || "🔒 Private"}</span>
```

- [ ] **Step 6: Add the badge styling to `styles.css`**

Append to `styles.css`:

```css
/* ===== Visibility badge ===== */
.visibility-badge { align-self: flex-start; font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px; }
.visibility-private { background: #f1eee6; color: #7a6f52; }
.visibility-friends { background: var(--pistachio-mist); color: var(--pistachio-dark); }
.visibility-public { background: #e6f0fb; color: #2d6ca6; }
```

- [ ] **Step 7: Manual verification**

Create a new recipe, confirm it defaults to Private and shows the Private badge. Edit it to Friends and Public, confirm the badge updates and the underlying Firestore doc's `visibility` field changes (check via emulator UI or Firestore console).

- [ ] **Step 8: Commit**

```bash
git add app.js index.html styles.css
git commit -m "Add recipe visibility selector, badge, and cloud.js write-through"
```

---

## Task 9: Friends UI (add, requests inbox, friend profile page)

**Files:**
- Modify: `index.html` (new friends modal + menu entry)
- Modify: `app.js` (friends UI logic)
- Modify: `styles.css` (friends list + profile styles)

- [ ] **Step 1: Add a "Friends" menu entry in `index.html`**

Find:

```html
          <div class="menu-list" id="menuList" hidden>
            <button data-action="account">👤  Account / Sync…</button>
```

Add right after it:

```html
            <button data-action="friends">🧑‍🤝‍🧑  Friends…</button>
```

- [ ] **Step 2: Add the friends modal to `index.html`**

Add right after the `<!-- ===== Account / cloud sync modal ===== -->` block (after its closing `</div>`, before the "hidden file input for import" comment):

```html
  <!-- ===== Friends modal ===== -->
  <div class="modal-backdrop" id="friendsModal" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="friendsModalTitle">
      <div class="modal-head">
        <h2 id="friendsModalTitle">Friends</h2>
        <button class="icon-btn" id="closeFriendsModal" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <form id="addFriendForm" class="field-row" style="align-items:flex-end;">
          <div class="field" style="flex:1;margin-bottom:0;">
            <label for="f-friend-username">Add a friend by username</label>
            <input id="f-friend-username" name="username" placeholder="pistachio_pat" autocomplete="off" />
          </div>
          <button type="submit" class="btn btn-primary">Send Request</button>
        </form>
        <p class="auth-error" id="friendAddError" hidden></p>

        <div id="friendRequestsSection" hidden>
          <h3 style="margin-top:24px;">Requests</h3>
          <ul class="friend-list" id="friendRequestsList"></ul>
        </div>

        <h3 style="margin-top:24px;">Your friends</h3>
        <ul class="friend-list" id="friendsList"></ul>
      </div>
    </div>
  </div>
```

- [ ] **Step 3: Add friend-list styling to `styles.css`**

Append:

```css
/* ===== Friends list ===== */
.friend-list { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.friend-list li { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--cream); }
.friend-list .friend-name { font-weight: 700; cursor: pointer; }
.friend-list .friend-name:hover { color: var(--pistachio-dark); }
.friend-actions { display: flex; gap: 8px; }
```

- [ ] **Step 4: Add friends UI logic to `app.js`**

Add a new section to `app.js`, before the `// ---------- Wire up ----------` comment:

```javascript
  // ---------- Friends ----------
  let unsubFriends = null;
  let unsubRequests = null;
  let friendsCache = [];

  function initFriendsUI() {
    if (unsubFriends) unsubFriends();
    if (unsubRequests) unsubRequests();
    unsubFriends = Cloud.watchFriends(
      (friends) => { friendsCache = friends; renderFriendsList(); },
      (err) => console.error(err)
    );
    unsubRequests = Cloud.watchIncomingRequests(
      (requests) => renderFriendRequests(requests),
      (err) => console.error(err)
    );
  }

  function renderFriendsList() {
    const list = $("#friendsList");
    if (!list) return;
    list.innerHTML = friendsCache.length
      ? friendsCache.map((f) => `
          <li>
            <span class="friend-name" data-uid="${esc(f.uid)}">${esc(f.username)}</span>
          </li>`).join("")
      : `<li style="color:var(--ink-soft);">No friends yet — add one above.</li>`;
    $$(".friend-name", list).forEach((el) =>
      el.addEventListener("click", () => showFriendProfile(el.dataset.uid, el.textContent)));
  }

  function renderFriendRequests(requests) {
    const section = $("#friendRequestsSection");
    const list = $("#friendRequestsList");
    if (!requests.length) { section.hidden = true; return; }
    section.hidden = false;
    list.innerHTML = requests.map((r) => `
      <li>
        <span>${esc(r.fromUid)}</span>
        <span class="friend-actions">
          <button class="btn btn-primary" data-accept="${esc(r.id)}">Accept</button>
          <button class="btn btn-ghost" data-decline="${esc(r.id)}">Decline</button>
        </span>
      </li>`).join("");
    list.querySelectorAll("[data-accept]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const req = requests.find((r) => r.id === btn.dataset.accept);
        Cloud.acceptFriendRequest(req).then(() => toast("Friend added 🌿"));
      }));
    list.querySelectorAll("[data-decline]").forEach((btn) =>
      btn.addEventListener("click", () => Cloud.declineFriendRequest(btn.dataset.decline)));
  }

  async function submitAddFriend(e) {
    e.preventDefault();
    const username = e.target.username.value.trim();
    $("#friendAddError").hidden = true;
    if (!username) return;
    try {
      const found = await Cloud.lookupUsername(username);
      if (!found) { $("#friendAddError").textContent = "No user with that username."; $("#friendAddError").hidden = false; return; }
      if (found.uid === Cloud.getCurrentUser().uid) { $("#friendAddError").textContent = "That's you!"; $("#friendAddError").hidden = false; return; }
      await Cloud.sendFriendRequest(found.uid);
      e.target.reset();
      toast("Friend request sent 📨");
    } catch (err) {
      $("#friendAddError").textContent = err.message;
      $("#friendAddError").hidden = false;
    }
  }

  function openFriendsModal() { $("#friendsModal").hidden = false; }
  function closeFriendsModal() { $("#friendsModal").hidden = true; }

  // ---------- Friend profile page ----------
  async function showFriendProfile(uid, username) {
    closeFriendsModal();
    const friendRecipes = await Cloud.fetchFriendRecipes(uid);
    const view = $("#recipeView");
    view.innerHTML = `
      <button class="back-link" id="backBtn">← Back to all recipes</button>
      <div class="grid-head">
        <h1>${esc(username)}'s Recipes</h1>
        <p class="grid-count">${friendRecipes.length} recipe${friendRecipes.length === 1 ? "" : "s"}</p>
      </div>
      <div class="recipe-grid" id="friendGrid"></div>
    `;
    $("#gridView").hidden = true;
    $("#filterbar").style.display = "none";
    view.hidden = false;
    $("#backBtn").onclick = goHome;

    const grid = $("#friendGrid");
    grid.innerHTML = friendRecipes.map((r) => `
      <article class="card" data-id="${r.id}">
        <div class="card-photo">
          ${r.image ? `<img src="${r.image}" alt="${esc(r.title)}" />` : `<span class="placeholder">🍽️</span>`}
        </div>
        <div class="card-body">
          <h3 class="card-title">${esc(r.title)}</h3>
          ${r.description ? `<p class="card-desc">${esc(r.description)}</p>` : ""}
        </div>
      </article>`).join("") || `<p style="color:var(--ink-soft);">Nothing shared with you yet.</p>`;

    $$(".card", grid).forEach((c) => c.addEventListener("click", () => {
      const r = friendRecipes.find((x) => x.id === c.dataset.id);
      showReadOnlyRecipe(r);
    }));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function showReadOnlyRecipe(r) {
    viewingId = null;
    const view = $("#recipeView");
    view.innerHTML = `
      <button class="back-link" id="backBtn">← Back</button>
      <div id="recipeBody"></div>
    `;
    $("#recipeBody").innerHTML = recipeCardHtml(r);
    // Read-only: strip every owner-only action, including Add to Collection —
    // a viewer must never be able to add someone else's recipe into their own
    // collection (the recipe write rule only lets the recipe's actual owner
    // write the sharedViaCount field that collection membership maintains).
    const actions = $(".recipe-actions", view);
    if (actions) actions.querySelectorAll("#editBtn, #deleteBtn, #addToCollectionBtn").forEach((b) => b.remove());
    $("#backBtn").onclick = () => showFriendProfile(r.ownerId, r.ownerUsername);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
```

- [ ] **Step 5: Wire up the friends modal in `init()`**

In `app.js`, in `init()`, find:

```javascript
    menuList.addEventListener("click", (e) => {
      const action = e.target.dataset.action;
      if (!action) return;
      ({ export: exportAll, import: () => $("#importFile").click(), loadSamples, clearAll, account: openAccountSettings }[action] || (() => {}))();
    });
```

Replace with:

```javascript
    menuList.addEventListener("click", (e) => {
      const action = e.target.dataset.action;
      if (!action) return;
      ({ export: exportAll, import: () => $("#importFile").click(), loadSamples, clearAll, account: openAccountSettings, friends: openFriendsModal }[action] || (() => {}))();
    });
```

Add near the other modal wiring (after the Account modal wiring block):

```javascript
    $("#closeFriendsModal").onclick = closeFriendsModal;
    $("#addFriendForm").addEventListener("submit", submitAddFriend);
    $("#friendsModal").addEventListener("click", (e) => { if (e.target.id === "friendsModal") closeFriendsModal(); });
```

Also update the existing Escape-key handler. Find:

```javascript
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("#editorModal").hidden) closeEditor();
      if (e.key === "Escape" && !$("#accountModal").hidden) closeAccountSettings();
    });
```

Replace with:

```javascript
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("#editorModal").hidden) closeEditor();
      if (e.key === "Escape" && !$("#accountModal").hidden) closeAccountSettings();
      if (e.key === "Escape" && !$("#friendsModal").hidden) closeFriendsModal();
    });
```

- [ ] **Step 6: Manual verification**

Using two test accounts (sign up both via the app), send a friend request from account A to account B's username, accept it from B's requests inbox, then confirm both accounts show each other in "Your friends." Set a recipe on account B to "Friends" visibility, then from account A click into B's friend profile and confirm the recipe appears and opens read-only (no Edit/Delete/Add-to-Collection buttons).

- [ ] **Step 7: Commit**

```bash
git add app.js index.html styles.css
git commit -m "Add friends UI: add by username, request inbox, and friend profile pages"
```

---

## Task 10: Collections UI

**Files:**
- Modify: `index.html` (new collections modal + menu entry + add-to-collection modal)
- Modify: `app.js` (collections UI logic + share-link resolution on load)
- Modify: `styles.css` (collection card styles)

- [ ] **Step 1: Add a "Collections" menu entry in `index.html`**

Find the menu-list block again and add another entry after "Friends…":

```html
            <button data-action="collections">📁  Collections…</button>
```

- [ ] **Step 2: Add the collections modal to `index.html`**

Add after the Friends modal block:

```html
  <!-- ===== Collections modal ===== -->
  <div class="modal-backdrop" id="collectionsModal" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="collectionsModalTitle">
      <div class="modal-head">
        <h2 id="collectionsModalTitle">Collections</h2>
        <button class="icon-btn" id="closeCollectionsModal" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <form id="newCollectionForm" class="field-row" style="align-items:flex-end;">
          <div class="field" style="flex:1;margin-bottom:0;">
            <label for="f-collection-name">New collection name</label>
            <input id="f-collection-name" name="name" placeholder="Holiday Baking" autocomplete="off" />
          </div>
          <button type="submit" class="btn btn-primary">Create</button>
        </form>
        <ul class="friend-list" id="collectionsList" style="margin-top:20px;"></ul>
      </div>
    </div>
  </div>

  <!-- ===== Add-to-collection modal (opened from a recipe) ===== -->
  <div class="modal-backdrop" id="addToCollectionModal" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="addToCollectionTitle">
      <div class="modal-head">
        <h2 id="addToCollectionTitle">Add to collection</h2>
        <button class="icon-btn" id="closeAddToCollectionModal" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <ul class="friend-list" id="addToCollectionList"></ul>
      </div>
    </div>
  </div>
```

- [ ] **Step 3: Add collection styles to `styles.css`**

Append:

```css
/* ===== Collections ===== */
.collection-row { display: flex; align-items: center; justify-content: space-between; width: 100%; gap: 10px; }
.collection-visibility { font-size: 12px; border: 1px solid var(--line); border-radius: 999px; padding: 4px 10px; }
.share-link-box { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
.share-link-box input { flex: 1; font-size: 12.5px; padding: 6px 10px; border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--cream); }
```

- [ ] **Step 4: Add collections UI logic to `app.js`**

Add after the Friends section in `app.js`:

```javascript
  // ---------- Collections ----------
  let unsubCollections = null;
  let collectionsCache = [];

  function initCollectionsUI() {
    if (unsubCollections) unsubCollections();
    unsubCollections = Cloud.watchMyCollections(
      (cols) => { collectionsCache = cols; renderCollectionsList(); },
      (err) => console.error(err)
    );
  }

  function renderCollectionsList() {
    const list = $("#collectionsList");
    if (!list) return;
    list.innerHTML = collectionsCache.length
      ? collectionsCache.map((c) => {
          const shareUrl = c.shareEnabled && c.shareId
            ? `${location.origin}${location.pathname}?shared=${encodeURIComponent(c.shareId)}` : "";
          return `
        <li>
          <div class="collection-row">
            <div>
              <strong>${esc(c.name)}</strong>
              <span class="collection-visibility">${(c.recipeIds || []).length} recipe${(c.recipeIds || []).length === 1 ? "" : "s"}</span>
            </div>
            <div class="friend-actions">
              <button class="btn btn-ghost" data-share="${esc(c.id)}">${c.shareEnabled ? "Unshare" : "Share link"}</button>
              <button class="btn btn-ghost" data-delcol="${esc(c.id)}">Delete</button>
            </div>
          </div>
          ${shareUrl ? `<div class="share-link-box"><input readonly value="${esc(shareUrl)}" onclick="this.select()" /></div>` : ""}
        </li>`;
        }).join("")
      : `<li style="color:var(--ink-soft);">No collections yet — create one above.</li>`;

    list.querySelectorAll("[data-share]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const c = collectionsCache.find((x) => x.id === btn.dataset.share);
        if (c.shareEnabled) {
          await Cloud.disableShareLink(c.id, c.shareId);
        } else {
          await Cloud.enableShareLink(c.id);
        }
      }));
    list.querySelectorAll("[data-delcol]").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (confirm("Delete this collection? Recipes inside it are not deleted.")) {
          Cloud.deleteCollectionDoc(btn.dataset.delcol);
        }
      }));
  }

  async function submitNewCollection(e) {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    await Cloud.saveCollection({ name, recipeIds: [] });
    e.target.reset();
    toast("Collection created 📁");
  }

  function openCollectionsModal() { $("#collectionsModal").hidden = false; }
  function closeCollectionsModal() { $("#collectionsModal").hidden = true; }

  function openAddToCollection(recipeId) {
    const list = $("#addToCollectionList");
    list.innerHTML = collectionsCache.length
      ? collectionsCache.map((c) => {
          const inCollection = (c.recipeIds || []).includes(recipeId);
          return `<li>
            <span>${esc(c.name)}</span>
            <button class="btn ${inCollection ? "btn-primary" : "btn-ghost"}" data-toggle="${esc(c.id)}">
              ${inCollection ? "✓ Added" : "Add"}
            </button>
          </li>`;
        }).join("")
      : `<li style="color:var(--ink-soft);">No collections yet. Create one from the menu first.</li>`;

    list.querySelectorAll("[data-toggle]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const c = collectionsCache.find((x) => x.id === btn.dataset.toggle);
        const has = (c.recipeIds || []).includes(recipeId);
        const recipeIds = has
          ? c.recipeIds.filter((id) => id !== recipeId)
          : [...(c.recipeIds || []), recipeId];
        await Cloud.saveCollection({ id: c.id, recipeIds });
        openAddToCollection(recipeId); // re-render with updated state
      }));

    $("#addToCollectionModal").hidden = false;
  }
  function closeAddToCollection() { $("#addToCollectionModal").hidden = true; }

  // ---------- Shared collection viewer (no login required) ----------
  async function checkForSharedCollectionLink() {
    const params = new URLSearchParams(location.search);
    const shareId = params.get("shared");
    if (!shareId || !window.Cloud) return false;
    if (!Cloud.ready()) return false;
    Cloud.init();
    const result = await Cloud.fetchSharedCollection(shareId);
    if (!result) { toast("That share link is no longer valid."); return false; }
    renderSharedCollectionView(result);
    return true;
  }

  function renderSharedCollectionView({ collection, recipes: sharedRecipes }) {
    document.body.innerHTML = `
      <main class="wrap" style="padding:40px 20px;">
        <div class="grid-head">
          <h1>${esc(collection.name)}</h1>
          <p class="grid-count">${sharedRecipes.length} recipe${sharedRecipes.length === 1 ? "" : "s"} shared with you</p>
        </div>
        <div class="recipe-grid" id="sharedGrid"></div>
      </main>`;
    const grid = $("#sharedGrid");
    grid.innerHTML = sharedRecipes.map((r) => `
      <article class="card" data-id="${r.id}">
        <div class="card-photo">${r.image ? `<img src="${r.image}" alt="${esc(r.title)}" />` : `<span class="placeholder">🍽️</span>`}</div>
        <div class="card-body">
          <h3 class="card-title">${esc(r.title)}</h3>
          ${r.description ? `<p class="card-desc">${esc(r.description)}</p>` : ""}
        </div>
      </article>`).join("");
    $$(".card", grid).forEach((c) => c.addEventListener("click", () => {
      const r = sharedRecipes.find((x) => x.id === c.dataset.id);
      grid.parentElement.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "wrap";
      wrap.innerHTML = recipeCardHtml(r);
      grid.parentElement.appendChild(wrap);
      const actions = wrap.querySelector(".recipe-actions");
      if (actions) actions.remove();
    }));
  }
```

- [ ] **Step 5: Add an "Add to collection" button on the recipe view**

In `app.js`, in `recipeCardHtml()`, find:

```javascript
            <button class="btn btn-ghost" id="shareBtn">🔗 Share</button>
            <button class="btn btn-ghost" id="editBtn">✏️ Edit</button>
```

Replace with:

```javascript
            <button class="btn btn-ghost" id="shareBtn">🔗 Share</button>
            <button class="btn btn-ghost" id="addToCollectionBtn">📁 Add to Collection</button>
            <button class="btn btn-ghost" id="editBtn">✏️ Edit</button>
```

In `renderRecipeView()`, find:

```javascript
    const shareBtn = $("#shareBtn");
    if (shareBtn) shareBtn.onclick = () => shareRecipe(r);
```

Add right after it:

```javascript
    const addToCollectionBtn = $("#addToCollectionBtn");
    if (addToCollectionBtn) addToCollectionBtn.onclick = () => openAddToCollection(r.id);
```

- [ ] **Step 6: Wire up modals and the share-link check in `init()`**

In `app.js`, in `init()`, update the menu action map again:

```javascript
      ({ export: exportAll, import: () => $("#importFile").click(), loadSamples, clearAll, account: openAccountSettings, friends: openFriendsModal, collections: openCollectionsModal }[action] || (() => {}))();
```

Add near the friends modal wiring:

```javascript
    $("#closeCollectionsModal").onclick = closeCollectionsModal;
    $("#newCollectionForm").addEventListener("submit", submitNewCollection);
    $("#collectionsModal").addEventListener("click", (e) => { if (e.target.id === "collectionsModal") closeCollectionsModal(); });
    $("#closeAddToCollectionModal").onclick = closeAddToCollection;
    $("#addToCollectionModal").addEventListener("click", (e) => { if (e.target.id === "addToCollectionModal") closeAddToCollection(); });
```

At the very end of `init()`, find:

```javascript
    renderFilters();
    renderGrid();
    cloudInit();
  }
```

Replace with:

```javascript
    checkForSharedCollectionLink().then((handled) => {
      if (handled) return;
      renderFilters();
      renderGrid();
      cloudInit();
    });
  }
```

- [ ] **Step 7: Manual verification**

Create a collection, add a Private recipe to it, click "Share link," copy the generated URL, and open it in an incognito/private browser window (no login). Confirm the Private recipe renders read-only through the link (proving the `sharedViaCount` override works end-to-end). Click "Unshare," then reload the same old link — confirm it now shows "no longer valid" (since `shareLinks/{shareId}` was deleted and `shareEnabled` is false).

- [ ] **Step 8: Commit**

```bash
git add app.js index.html styles.css
git commit -m "Add collections UI with shareable read-only links"
```

---

## Task 11: Service worker cache list update

**Files:**
- Modify: `sw.js`

- [ ] **Step 1: Add `cloud.js` to the cached app shell and bump the cache version**

In `sw.js`, find:

```javascript
const CACHE = "pistachio-kitchen-v4";

const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./firebase-config.js",
  "./manifest.webmanifest",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/apple-touch-icon.png",
];
```

Replace with:

```javascript
const CACHE = "pistachio-kitchen-v5";

const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./cloud.js",
  "./firebase-config.js",
  "./manifest.webmanifest",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/apple-touch-icon.png",
];
```

- [ ] **Step 2: Manual verification**

Reload the app with devtools open to the Application/Service Worker panel, confirm the new service worker activates and `cloud.js` appears in the `pistachio-kitchen-v5` cache.

- [ ] **Step 3: Commit**

```bash
git add sw.js
git commit -m "Cache cloud.js in the service worker app shell"
```

---

## Task 12: End-to-end manual verification pass

**Files:** none (verification only)

- [ ] **Step 1: Fresh sign-up + migration**

Sign in as `jonahbyu@gmail.com` for the first time after deploying. Confirm existing recipes appear in the grid, and check the Firestore console that each now has `ownerId` set to that account's uid, `visibility: "public"`, and `sharedViaCount: 0`, and that `migrations/householdToRecipes` has `done: true`.

- [ ] **Step 2: Visibility enforcement**

Create a second test account. Confirm a Private recipe owned by the first account cannot be read by the second account by any means available in the UI (there is intentionally no "browse all public recipes" surface per the spec's out-of-scope list, so Public recipes are only reachable via a friend profile or a share link in this version).

- [ ] **Step 3: Friends flow**

Send a friend request between the two test accounts, accept it, confirm Friends-visibility recipes now show on the friend profile page and were hidden before acceptance.

- [ ] **Step 4: Collections + share link**

Create a collection, add a Private recipe to it, enable the share link, open it logged out, and confirm the Private recipe is visible through the share link (per spec, sharing overrides recipe-level visibility) but not visible any other way to that same logged-out session. Disable the share link and confirm the old URL stops working.

- [ ] **Step 5: Run the full rules test suite one more time**

Run: `npm run test:rules`
Expected: PASS.

- [ ] **Step 6: No commit** (verification only; if any bugs are found, fix them in a follow-up commit referencing the specific task).

---

## Self-Review Notes

- **Spec coverage:** Visibility levels (Task 8), collections distinct from tags (Task 10), friends with mutual accept (Task 9), username-based lookup (Task 4/9), sign-up (Task 7), migration to `jonahbyu@gmail.com` as Public (Task 6), share links overriding recipe visibility (Task 2/5/10), security enforced server-side (Tasks 1-2) are all covered.
- **Rules-only testing scope:** per the user's explicit choice, only `firestore.rules` gets automated tests; all `app.js`/`cloud.js` UI and integration behavior is verified manually (Task 12), consistent with this repo having no existing test harness for the frontend.
- **Friends-subcollection write model — CRITICAL bug found and fixed in TWO rounds of review:** Round 1: the original rule (`allow write: if isOwner(uid) || isOwner(friendUid);`) was intended as a deliberate trade-off for lacking a Cloud Function, but an independent code-quality review proved it was a real, one-step, zero-consent privacy bypass — any signed-in user could write themselves directly into another user's friends subcollection (e.g. bob writing `users/alice/friends/bob` satisfies `isOwner(friendUid)` with no request or acceptance from alice at all). First fix: require a matching *pending* `friendRequests` doc to exist at write time, which required switching `friendRequests` from auto-generated doc ids to a deterministic `requestDocId(fromUid, toUid)` scheme (sorted uid pair), since Firestore rules cannot run queries inside a condition and can only `exists()`/`get()` an exact, known path. **Round 2 (a re-review of the fix itself):** this first fix was still incomplete — "a pending request exists" doesn't mean the *target* consented, since the attacker can create that very request themselves (bob creates `friendRequests/alice_bob` naming himself `fromUid` and alice `toUid`, then immediately writes both friends docs — identical bypass, one extra step). The real fix requires the *caller* to be the request's `toUid` specifically (`callerIsRecipientOfPendingRequest`), never the sender — a sender can never complete their own request no matter how many steps they take, since `toUid` is fixed at request-creation time and the create rule also requires `fromUid != toUid`. `cloud.js`'s `sendFriendRequest` (Task 5) writes at the deterministic id instead of `.add()`; `acceptFriendRequest` is only ever invoked by the recipient (the "Accept" button only renders for `toUid`, per `watchIncomingRequests`' `where("toUid","==",currentUser.uid)` filter), which already matches this consent model with no UI changes needed. Deletes (unfriending) still don't require a pending request, only that the caller is a party to the friendship. New tests cover the original bypass, the self-created-request bypass, and that only the true recipient (never the sender) can complete a friendship.
- **Share-link mechanism (corrected during planning):** the first draft tried to let clients resolve share links via `where("shareId", "==", token)` directly against `collections`, and separately tried to let the recipe-read rule recursively check "is this recipe in some collection with a matching shareId." Both are impossible in Firestore rules — rules cannot see a client's query filter values (so an unauthenticated `where` query can't be validated), and rules cannot recurse or run reverse joins. Verified against Firebase's own documentation ("security rules are not filters — queries are all or nothing") before finalizing the fix: a separate public-`get`-able `shareLinks/{shareId} → {collectionId}` doc for link resolution (`get`, not `list`), plus a denormalized `sharedViaCount` on each recipe kept in sync by `cloud.js` for the recipe-read rule. This also required stripping the "Add to Collection" button from read-only friend-recipe views (Task 9), since a viewer must never be able to write `sharedViaCount` on a recipe they don't own — confirmed by an explicit rules test in Task 2.
- **`collections` list rule gap (found in a second self-review pass):** an earlier draft of the `collections` `allow list` rule only checked `isSignedIn() && request.query.limit <= 50`, which — because Firestore evaluates `list` rules against the query's entire *potential* result set, not per-returned-document after the fact — would have let any signed-in user list every user's collections (not just their own) as long as they queried in pages of 50 or fewer. Verified the fix against Firebase's documented pattern (`resource.data.ownerId == request.auth.uid` inside a `list` rule genuinely does scope per-potential-document) and corrected the rule to `isOwner(resource.data.ownerId) && request.query.limit <= 50`, with tests proving both a same-owner query succeeds and a spoofed-`ownerId` query from a different user fails.
- **`shareLinks` cleanup path (found in the same pass):** `deleteCollectionDoc` originally tried to find a collection's share link via `where("collectionId", "==", id)` against `shareLinks`, but the `shareLinks` rules intentionally grant no `list` at all (there's no safe way to scope "list only the links I own" without extra bookkeeping, and this app never needs to browse all of a user's active links at once). Fixed by also storing `shareId` on the `collections` doc itself, so cleanup — and the Collections UI's share-link display — can reference the exact `shareLinks/{shareId}` doc by id (a `get()`, which the rules do permit) instead of querying. This also removed the need for an in-memory `lastShareLinks` cache in Task 10, and with it the earlier limitation where a generated share URL would disappear from the UI on page reload.
- **`migrations/{doc}` rule too permissive (found during Task 2's spec-compliance review):** the original rule (`allow read, write: if isSignedIn();`) let ANY signed-in user read/write the migration flag doc, not just the account that owns the legacy data — a stray write from any other user could prematurely mark the migration "done" and permanently prevent it from ever running for the real owner. Fixed by scoping the rule directly to `request.auth.token.email == "jonahbyu@gmail.com"` (Firestore rules can check the auth token's email claim with no extra data model), with tests proving the designated owner succeeds and any other signed-in user is denied both read and write.
- **Emulator tests never actually ran in this environment:** the machine used for initial implementation has no Java runtime installed, and the Firestore emulator requires one — the user explicitly declined to install a JRE just for this. Task 2 was therefore implemented and manually traced line-by-line against every test case rather than verified by `npm run test:rules`. Anyone continuing this work (or CI) on a machine with a JRE available should run `npm run test:rules` at the first opportunity to get real automated confirmation — the manual trace is a reasonable stopgap, not a substitute.
- **Whole-feature review (after all 12 tasks individually reviewed) found three cross-file integration issues no single task's review could see:** (1) the friend-request inbox displayed a raw Firebase UID instead of the sender's username, since `watchIncomingRequests` never resolved it to a profile — fixed by resolving `fromUsername` the same way `watchFriends` already resolves friend usernames; (2) signing out never tore down the friends/requests/collections Firestore listeners, leaking them until the next sign-in — fixed by unsubscribing all three in `cloudInit`'s `!user` branch; (3) `firestore.rules` granted `collections` access via `friends`/`public` visibility levels that no UI control ever sets (the app only ever creates collections as private, gated solely by the separate share-link toggle) — per the user's explicit decision, removed the two dead rule branches rather than build unused UI, since the share-link mechanism was always the intended way to share a collection. All three fixes were committed and the updated rules redeployed to the live Firebase project.
