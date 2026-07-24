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

test("sender and recipient can read a friend request", async () => {
  await seed(async (db) => {
    await db.collection("friendRequests").doc("req1").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    });
  });
  await assertSucceeds(ownerCtx("alice").collection("friendRequests").doc("req1").get());
  await assertSucceeds(ownerCtx("bob").collection("friendRequests").doc("req1").get());
});

test("an unrelated user cannot read a friend request", async () => {
  await seed(async (db) => {
    await db.collection("friendRequests").doc("req1").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    });
  });
  await assertFails(ownerCtx("carol").collection("friendRequests").doc("req1").get());
});

test("a user can create a friend request from themselves", async () => {
  await assertSucceeds(
    ownerCtx("alice").collection("friendRequests").doc("req1").set({
      fromUid: "alice", toUid: "bob", status: "pending",
    })
  );
});

test("a user cannot create a friend request pretending to be someone else", async () => {
  await assertFails(
    ownerCtx("alice").collection("friendRequests").doc("req1").set({
      fromUid: "carol", toUid: "bob", status: "pending",
    })
  );
});

// ---------- friends subcollection ----------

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

test("either party in a friendship can write both sides of the friends subcollection", async () => {
  const alice = ownerCtx("alice");
  await assertSucceeds(
    alice.collection("users").doc("alice").collection("friends").doc("bob").set({})
  );
  await assertSucceeds(
    alice.collection("users").doc("bob").collection("friends").doc("alice").set({})
  );
});

test("an unrelated user cannot write into someone else's friends subcollection", async () => {
  await assertFails(
    ownerCtx("carol").collection("users").doc("alice").collection("friends").doc("bob").set({})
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
