// The service and the Vite UI together: http://127.0.0.1:4871 (the UI proxies /api to the service).

import { spawn, type ChildProcess } from "node:child_process";
import { mayUse } from "../src/server/datadir.ts";

// Code being worked on never opens the real office's data (its migrations would run on it).
if (!process.env.INBOX_DATA_DIR) throw new Error("Set INBOX_DATA_DIR to a scratch folder: npm run dev never uses the real office's data");
mayUse(process.env.INBOX_DATA_DIR);

const children: ChildProcess[] = [
  spawn(process.execPath, ["--watch", "src/server/main.ts"], { stdio: "inherit" }),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js"], { stdio: "inherit" }),
];

const stop = () => {
  for (const c of children) c.kill("SIGTERM");
  process.exit();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const c of children) c.on("exit", (code) => code && stop());
