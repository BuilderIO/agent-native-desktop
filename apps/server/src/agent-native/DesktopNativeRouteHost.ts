// @effect-diagnostics nodeBuiltinImport:off -- Wraps the inherited private descriptor endpoint.
import * as Context from "effect/Context";

import {
  createBuilderAuthRouteClient,
  type BuilderAuthRouteHost,
  type PrivateChannelCall,
} from "../builderGateway/BuilderAuthRouteClient.ts";

/**
 * The QA-only route over the same private endpoint as the native toolkit. One descriptor pair and
 * one endpoint serve both services; this layer never builds a second socket. Absent whenever the
 * desktop did not hand the server inherited descriptors, which is every product launch.
 */
export class DesktopNativeRouteHost extends Context.Service<
  DesktopNativeRouteHost,
  BuilderAuthRouteHost
>()("t3/agent-native/DesktopNativeRouteHost") {}

const make = (call: PrivateChannelCall) =>
  DesktopNativeRouteHost.of(createBuilderAuthRouteClient({ call }));

export const fromEndpoint = (endpoint: { readonly call: PrivateChannelCall }) =>
  make(endpoint.call.bind(endpoint));
