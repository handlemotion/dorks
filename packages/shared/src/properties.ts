// What a chat's Properties menu shows that the session list does not carry (GET /api/dorks/:id/properties): where its agent works,
// the machine it starts from and the tools it is given.

export interface DorkProperties {
  /** The session's checkout: the worktree on this computer for a local dork (`~` for the home directory), the clone in the sandbox otherwise. Null without a repository. */
  workDir: string | null;
  /** The build its machine starts from (docs/builds.md); null: the base machine. */
  build: { id: string; name: string } | null;
  /**
   * The MCP servers its agent gets: the built-in `dorks` server, then the owner's servers for its location (docs/mcp.md).
   * `signedOut`: the server needs a sign-in, so the agent does not get it until the owner signs in.
   */
  mcpServers: { name: string; transport: "http" | "stdio"; builtIn: boolean; signedOut: boolean }[];
  /** The skills every session is given (Customize), by name. */
  skills: string[];
}
