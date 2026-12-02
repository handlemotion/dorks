// The additional data each sealed column of this server is encrypted with (`encrypt`/`decrypt` in @dorks/core/crypto): it binds a
// ciphertext to its owner and purpose so it cannot be copied to another row. Changing a string makes existing rows unreadable.
export const aad = {
  claudeToken: (userId: string) => `${userId}|claude_token`,
  antigravityToken: (userId: string) => `${userId}|antigravity_token`,
  secret: (userId: string, name: string) => `${userId}|secret|${name}`,
  boatKey: (userId: string) => `${userId}|boat_key`,
  sentryToken: (userId: string) => `${userId}|sentry_token`,
  mcpServer: (userId: string, name: string) => `${userId}|mcp_server|${name}`,
  /** The Mac token the cloud relay gave this server when a phone paired with it (services/phoneLink.ts). */
  cloudMacToken: (userId: string) => `${userId}|cloud_mac_token`,
  /** The Dorks Cloud account's session (services/cloudAccount.ts): its Better Auth token and who it is. */
  cloudSession: (userId: string) => `${userId}|cloud_session`,
  /** A value the owner gave one session's agent through a secure input (services/inputs.ts). */
  input: (userId: string, dorkId: string, name: string) => `${userId}|input|${dorkId}|${name}`,
  /** The bridge secret of a local session's box in the Mac app (services/macBoxes.ts). */
  macBox: (userId: string, sessionId: string) => `${userId}|mac_box|${sessionId}`,
};
