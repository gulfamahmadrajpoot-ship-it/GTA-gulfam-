const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const OWNER_UID = "owner_uid_001";
const OWNER_EMAIL = "gulfamahmadrajpoot@gmail.com";
const PLAYER_A_UID = "player_a_101";
const PLAYER_B_UID = "player_b_202";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function ownerDb() {
  return testEnv.authenticatedContext(OWNER_UID, {
    email: OWNER_EMAIL,
    email_verified: true,
  }).firestore();
}

function spoofedEmailDb() {
  return testEnv.authenticatedContext(PLAYER_A_UID, {
    email: OWNER_EMAIL,
    email_verified: false,
  }).firestore();
}

function playerDb(uid = PLAYER_A_UID) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: true,
  }).firestore();
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated users cannot read or write any collection", async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauth.collection("gameConfig").doc("published").get());
  await assertFails(unauth.collection("ownerConfig").doc("meta").get());
  await assertFails(unauth.collection("players").doc(PLAYER_A_UID).get());
  await assertFails(unauth.collection("players").get());
});

test("Spoofed unverified owner email is rejected from admin actions", async () => {
  const spoofed = spoofedEmailDb();
  const past = new Date(Date.now() - 1000);
  await assertFails(
    spoofed.collection("admins").doc(PLAYER_A_UID).set({
      uid: PLAYER_A_UID,
      role: "owner",
      createdAt: past,
    })
  );
  await assertFails(
    spoofed.collection("gameConfig").doc("published").set({
      configJson: "{\"version\":1}",
      version: 1,
      updatedBy: PLAYER_A_UID,
      updatedAt: past,
      publishedAt: past,
    })
  );
  await assertFails(spoofed.collection("players").get());
});

test("Verified owner can claim admin, publish gameConfig, and create backups", async () => {
  const admin = ownerDb();
  const past = new Date(Date.now() - 2000);

  await assertSucceeds(
    admin.collection("admins").doc(OWNER_UID).set({
      uid: OWNER_UID,
      role: "owner",
      createdAt: past,
    })
  );

  await assertSucceeds(
    admin.collection("ownerConfig").doc("meta").set({
      ownerUid: OWNER_UID,
      claimed: true,
      salt: "c2FsdF92YWx1ZV8xMjM0NTY=",
      passHash: "aGFzaF92YWx1ZV8xMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ=",
      updatedBy: OWNER_UID,
      updatedAt: past,
    })
  );

  await assertSucceeds(
    admin.collection("gameConfig").doc("published").set({
      configJson: "{\"rewardMultiplier\":1.5}",
      version: 1,
      updatedBy: OWNER_UID,
      publishedAt: past,
      updatedAt: past,
    })
  );

  await assertSucceeds(
    admin.collection("gameConfig").doc("published").collection("backups").doc("bk_1").set({
      label: "Before Patrol Update",
      configJson: "{\"rewardMultiplier\":1.5}",
      version: 1,
      createdBy: OWNER_UID,
      createdAt: past,
    })
  );

  await assertSucceeds(admin.collection("gameConfig").doc("published").collection("backups").get());
});

