import { COMPOSIO_SERVER, ComposioError, createComposio, LOCAL_COMPOSIO_USER } from "@dorks/core/composio";
import { fail, type App } from "../app";
import { deleteMcpServer, open, putMcpServer, serverRow } from "./mcpServers";

function composio(app: App) {
  return createComposio(
    app.fetch,
    {
      read: async () => {
        const row = serverRow(app, COMPOSIO_SERVER);
        return row?.transport === "http" ? open(app, row) : undefined;
      },
      save: (input) => putMcpServer(app, COMPOSIO_SERVER, input),
      remove: () => deleteMcpServer(app, COMPOSIO_SERVER),
    },
    LOCAL_COMPOSIO_USER,
  );
}

function asAppError(error: unknown): never {
  if (error instanceof ComposioError) fail(error.code, error.message);
  throw error;
}

export const composioStatus = (app: App) => composio(app).status();
export const connectComposio = (app: App, key: unknown) => composio(app).connect(key).catch(asAppError);
export const disconnectComposio = (app: App) => composio(app).disconnect();
export const composioLink = (app: App, toolkit: string) => composio(app).link(toolkit).catch(asAppError);
export const composioUnlink = (app: App, toolkit: string) => composio(app).unlink(toolkit).catch(asAppError);
