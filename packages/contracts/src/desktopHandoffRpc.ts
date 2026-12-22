import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  DESKTOP_HANDOFF_WS_METHODS as methods,
  DesktopHandoffApprovalChallenge,
  DesktopHandoffCancelInput,
  DesktopHandoffCancelResult,
  DesktopHandoffError,
  DesktopHandoffModRequestState,
  DesktopHandoffPrepareApprovalInput,
  DesktopHandoffRequestInput,
  DesktopHandoffReviewInput,
  DesktopHandoffReviewSummary,
  DesktopHandoffSnapshot,
  PhoneAppLaunch,
  OpenPhoneApp,
  EditPhoneApp,
  PhoneAppChat,
} from "./desktopHandoff.ts";

const error = Schema.Union([DesktopHandoffError, EnvironmentAuthorizationError]);

export const desktopHandoffRpcs = [
  Rpc.make(methods.desktopHandoffEditApp, { payload: EditPhoneApp, success: PhoneAppChat, error }),
  Rpc.make(methods.desktopHandoffOpenApp, {
    payload: OpenPhoneApp,
    success: PhoneAppLaunch,
    error,
  }),
  Rpc.make(methods.desktopHandoffGetStatus, {
    payload: Schema.Struct({}),
    success: DesktopHandoffSnapshot,
    error,
  }),
  Rpc.make(methods.desktopHandoffSubscribe, {
    payload: Schema.Struct({}),
    success: DesktopHandoffSnapshot,
    error,
    stream: true,
  }),
  Rpc.make(methods.desktopHandoffGetReview, {
    payload: DesktopHandoffReviewInput,
    success: DesktopHandoffReviewSummary,
    error,
  }),
  Rpc.make(methods.desktopHandoffPrepareApproval, {
    payload: DesktopHandoffPrepareApprovalInput,
    success: DesktopHandoffApprovalChallenge,
    error,
  }),
  Rpc.make(methods.desktopHandoffRequest, {
    payload: DesktopHandoffRequestInput,
    success: DesktopHandoffModRequestState,
    error,
  }),
  Rpc.make(methods.desktopHandoffCancel, {
    payload: DesktopHandoffCancelInput,
    success: DesktopHandoffCancelResult,
    error,
  }),
] as const;
