# CineForge Studio Security Specification

## 1. Data Invariants
1. Every document in `/users/{userId}/...` MUST belong strictly to `userId` (`ownerId == userId == request.auth.uid`), with `request.auth.token.email_verified == true`.
2. Every Scene in `/users/{userId}/projects/{projectId}/scenes/{sceneId}` MUST reference an existing parent Project owned by `userId` (`projectId == incoming().projectId`).
3. All document IDs (`userId`, `projectId`, `sceneId`, `characterId`, `channelId`, `settingId`) MUST match `^[a-zA-Z0-9_\\-]+$` and stay `<= 128` characters.
4. All strings and arrays MUST enforce bounded sizes (`maxLength` / `size() <= MAX`).
5. `ownerId`, `projectId`, and `createdAt` MUST be immutable after creation; `createdAt` and `updatedAt` MUST match `request.time`.
6. No OAuth access tokens, refresh tokens, or API keys are ever persisted in Firestore documents.

## 2. Dirty Dozen Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read or write to `/users/u1/projects/p1`.
2. Verified user `u2` reading or listing `/users/u1/projects`.
3. Verified user `u1` creating a project with `ownerId: "u2"` (Identity Spoofing).
4. Unverified email user (`email_verified: false`) attempting write to `/users/u1/characters/c1`.
5. Client injecting an unlisted ghost field `isAdmin: true` on `Project` create (Shadow Update).
6. Client injecting a 2KB string into `projectId` path variable (ID Poisoning).
7. Client creating a `Scene` under `/users/u1/projects/nonexistent/scenes/s1` (Orphaned Write).
8. Client mutating `createdAt` or `ownerId` during `Project` update (Immutable Field Tampering).
9. Client faking `createdAt` with a past timestamp instead of `request.time` (Temporal Tampering).
10. Client sending `youtubeKeywords` array with 30 items (`> 25`) or non-string first element (Array Poisoning).
11. Client updating a `Project` with `privacyStatus: "anything_invalid"` (Enum Bypass).
12. Client writing a `youtubeDescription` exceeding `5000` characters (Resource Exhaustion).
