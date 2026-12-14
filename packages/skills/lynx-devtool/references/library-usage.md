# Library Usage

Use `agent-lynx/connector` when you want to interact with Lynx DevTool from JavaScript instead of invoking the CLI.

These examples mirror the common workflow in `@lynx-js/devtool-connector`: initialize a connector, discover devices and clients, select a session, then issue CDP or App requests.

## What it exports

`agent-lynx/connector` re-exports:

- Everything from `@lynx-js/devtool-connector`
- Everything from `@lynx-js/devtool-connector/transport`
- Everything from `@lynx-js/devtool-connector/streams`

It also adds two convenience helpers:

- `createDefaultTransports()`
- `createDefaultConnector()`

These helpers are daemon-only. `createDefaultTransports()` returns one
`DaemonTransport`, so separate scripts reuse the daemon-owned device
connection instead of opening ad-hoc debug-router connections.

The low-level transport exports are unchanged and remain available for callers
that explicitly construct a custom connector.

## Example: create a connector and list clients

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();
const clients = await connector.listClients();

console.log(clients);
```

## Example: list clients and sessions

This is usually the first thing to do in a script so you can understand what targets are currently reachable.

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();

const clients = await connector.listClients();
console.log("clients", clients);

if (clients.length === 0) {
  throw new Error("No Lynx clients found");
}

const sessions = await connector.sendListSessionMessage(clients[0].id);
console.log("sessions", sessions);
```

## Example: list sessions for a client

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();
const [client] = await connector.listClients();

if (!client) {
  throw new Error("No Lynx clients found");
}

const sessions = await connector.sendListSessionMessage(client.id);

console.log(sessions);
```

## Example: evaluate JavaScript in the selected Lynx VM

```js
import {
  createDefaultConnector,
  evaluateExpression,
} from "agent-lynx/connector";

const connector = createDefaultConnector();
const [client] = await connector.listClients();

if (!client) {
  throw new Error("No Lynx clients found");
}

const [session] = await connector.sendListSessionMessage(client.id);

if (!session) {
  throw new Error("No Lynx sessions found");
}

const result = await evaluateExpression(
  connector,
  client.id,
  session.session_id,
  "JSON.stringify(lynx.__globalProps)",
);

console.log(result);
```

## Example: inspect the DOM tree for the active session

This matches the common DevTool flow of selecting the first available client/session and then fetching the document root.

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();
const [client] = await connector.listClients();

if (!client) {
  throw new Error("No Lynx clients found");
}

const [session] = await connector.sendListSessionMessage(client.id);

if (!session) {
  throw new Error("No Lynx sessions found");
}

const document = await connector.sendCDPMessage(
  client.id,
  session.session_id,
  "DOM.getDocument",
  { depth: -1 },
);

console.log(document);
```

## Example: call an App method

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();
const [client] = await connector.listClients();

if (!client) {
  throw new Error("No Lynx clients found");
}

await connector.sendAppMessage(client.id, "App.openPage", {
  url: "lynx://example/page",
});
```

## Example: open a page and then inspect the reloaded session

This is useful when a script needs to drive navigation before issuing CDP requests.

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();
const [client] = await connector.listClients();

if (!client) {
  throw new Error("No Lynx clients found");
}

await connector.sendAppMessage(client.id, "App.openPage", {
  url: "lynx://example/page",
});

const sessions = await connector.sendListSessionMessage(client.id);
const latestSession = sessions.at(-1);

if (!latestSession) {
  throw new Error("No Lynx sessions found after App.openPage");
}

const pageInfo = await connector.sendCDPMessage(
  client.id,
  latestSession.session_id,
  "Page.getResourceTree",
);

console.log(pageInfo);
```

## Example: subscribe to runtime events with a CDP stream

Use the streaming APIs when you need event-style output, such as console events or other continuous protocol messages.

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();
const [client] = await connector.listClients();

if (!client) {
  throw new Error("No Lynx clients found");
}

const [session] = await connector.sendListSessionMessage(client.id);

if (!session) {
  throw new Error("No Lynx sessions found");
}

await using cdpSession = await connector.openCDPSession(
  client.id,
  session.session_id,
);

const firstConsoleEvent = cdpSession.waitForEvent("Runtime.consoleAPICalled");
cdpSession.send("Runtime.enable");
console.log(await firstConsoleEvent);
```

## Example: combine client-level switches, App calls, and CDP on one connection

Use `connector.openClientSession` when a workflow mixes global switches, `App.*` methods, and sessionless or per-view CDP on the same DebugRouter connection.

```js
import { createDefaultConnector } from "agent-lynx/connector";

const connector = createDefaultConnector();
const [client] = await connector.listClients();
if (!client) throw new Error("No Lynx clients found");

await using clientSession = await connector.openClientSession(client.id, {
  connectTimeoutMs: 10_000,
});

if (!(await clientSession.getGlobalSwitch("enable_devtool"))) {
  await clientSession.setGlobalSwitch("enable_devtool", true);
}

await clientSession.callApp("App.openPage", { url: "lynx://example/page" });

await using cdp = clientSession.openCDPSession(-1);
console.log(await cdp.call("Memory.getAllMemoryUsage"));
```

## Example: construct transports manually

Use manual construction only when you intentionally need to bypass the daemon
and customize the transport list.

```js
import {
  AndroidTransport,
  Connector,
  DesktopTransport,
  iOSTransport,
} from "agent-lynx/connector";

const connector = new Connector([
  new AndroidTransport({ host: "127.0.0.1", port: 5037 }),
  new DesktopTransport(),
  new iOSTransport(),
]);
```
