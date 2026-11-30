// Read-only load against the compiled server (the same binary the desktop app ships). Throwaway owner token, set in prodlike.json.
const headers = { Authorization: "Bearer prodlike-owner-token" };
export default [
  { path: "/api/health" },
  { path: "/api/dorks", weight: 3, headers },
  { path: "/api/settings", headers },
  { path: "/api/snapshot", headers },
];
