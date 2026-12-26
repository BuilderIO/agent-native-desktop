import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  DESKTOP_HANDOFF_WS_METHODS as methods,
  DesktopHandoffCancelInput,
  DesktopHandoffCancelResult,
  DesktopHandoffError,
  DesktopHandoffRequestInput,
  DesktopHandoffRequestState,
  DesktopHandoffReviewInput,
  DesktopHandoffReviewSummary,
  DesktopHandoffSnapshot,
  PhoneAppLaunch,
  OpenPhoneApp,
  ClosePhoneApp,
  PhoneRequestInput,
  PhoneRequest,
  EditPhoneApp,
  PhoneAppChat,
} from "./desktopHandoff.ts";

const error = Schema.Union([DesktopHandoffError, EnvironmentAuthorizationError]);

export const desktopHandoffRpcs = [
  Rpc.make(methods.desktopHandoffPhoneRequest, {
    payload: PhoneRequestInput,
    success: PhoneRequest,
    error,
  }),
  Rpc.make(methods.desktopHandoffEditApp, { payload: EditPhoneApp, success: PhoneAppChat, error }),
  Rpc.make(methods.desktopHandoffOpenApp, {
    payload: OpenPhoneApp,
    success: PhoneAppLaunch,
    error,
  }),
  Rpc.make(methods.desktopHandoffCloseApp, {
    payload: ClosePhoneApp,
    success: Schema.Struct({}),
    error,
  }),
  Rpc.make(methods.desktopHandoffGetStatus, {
    payload: Schema.Struct({}),
    success: DesktopHandoffSnapshot,
    error,
  }),
  Rpc.make(methods.desktopHandoffSubscribe, {
    payload: Schema.Struct({ requests: Schema.optionalKey(Schema.Boolean) }),
    success: DesktopHandoffSnapshot,
    error,
    stream: true,
  }),
  Rpc.make(methods.desktopHandoffGetReview, {
    payload: DesktopHandoffReviewInput,
    success: DesktopHandoffReviewSummary,
    error,
  }),
  Rpc.make(methods.desktopHandoffRequest, {
    payload: DesktopHandoffRequestInput,
    success: DesktopHandoffRequestState,
    error,
  }),
  Rpc.make(methods.desktopHandoffCancel, {
    payload: DesktopHandoffCancelInput,
    success: DesktopHandoffCancelResult,
    error,
  }),
] as const;
