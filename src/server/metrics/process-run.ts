// What MetricsProcess (process.ts) starts: one report over the office's database, opened read only, as JSON on stdout. It
// gives way to everything else on the machine, and here git is waited for, which the office itself never does.

import { setPriority } from "node:os";
import { DatabaseSync } from "node:sqlite";
import type { MetricsAsk } from "./process.ts";
import { MetricsReports } from "./report.ts";

try { setPriority(10); } catch { /* only politeness */ }
const { database, kind, query } = JSON.parse(process.argv[2] ?? "") as MetricsAsk;
const db = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
const reports = new MetricsReports(db);
process.stdout.write(JSON.stringify(kind === "trailers" ? await reports.trailers(query) : await reports.report(query)));
db.close();
