import { AsyncLocalStorage } from "node:async_hooks";
import { inboxCommand } from "../../shared/pipeline-cli.ts";

/**
 * The pipeline's words for an action, in its reader's talk protocol: a session on talk v2 acts through the office's
 * tools (`pipeline_status`, `pipeline_step`, `pipeline_run`), any other reader through `inbox pipeline`. The store
 * answers each actor inside `voiced` (Pipelines, by the actor's talk version), so its brief, status text and refusals
 * name what that reader can do; outside it, as for the founder's own views, everything reads as on talk v1, byte
 * for byte. Carried by the async call chain, so a decision re-run in the background while Git facts are read keeps
 * its reader. Adapted from infinitary's served words (`src/core/axi/appToolWords.ts`).
 */
const reader = new AsyncLocalStorage<{ talk: 1 | 2; id?: string }>();

/** Runs `work` answering a reader on `talk`; `id` is the agent it answers, when the office knows it as one. */
export const voiced = <T>(talk: 1 | 2, work: () => T, id?: string): T => reader.run({ talk, ...(id === undefined ? {} : { id }) }, work);

/** The talk version of whoever the pipeline is answering now: 1 when no one in particular. */
export const talking = (): 1 | 2 => reader.getStore()?.talk ?? 1;

/** The agent the pipeline is answering now, for words that depend on what that agent may do; undefined for the founder's views. */
export const readerId = (): string | undefined => reader.getStore()?.id;

/** An action named for the reader: `inbox <cli>` on talk v1, exactly as before, or its office tool call on v2. */
export const action = (cli: string, tool: string): string => talking() === 2 ? tool : inboxCommand(cli);
