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

test("a user can release a username claim they own", async () => {
  // This is what makes renaming possible: changeUsername() claims the new
  // name, repoints the profile, then deletes the old claim so the name goes
  // back into circulation.
  await seed(async (db) => {
    await db.collection("usernames").doc("alice").set({ uid: "alice-uid" });
  });
  await assertSucceeds(
    ownerCtx("alice-uid").collection("usernames").doc("alice").delete()
  );
});

test("a user cannot release someone else's username claim", async () => {
  // Without the isOwner check on delete, anyone could free up another user's
  // name and immediately re-claim it for themselves.
  await seed(async (db) => {
    await db.collection("usernames").doc("alice").set({ uid: "alice-uid" });
  });
  await assertFails(
    ownerCtx("bob-uid").collection("usernames").doc("alice").delete()
  );
});

test("an anonymous visitor cannot release a username claim", async () => {
  await seed(async (db) => {
    await db.collection("usernames").doc("alice").set({ uid: "alice-uid" });
  });
  await assertFails(anonCtx().collection("usernames").doc("alice").delete());
});

test("a renaming user can claim a free name while still holding their old one", async () => {
  await seed(async (db) => {
    await db.collection("usernames").doc("alice").set({ uid: "alice-uid" });
    await db.collection("users").doc("alice-uid").set({ username: "alice", email: "a@example.com" });
  });
  const db = ownerCtx("alice-uid");
  await assertSucceeds(db.collection("usernames").doc("alice2").set({ uid: "alice-uid" }));
  await assertSucceeds(db.collection("users").doc("alice-uid").set({ username: "alice2" }, { merge: true }));
  await assertSucceeds(db.collection("usernames").doc("alice").delete());
});

test("a user cannot rename onto a name someone else already holds", async () => {
  await seed(async (db) => {
    await db.collection("usernames").doc("alice").set({ uid: "alice-uid" });
    await db.collection("usernames").doc("bob").set({ uid: "bob-uid" });
  });
  await assertFails(
    ownerCtx("alice-uid").collection("usernames").doc("bob").set({ uid: "alice-uid" })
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

// ---------- profile recovery (Auth account with no users/ doc) ----------
// Covers the self-service repair in Cloud.completeProfile(): a user whose
// signup created the Auth account but never wrote users/{uid} must be able to
// finish setup themselves, without admin access and without a new account.

test("user with no profile doc can create their own profile and username claim", async () => {
  const db = ownerCtx("alice");
  await assertSucceeds(
    db.collection("users").doc("alice").set({
      username: "alice_c", email: "alice@example.com", createdAt: Date.now(),
    })
  );
  await assertSucceeds(
    db.collection("usernames").doc("alice_c").set({ uid: "alice" })
  );
});

test("recovering user cannot claim a username already pointing at someone else", async () => {
  await seed(async (db) => {
    await db.collection("usernames").doc("taken").set({ uid: "bob" });
  });
  await assertFails(
    ownerCtx("alice").collection("usernames").doc("taken").set({ uid: "alice" })
  );
});

test("recovering user cannot write a profile doc under another user's uid", async () => {
  await assertFails(
    ownerCtx("alice").collection("users").doc("bob").set({
      username: "impostor", email: "alice@example.com", createdAt: Date.now(),
    })
  );
});

test("recovering user cannot point a fresh username claim at another uid", async () => {
  await assertFails(
    ownerCtx("alice").collection("usernames").doc("newname").set({ uid: "bob" })
  );
});

test("a stale username claim owned by the recovering user cannot be rewritten", async () => {
  // usernames/ forbids update entirely, which is why completeProfile() reuses
  // an existing self-owned claim rather than re-setting it — this test pins
  // that constraint so the reuse branch isn't "simplified" into a blind set().
  await seed(async (db) => {
    await db.collection("usernames").doc("mine").set({ uid: "alice" });
  });
  await assertFails(
    ownerCtx("alice").collection("usernames").doc("mine").set({ uid: "alice" })
  );
});
