import type { Instrumentation } from "next";
import { logServerError } from "./lib/server-error-log";

export const onRequestError: Instrumentation.onRequestError = (error, _request, context) => {
  logServerError("request_error", error, {
    route: context.routePath,
    operation: context.routeType,
  });
};