test("Regular players can read published gameConfig but cannot read draft, ownerConfig, or backups", async () => {
  const admin = ownerDb();
  const pA = playerDb(PLAYER_A_UID);
  const past = new Date(Date.now() - 2000);

  await assertSucceeds(
    admin.collection("gameConfig").doc("published").set({
      configJson: "{\"rewardMultiplier\":1.2}",
      version: 1,
      updatedBy: OWNER_UID,
      publishedAt: past,
      updatedAt: past,
    })
  );
  await assertSucceeds(
    admin.collection("gameConfig").doc("draft").set({
      configJson: "{\"rewardMultiplier\":2.0}",
      version: 2,
      updatedBy: OWNER_UID,
      updatedAt: past,
    })
  );

  await assertSucceeds(pA.collection("gameConfig").doc("published").get());
  await assertFails(pA.collection("gameConfig").doc("draft").get());
  await assertFails(pA.collection("ownerConfig").doc("meta").get());
  await assertFails(pA.collection("gameConfig").doc("published").collection("backups").get());
  await assertFails(
    pA.collection("gameConfig").doc("published").update({
      configJson: "{\"hacked\":true}",
      updatedBy: PLAYER_A_UID,
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("Player account lifecycle: create own doc, partial update, cross-user & self-unban blocked, owner moderation allowed", async () => {
  const pA = playerDb(PLAYER_A_UID);
  const pB = playerDb(PLAYER_B_UID);
  const admin = ownerDb();
  const created = new Date(Date.now() - 5000);

  // Regular player creates own player doc (no @DocumentId id field, no banned=true)
  await assertSucceeds(
    pA.collection("players").doc(PLAYER_A_UID).set({
      userId: PLAYER_A_UID,
      displayName: "Alex Mercer",
      cash: 3200,
      xp: 0,
      level: 1,
      selectedCityId: "original",
      completedMissionsCount: 0,
      banned: false,
      resetRequested: false,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Reject ghost field or extra id field
  await assertFails(
    pB.collection("players").doc(PLAYER_B_UID).set({
      id: PLAYER_B_UID,
      userId: PLAYER_B_UID,
      displayName: "Hacker",
      cash: 3200,
      xp: 0,
      level: 1,
      selectedCityId: "original",
      completedMissionsCount: 0,
      banned: false,
      resetRequested: false,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Reject cross-user read, list, and update
  await assertFails(pB.collection("players").doc(PLAYER_A_UID).get());
  await assertFails(pB.collection("players").get());
  await assertFails(
    pB.collection("players").doc(PLAYER_A_UID).update({
      cash: 999999,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Player cannot tamper with createdAt or ban themselves
  await assertFails(
    pA.collection("players").doc(PLAYER_A_UID).update({
      banned: true,
      updatedAt: new Date(Date.now() - 1000),
    })
  );
  await assertFails(
    pA.collection("players").doc(PLAYER_A_UID).update({
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Valid player progress partial update
  await assertSucceeds(
    pA.collection("players").doc(PLAYER_A_UID).update({
      cash: 4500,
      xp: 350,
      completedMissionsCount: 2,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Owner can list all players, ban Player A, and request reset
  await assertSucceeds(admin.collection("players").get());
  await assertSucceeds(
    admin.collection("players").doc(PLAYER_A_UID).update({
      banned: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Banned player CANNOT self-unban
  await assertFails(
    pA.collection("players").doc(PLAYER_A_UID).update({
      banned: false,
      updatedAt: new Date(Date.now() - 200),
    })
  );

  // Owner can trigger reset & unban
  await assertSucceeds(
    admin.collection("players").doc(PLAYER_A_UID).update({
      banned: false,
      resetRequested: true,
      cash: 3200,
      xp: 0,
      level: 1,
      completedMissionsCount: 0,
      updatedAt: new Date(Date.now() - 100),
    })
  );
});

test("Tampered future timestamps are rejected", async () => {
  const admin = ownerDb();
  const future = new Date(Date.now() + 60000);
  await assertFails(
    admin.collection("gameConfig").doc("published").set({
      configJson: "{\"rewardMultiplier\":1.0}",
      version: 1,
      updatedBy: OWNER_UID,
      updatedAt: future,
    })
  );
});

test("Public profiles: create/update own profile, query leaderboard, reject cross-user write", async () => {
  const pA = playerDb(PLAYER_A_UID);
  const pB = playerDb(PLAYER_B_UID);
  const now = new Date(Date.now() - 1000);

  await assertSucceeds(
    pA.collection("publicProfiles").doc(PLAYER_A_UID).set({
      userId: PLAYER_A_UID,
      username: "Racer_A",
      usernameLower: "racer_a",
      displayName: "Alex",
      characterId: "alex",
      outfit: "streetwear",
      skinHex: "#d8a482",
      hairHex: "#1e1b18",
      level: 4,
      xp: 1650,
      cash: 6400,
      completedMissionsCount: 5,
      racesWon: 2,
      ownedVehicles: ["coupe", "superbike"],
      online: true,
      currentRoomId: "",
      currentCityId: "original",
      lastSeenAt: now,
      updatedAt: now,
    })
  );

  // Username search & leaderboard listing
  await assertSucceeds(
    pB.collection("publicProfiles").where("usernameLower", "==", "racer_a").get()
  );
  await assertSucceeds(
    pB.collection("publicProfiles").orderBy("xp", "desc").limit(20).get()
  );

  // Cross-user tampering rejected
  await assertFails(
    pB.collection("publicProfiles").doc(PLAYER_A_UID).update({
      xp: 999999,
      updatedAt: now,
    })
  );
});

test("Friends system: send, accept, list own friendships, reject sender self-accept", async () => {
  const pA = playerDb(PLAYER_A_UID);
  const pB = playerDb(PLAYER_B_UID);
  const edgeId = `${PLAYER_A_UID}_${PLAYER_B_UID}`;
  const now = new Date(Date.now() - 1500);

  await assertSucceeds(
    pA.collection("friendRequests").doc(edgeId).set({
      fromUid: PLAYER_A_UID,
      toUid: PLAYER_B_UID,
      fromUsername: "Racer_A",
      toUsername: "Driver_B",
      memberUids: [PLAYER_A_UID, PLAYER_B_UID],
      status: "pending",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Sender cannot self-accept
  await assertFails(
    pA.collection("friendRequests").doc(edgeId).update({
      status: "accepted",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Recipient can accept
  await assertSucceeds(
    pB.collection("friendRequests").doc(edgeId).update({
      status: "accepted",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Both members can list via array-contains
  await assertSucceeds(
    pB.collection("friendRequests").where("memberUids", "array-contains", PLAYER_B_UID).get()
  );
});

test("Multiplayer rooms: two accounts join room, sync movement/vehicle, anti-cheat bounds, chat, co-op mission & owner ban", async () => {
  const pA = playerDb(PLAYER_A_UID);
  const pB = playerDb(PLAYER_B_UID);
  const roomId = "room_metro_01";
  const now = new Date(Date.now() - 2000);

  // Player A creates a room (max 16 players)
  await assertSucceeds(
    pA.collection("rooms").doc(roomId).set({
      roomCode: "CITY88",
      name: "Metro Cruise",
      ownerUid: PLAYER_A_UID,
      ownerUsername: "Racer_A",
      cityId: "original",
      isPublic: true,
      maxPlayers: 16,
      memberUids: [PLAYER_A_UID],
      bannedUids: [],
      status: "open",
      coopMissionJson: "",
      raceStateJson: "",
      createdAt: now,
      updatedAt: now,
    })
  );

  // Player B joins room
  await assertSucceeds(
    pB.collection("rooms").doc(roomId).update({
      memberUids: [PLAYER_A_UID, PLAYER_B_UID],
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Both players publish movement & vehicle state
  await assertSucceeds(
    pA.collection("rooms").doc(roomId).collection("players").doc(PLAYER_A_UID).set({
      userId: PLAYER_A_UID,
      username: "Racer_A",
      x: 1120.5,
      y: 0.0,
      z: 1540.0,
      angle: 1.57,
      vx: 120.0,
      vz: 0.0,
      moveSpeedRatio: 0.9,
      crouching: false,
      isJumping: false,
      isSwimming: false,
      inVehicle: true,
      vehicleKind: "coupe",
      vehicleColor: "#cbd5e1",
      vehicleSpeed: 310.0,
      health: 100,
      characterId: "alex",
      outfit: "streetwear",
      skinHex: "#d8a482",
      hairHex: "#1e1b18",
      raceCheckpoint: 2,
      raceFinishedMs: 0,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  await assertSucceeds(
    pB.collection("rooms").doc(roomId).collection("players").doc(PLAYER_B_UID).set({
      userId: PLAYER_B_UID,
      username: "Driver_B",
      x: 1140.0,
      y: 0.0,
      z: 1555.0,
      angle: 0.4,
      vx: 35.0,
      vz: 40.0,
      moveSpeedRatio: 0.75,
      crouching: false,
      isJumping: false,
      isSwimming: false,
      inVehicle: false,
      vehicleKind: "",
      vehicleColor: "",
      vehicleSpeed: 0.0,
      health: 100,
      characterId: "zara",
      outfit: "racer",
      skinHex: "#f1c27d",
      hairHex: "#451a03",
      raceCheckpoint: 1,
      raceFinishedMs: 0,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Anti-cheat: reject absurd out-of-world teleport / speed hacks
  await assertFails(
    pB.collection("rooms").doc(roomId).collection("players").doc(PLAYER_B_UID).update({
      x: 999999.0,
      vehicleSpeed: 5000.0,
      updatedAt: new Date(Date.now() - 300),
    })
  );

  // Player B cannot overwrite Player A's state
  await assertFails(
    pB.collection("rooms").doc(roomId).collection("players").doc(PLAYER_A_UID).update({
      health: 0,
      updatedAt: new Date(Date.now() - 300),
    })
  );

  // Co-op mission update allowed by member
  await assertSucceeds(
    pB.collection("rooms").doc(roomId).update({
      coopMissionJson: "{\"missionId\":\"coop_convoy\",\"progress\":2,\"targetCount\":4}",
      updatedAt: new Date(Date.now() - 250),
    })
  );

  // Chat messages: valid allowed, oversized >200 chars rejected, update rejected
  await assertSucceeds(
    pB.collection("rooms").doc(roomId).collection("messages").doc("msg_1").set({
      senderUid: PLAYER_B_UID,
      senderUsername: "Driver_B",
      text: "Meet at Downtown Plaza!",
      msgType: "chat",
      createdAt: new Date(Date.now() - 200),
    })
  );
  await assertFails(
    pB.collection("rooms").doc(roomId).collection("messages").doc("msg_spam").set({
      senderUid: PLAYER_B_UID,
      senderUsername: "Driver_B",
      text: "x".repeat(205),
      msgType: "chat",
      createdAt: new Date(Date.now() - 200),
    })
  );
  await assertFails(
    pB.collection("rooms").doc(roomId).collection("messages").doc("msg_1").update({
      text: "edited",
    })
  );

  // Room owner bans Player B; Player B cannot rejoin
  await assertSucceeds(
    pA.collection("rooms").doc(roomId).update({
      memberUids: [PLAYER_A_UID],
      bannedUids: [PLAYER_B_UID],
      updatedAt: new Date(Date.now() - 100),
    })
  );
  await assertFails(
    pB.collection("rooms").doc(roomId).update({
      memberUids: [PLAYER_A_UID, PLAYER_B_UID],
      updatedAt: new Date(Date.now() - 50),
    })
  );
});

test("Room invites and abuse reports enforce privacy and admin moderation", async () => {
  const pA = playerDb(PLAYER_A_UID);
  const pB = playerDb(PLAYER_B_UID);
  const admin = ownerDb();
  const now = new Date(Date.now() - 500);

  await assertSucceeds(
    pA.collection("roomInvites").doc("inv_1").set({
      fromUid: PLAYER_A_UID,
      fromUsername: "Racer_A",
      toUid: PLAYER_B_UID,
      roomId: "room_metro_01",
      roomName: "Metro Cruise",
      roomCode: "CITY88",
      inviteType: "mission",
      missionTitle: "Syndicate Convoy",
      status: "pending",
      createdAt: now,
    })
  );
  await assertSucceeds(
    pB.collection("roomInvites").doc("inv_1").update({ status: "accepted" })
  );

  // Player submits report, cannot list reports, only admin can read reports
  await assertSucceeds(
    pA.collection("reports").doc("rep_1").set({
      reporterUid: PLAYER_A_UID,
      reportedUid: PLAYER_B_UID,
      reportedUsername: "Driver_B",
      roomId: "room_metro_01",
      reason: "Chat spam and reckless ramming",
      status: "open",
      createdAt: now,
    })
  );
  await assertFails(pA.collection("reports").get());
  await assertSucceeds(admin.collection("reports").get());
});

