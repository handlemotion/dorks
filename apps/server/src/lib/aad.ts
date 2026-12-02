// The additional data each sealed column of this server is encrypted with (`encrypt`/`decrypt` in @dorks/core/crypto): it binds a
// ciphertext to its owner and purpose so it cannot be copied to another row. Changing a string makes existing rows unreadable.
export const aad = {
  /** The Mac token the cloud relay gave this computer when it was paired (services/phoneLink.ts). */
  cloudMacToken: (userId: string) => `${userId}|cloud_mac_token`,
  /** The Dorks Cloud account's session (services/cloudAccount.ts): its Better Auth token and who it is. */
  cloudSession: (userId: string) => `${userId}|cloud_session`,
  /** The bridge secret of a local session's box in the Mac app (services/macBoxes.ts). */
  macBox: (userId: string, sessionId: string) => `${userId}|mac_box|${sessionId}`,
};
