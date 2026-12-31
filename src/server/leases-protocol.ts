// Capture lease HTTP decoders, beside the domain like the pipeline's; any other field is a 400.
import { boolean, fail, nonempty, object, oneOf, optional, positiveInteger, refine, sessionSchema, text, type Schema, type SessionInput } from "../shared/agent-protocol.ts";
import { LEASE_RESOURCES, type LeaseResource } from "../shared/leases.ts";

type LeaseRequest = { session: SessionInput; resource: LeaseResource; repo?: string };
const bounded = (max: number) => refine(nonempty, (v, p) => { if (v.length > max) fail(p, `must be at most ${max} characters`); });
const only = <T extends object>(s: Schema<T>, fields: string[]): Schema<T> => refine(s, (v, p) => {
  for (const key of Object.keys(v)) if (!fields.includes(key)) fail(p ? `${p}.${key}` : key, "is not a field of this request");
});
/** Used exactly as given (a trailing space is part of it), so only the empty string is refused: it would match every hold. */
const prefix = refine(text, (v, p) => { if (!v) fail(p, "must not be empty: an empty prefix matches every hold, so leave the flag out to release unconditionally"); if (v.length > 500) fail(p, "must be at most 500 characters"); });
/** Taken as it comes: what a hold says it made is sorted in the domain (captureMade), so a wrong value never refuses a release. */
const anything: Schema<unknown> = { parse: (v) => v };
const base = { session: sessionSchema, resource: oneOf(LEASE_RESOURCES), repo: optional(bounded(4096)) };
const plain = only(object(base), ["session", "resource", "repo"]) as Schema<LeaseRequest>;

export const leaseSchemas = {
  acquire: only(object({ ...base, run: optional(bounded(128)), reason: optional(bounded(500)), alone: optional(boolean), again: optional(bounded(128)) }), ["session", "resource", "repo", "run", "reason", "alone", "again"]) as Schema<LeaseRequest & { run?: string; reason?: string; alone?: boolean; again?: string }>,
  release: only(object({ ...base, ifReasonPrefix: optional(prefix), made: anything }), ["session", "resource", "repo", "ifReasonPrefix", "made"]) as Schema<LeaseRequest & { ifReasonPrefix?: string; made?: unknown }>,
  report: only(object({ ...base, made: anything }), ["session", "resource", "repo", "made"]) as Schema<LeaseRequest & { made?: unknown }>,
  leave: plain,
  renew: plain,
  status: plain,
  revoke: only(object({ ...base, reason: bounded(500), holder: optional(bounded(200)) }), ["session", "resource", "repo", "reason", "holder"]) as Schema<LeaseRequest & { reason: string; holder?: string }>,
  capacity: only(object({ ...base, capacity: positiveInteger }), ["session", "resource", "repo", "capacity"]) as Schema<LeaseRequest & { capacity: number }>,
  limit: only(object({ ...base, minutes: positiveInteger }), ["session", "resource", "repo", "minutes"]) as Schema<LeaseRequest & { minutes: number }>,
};

