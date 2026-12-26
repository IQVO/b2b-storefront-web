---
id: 0010-observability
title: "10. Server-side observability with OpenTelemetry"
sidebar_label: "0010 Observability"
---

# 10. Server-side observability with OpenTelemetry

Status: Accepted. Design source: the fleet observability standard v2 (2026-12-25), after order-management ADR 0009,
0041 and 0057.

## Context

The SSR server had no traces, no metrics and no request log, and a shopper's request could not be followed into
b2b-storefront-bff.

## Decision

- **SDK.** The official OpenTelemetry JS SDK (`server/telemetry.ts`), exporting traces and metrics over OTLP/gRPC to
  `OTEL_EXPORTER_OTLP_ENDPOINT`. Without the variable nothing is exported; context is still created and propagated.
  An unreachable collector is reported as a warning and never fails or delays a request. SIGTERM drains the listener
  and flushes within 5 s. The sampler comes from `OTEL_TRACES_SAMPLER`.
- **Explicit instrumentation.** The server is ESM run by Node's type stripping, so no require/import hooks are used:
  `server/observe.ts` opens the server span and records `http.server.request.duration`, and opens the client span of
  the `/api/b2b-storefront` proxy (node:http). The SSR loaders' `fetch` is covered by the undici instrumentation, which needs
  no hooks. Both send W3C `traceparent` to the BFF; trace headers from the browser are replaced on proxied calls.
- **Bounded, id-free names.** `http.route` and every URL attribute are templates from the closed list in
  `server/routes.ts` (a test holds it equal to `app/routes.ts` and the pinned BFF spec). Query strings, ids, cookies,
  tokens and bodies are never recorded.
- **Logs.** JSON lines on stdout with `trace_id` and `span_id`, filtered by `LOG_LEVEL`; one line per request.
- **Probes.** `/healthz` and `/readyz` produce no span, metric or log.
- **Runtime metrics** come from `@opentelemetry/instrumentation-runtime-node` (event loop, GC, heap).

## Out of scope

Browser-side real user monitoring: it needs a public ingestion endpoint and a CSP `connect-src` change (ADR 0003).
