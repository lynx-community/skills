// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { ClientId } from "../client-id.ts";
import type { Connector } from "../index.ts";
import type { Client } from "../transport/transport.ts";
import type { CommandData, CommandParams } from "./contract.ts";
import { type CommandResult, fail, ok } from "./result.ts";

const noClientsSummary = "No Lynx DevTool clients were found.";
const noClientsHelp = [
  "Try these steps:",
  "1. Make sure the target device/simulator and app are running.",
  "2. If the app is still launching, run `agent-lynx wait-for-client` instead of polling `list-clients`.",
  "3. If this is unexpected, rerun with `DEBUG='devtool-mcp-server:connector*'` or try `--no-daemon`.",
  "",
  "Run `agent-lynx skills get lynx-devtool`, then read `references/troubleshooting/symptoms.md#list-clients-returns-` relative to the reported Skill directory.",
].join("\n");

export const NO_CLIENTS_FOUND_MESSAGE: string = [noClientsSummary, noClientsHelp].join("\n\n");

export function getClientDeviceId(clientId: string): string | undefined {
  const parsed = ClientId.deserialize(clientId);
  if (parsed) return parsed.deviceId;
  const parts = clientId.split(":");
  if (parts.length === 2 && parts[0]) {
    try {
      return decodeURIComponent(parts[0]);
    } catch {
      return parts[0];
    }
  }
  return undefined;
}

export function matchesClientSerial(client: Pick<Client, "id">, serial: string): boolean {
  return getClientDeviceId(client.id) === serial;
}

/** The sole production implementation of the list-clients command. */
export async function listClientsAction(
  connector: Pick<Connector, "listClients">,
  params: CommandParams<"list-clients"> = {},
): Promise<CommandResult<CommandData<"list-clients">>> {
  const rawSerial: unknown = params.serial;
  if (rawSerial !== undefined && typeof rawSerial !== "string") {
    return fail("list-clients", "serial must be a string when provided.", { reason: "bad-params" });
  }
  const serial = rawSerial?.trim() ? rawSerial.trim() : undefined;

  const discovered = await connector.listClients();
  const clients = serial === undefined
    ? discovered
    : discovered.filter(client => matchesClientSerial(client, serial));

  if (clients.length === 0) {
    const transports = discovered.transports ?? [];
    const otherClientsNote = serial !== undefined && discovered.length > 0
      ? `Available clients on other devices:\n${
        discovered.map(client => `  ${client.id} (${client.info.App})`).join("\n")
      }`
      : undefined;
    const summary = serial === undefined
      ? noClientsSummary
      : `No Lynx DevTool clients were found matching --serial "${serial}".`;
    const message = [
      summary,
      ...(otherClientsNote ? [otherClientsNote] : []),
      ...(transports.length > 0 ? [`Discovery path: ${transports.join(", ")}`] : []),
      noClientsHelp,
    ].join("\n\n");
    return fail("list-clients", message, {
      reason: "no-clients",
      recoverable: true,
      nextActions: [
        serial === undefined
          ? "Make sure the target device/simulator and app are running, or run `agent-lynx wait-for-client` while launching."
          : `Make sure the app is running on device ${serial}, or run \`agent-lynx wait-for-client --serial ${serial}\` while launching.`,
        "Retry with `--no-daemon` to run discovery in-process.",
      ],
    });
  }

  return ok("list-clients", { clients });
}
