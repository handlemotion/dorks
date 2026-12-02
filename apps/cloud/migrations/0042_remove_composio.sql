DELETE FROM org_mcp_servers
WHERE name = 'composio' AND transport = 'http'
  AND (url GLOB 'https://app.composio.dev/*' OR url GLOB 'https://backend.composio.dev/*' OR url GLOB 'https://mcp.composio.dev/*')
  AND EXISTS (SELECT 1 FROM json_each(secret_names, '$.headers') WHERE lower(value) IN ('x-api-key', 'x-user-api-key'));
