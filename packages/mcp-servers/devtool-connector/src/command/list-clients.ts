// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Connector } from "../index.ts";
import type { CommandData } from "./contract.ts";
import { type CommandResult, fail, ok } from "./result.ts";

const noClientsSummary = "No Lynx DevTool clients were found.";
const noClientsHelp = [
  "Try these steps:",
  "1. Make sure the target device/simulator and app are running.",
  "2. If the app is still launching, run `agent-lynx wait-for-client` instead of polling `list-clients`.",
  "3. If this is unexpected, rerun with `DEBUG='devtool-mcp-server:connector*'` or try `--no-daemon` (HDT discovery still takes precedence over local direct transports).",
  "",
  "Run `agent-lynx skills get lynx-devtool`, then read `references/troubleshooting/symptoms.md#list-clients-returns-` relative to the reported Skill directory.",
].join("\n");

export const NO_CLIENTS_FOUND_MESSAGE: string = [noClientsSummary, noClientsHelp].join("\n\n");

/** The sole production implementation of the list-clients command. */
export async function listClientsAction(
  connector: Pick<Connector, "listClients">,
): Promise<CommandResult<CommandData<"list-clients">>> {
  const clients = await connector.listClients();
  if (clients.length === 0) {
    const transports = clients.transports ?? [];
    const hdtTransports = transports.filter(id => id === "hdt" || id === "aiden");
    const message = [
      noClientsSummary,
      ...(transports.length > 0 ? [`Discovery path: ${transports.join(", ")}`] : []),
      ...(hdtTransports.length > 0
        ? [
          `Local USB/ADB/Desktop direct probing was skipped because HDT responded (${
            hdtTransports.join(", ")
          }). Explicit endpoint transports and simulators were still checked; if your local device is missing from HDT, check or close HDT and retry.`,
        ]
        : []),
      noClientsHelp,
    ].join("\n\n");
    return fail("list-clients", message, {
      reason: "no-clients",
      recoverable: true,
      nextActions: [
        "Make sure the target device/simulator and app are running, or run `agent-lynx wait-for-client` while launching.",
        ...(hdtTransports.length > 0
          ? [
            "If targeting a local device while HDT is running, check or close HDT so local direct transports can probe it.",
          ]
          : []),
        "Retry with `--no-daemon` to run discovery in-process; HDT still takes precedence over local direct discovery.",
      ],
    });
  }

  return ok("list-clients", { clients });
}
