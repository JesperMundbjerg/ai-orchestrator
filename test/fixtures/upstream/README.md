# Upstream contract fixtures

Real output of the tools the office parses as text, captured with the version in the folder name.
The parsers live in `src/server/upstream/`; `test/upstream-contracts.test.ts` runs them against these files.
After upgrading herdr or Pi, capture the same shapes again into a new versioned folder and add it to that test.

How they were captured (2026-12-03), isolated from the live office:
- An own `herdr server` (0.9.1, protocol 22) with a temporary `HOME` and `HERDR_SOCKET_PATH`, stopped afterwards.
- `herdr-0.9.1/errors.json`: exit code, stdout and stderr of failed CLI calls. The `agent start … blocked during startup`
  case is the message template from the herdr 0.9.1 binary with the code its `agent start` help names; it was not captured live.
- `herdr-0.9.1/agent-list.json`: `herdr agent list` with one Pi agent started by name.
- `herdr-0.9.1/events.jsonl`: the bytes of an `events.subscribe` socket while a pane was split and closed, then the error
  answer to a subscription for a pane that does not exist.
- `pi-0.86.0/*.txt`: `herdr pane read <pane> --source visible --format text --raw` of `pi --offline` with no model configured:
  idle at an empty editor, and running a `!sleep 15` bash command (herdr still reported it `idle`). No model was called.

Redacted: the user, host, temporary paths and terminal ids are replaced by placeholders of the same kind. Screen layout,
borders, spinners, footer and escape sequences are untouched.
