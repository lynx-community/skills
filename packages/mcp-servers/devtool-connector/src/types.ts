// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
type Event<E extends string, D> = {
  event: E;
  data: D;
};

type CustomizedEvent<TType extends string, TData> = Event<"Customized", {
  type: TType;
  data: TData;
  /**
   * Optional request-response correlation id.
   *
   * When a request carries an `id`, the response echoes it back so the caller
   * can match which response belongs to which request — similar to how CDP
   * uses `id`.
   *
   * @see https://github.com/lynx-family/debug-router/issues/162
   */
  id?: number;
}>;

export type AppInfo = {
  App: string;
  AppVersion: string;
  /** Android only */
  AppProcessName?: string;
  /** iOS only */
  bundleId?: string;
  /** OpenHarmony only */
  bundleName?: string;
  debugRouterId: string;
  debugRouterVersion: string;
  deviceModel: string;
  did?: string;
  network: string;
  osVersion: string;
  sdkVersion: string;
  osType?: string;
};
export type InitializeRequest = Event<"Initialize", number>;
export type InitializeResponse = Event<"Register", {
  id: number;
  info: AppInfo;
}>;

export type AppResponse = CustomizedEvent<"App", {
  /** JSON string. See {@link AppResponseMessage} for parsed result. */
  message: string;
}>;
export type AppResponseMessage = {
  id: number;
  /** JSON string */
  result: string;
};
export type CDPRequestMessage<T = unknown> = { id?: number | undefined; method: string; params?: T | undefined };
export type CDPRequest = CustomizedEvent<"CDP", {
  client_id: number;
  session_id: number;
  message: CDPRequestMessage & { id: number };
}>;
export type CDPResponse = CustomizedEvent<"CDP", {
  session_id?: number;
  /** JSON string. See {@link CDPResponseMessage} for parsed result. */
  message: string;
}>;
export type CDPResponseMessage = { id: number } & ({ result: unknown } | { error: { code: number; message: string } });

/** JSON message envelope for a host-defined Customized protocol. */
export type CustomizedResponse<T extends string = string> = CustomizedEvent<T, {
  session_id?: number;
  message: string;
}>;

export type Session = {
  session_id: number;
  type: "" | "lynx" | "web";
  url: string;
};
export type ListSessionRequest = CustomizedEvent<"ListSession", Record<string, never>>;
export type ListSessionResponse = CustomizedEvent<"SessionList", Session[]>;

// See: https://github.com/lynx-family/lynx/blob/f36190e701964032d92e70e9515538497460ea31/platform/android/lynx_android/src/main/java/com/lynx/devtoolwrapper/DevToolSettings.java#L31-L44
export const GLOBAL_SWITCH_KEYS = [
  "enable_devtool",
  "enable_logbox",
  "enable_debug_mode",
  "enable_dom_tree",
  "enable_quickjs_debug",
  "enable_quickjs_cache",
  "enable_v8",
  "enable_cdp_domain_dom",
  "enable_cdp_domain_css",
  "enable_cdp_domain_page",
  "enable_long_press_menu",
  "enable_highlight_touch",
  "enable_preview_screen_shot",
  "enable_pixel_copy",
  "enable_fsp_screenshot",
] as const;
export type GlobalKeys = (typeof GLOBAL_SWITCH_KEYS)[number];
export type GetGlobalSwitchRequest = CustomizedEvent<"GetGlobalSwitch", {
  client_id: number;
  session_id: number;
  message: { global_key: GlobalKeys };
}>;
export type GetGlobalSwitchResponse = CustomizedEvent<"GetGlobalSwitch", {
  client_id: number;
  session_id: number;
  message: string | boolean | { global_value: string | boolean };
}>;
export type SetGlobalSwitchRequest = CustomizedEvent<"SetGlobalSwitch", {
  client_id: number;
  session_id: number;
  message: { global_key: GlobalKeys; global_value: boolean };
}>;
export type SetGlobalSwitchResponse = CustomizedEvent<"SetGlobalSwitch", {
  client_id: number;
  session_id: number;
  /** JSON string */
  message: string;
}>;

export const DEFAULT_CLIENT_SWITCHES: readonly { readonly key: GlobalKeys; readonly value: boolean }[] = [
  { key: "enable_devtool", value: true },
  // `enable_quickjs_debug` is required for `Runtime.*` and `HeapProfiler.*` to work,
  // so we enable it by default. It won't have effect if the devtool doesn't support quickjs debug.
  // And it will not turn off `enable_v8` if it's already on, so it won't break v8 debug.
  { key: "enable_quickjs_debug", value: true },
];

export type CustomizedResponseMap = {
  App: AppResponse;
  CDP: CDPResponse;
};
export type CustomizedResponseMessageMap = {
  App: AppResponseMessage;
  CDP: CDPResponseMessage;
};

export type Response =
  | InitializeResponse
  | ListSessionResponse
  | AppResponse
  | CDPResponse
  | GetGlobalSwitchResponse
  | SetGlobalSwitchResponse;

export function isInitializeResponse(response: Response | CustomizedResponse): response is InitializeResponse {
  return response.event === "Register";
}

export function isListSessionResponse(response: Response | CustomizedResponse): response is ListSessionResponse {
  return response.event === "Customized" && response.data.type === "SessionList";
}

/**
 * Create a type guard that accepts a Customized response only when its `id`
 * correlates with the given request `id`.
 *
 * Correlation rules (matching CDP id semantics):
 * 1. Response has NO `id` field → accept (old SDK that doesn't support id yet)
 * 2. Response `id` matches our request `id` → accept (our response)
 * 3. Response `id` is -1 → reject (response to a request without id from another old client)
 * 4. Response `id` is a different positive number → reject (response to another client's request)
 *
 * @param baseFilter - A type guard to check the response type (e.g. isListSessionResponse)
 * @param requestId - The id we sent in the request
 *
 * @example
 * ```ts
 * // For ListSession:
 * new FilterTransformStream(createCorrelatedFilter(isListSessionResponse, id))
 * // For GetGlobalSwitch (future):
 * new FilterTransformStream(createCorrelatedFilter(isGetGlobalSwitchResponse, id))
 * ```
 *
 * @see https://github.com/lynx-family/debug-router/issues/162
 */
export function createCorrelatedFilter<
  T extends Input,
  Input extends Response | CustomizedResponse = Response,
>(
  baseFilter: (response: Input) => response is T,
  requestId: number,
) {
  return (response: Input): response is T => {
    if (!baseFilter(response)) return false;
    // Only Customized events carry the id field
    if (response.event !== "Customized") return true;
    const responseId = (response.data as { id?: number }).id;
    // Case 1: old SDK, no id in response — accept
    if (responseId === undefined) return true;
    // Case 2: our id echoed back — accept
    // Case 3 & 4: different id (including -1) — reject
    return responseId === requestId;
  };
}

export function isGetGlobalSwitchResponse(
  response: Response | CustomizedResponse,
): response is GetGlobalSwitchResponse {
  return response.event === "Customized" && response.data.type === "GetGlobalSwitch";
}

export function isSetGlobalSwitchResponse(
  response: Response | CustomizedResponse,
): response is SetGlobalSwitchResponse {
  return response.event === "Customized" && response.data.type === "SetGlobalSwitch";
}

export function isCustomizedResponseWithType<T extends string>(
  response: Response | CustomizedResponse,
  type: T,
): response is T extends keyof CustomizedResponseMap ? CustomizedResponseMap[T] : CustomizedResponse<T> {
  return response.event === "Customized" && response.data.type === type;
}
