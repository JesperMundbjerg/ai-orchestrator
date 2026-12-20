// Each court's live scoreboard: where it stands (court.ts builds its frame into the merged solids)
// and what its face shows (Players.tsx paints it into a small canvas texture on one quad, and
// repaints it only when what it shows changes). Pure: no three.js; the painter takes any 2D context.
//
// The face: team 0 on the left, team 1 on the right, each in its kit (the digits in its trim): the
// points large, the sets won as two dots beneath, and a small ball beside the team serving next.
import type { MatchState } from "./match.ts";

/** The face, metres, and its canvas, pixels (the same aspect). */
export const BOARD = { width: 2, height: 1 } as const;
export const BOARD_PX = { width: 512, height: 256 } as const;
/** What one board's face costs to draw: one quad. */
export const SCOREBOARD_BUDGET = { calls: 1, triangles: 2, instances: 0 } as const;

/**
 * Where the board stands in its court's frame (rally.ts): beside the court on the scorer's (outer)
 * side, past the net towards +z, its face (local +z) turned to the stands off the court's −z end so
 * they can read it. `y` is the face's centre.
 */
export function scoreboardPlace(outer: 1 | -1) {
  const x = outer * 8.6, z = 2.8;
  return { x, y: 1.55, z, yaw: Math.atan2(0 - x, -15 - z) };
}

/** Everything the face shows, as one number: it is repainted only when this changes. */
export const boardKey = (s: Pick<MatchState, "score" | "sets" | "server">) =>
  (((s.score[0] * 128 + s.score[1]) * 4 + s.sets[0]) * 4 + s.sets[1]) * 2 + (s.server >> 1);

/** The part of CanvasRenderingContext2D the painter uses. */
export interface Paint2D {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  beginPath(): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  fill(): void;
  lineWidth: number;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  stroke(): void;
}

export interface TeamColours { kit: string; trim: string }

/** Paint the face: both teams' points and sets, in their colours, and who serves. */
export function paintBoard(g: Paint2D, s: Pick<MatchState, "score" | "sets" | "server">, teams: readonly [TeamColours, TeamColours]) {
  const W = BOARD_PX.width, H = BOARD_PX.height, half = W / 2;
  g.fillStyle = "#11161c";
  g.fillRect(0, 0, W, H);
  for (let team = 0; team < 2; team++) {
    const x0 = team * half, { kit, trim } = teams[team]!;
    // The points on a card in the team's kit.
    g.fillStyle = kit;
    g.fillRect(x0 + 14, 12, half - 28, 176);
    g.fillStyle = trim;
    g.font = "bold 150px Arial, Helvetica, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(s.score[team]), x0 + half / 2, 106);
    // The sets won: two dots, filled in the kit for each set.
    for (let k = 0; k < 2; k++) {
      const cx = x0 + half / 2 + (k - 0.5) * 52, cy = 222;
      g.beginPath();
      g.arc(cx, cy, 19, 0, Math.PI * 2);
      g.fillStyle = k < s.sets[team]! ? kit : "#2a323c";
      g.fill();
      g.lineWidth = 4;
      g.strokeStyle = kit;
      g.stroke();
    }
    // The serve: a white ball by the serving team's sets.
    if (s.server >> 1 === team) {
      const bx = team === 0 ? x0 + 34 : x0 + half - 34;
      g.beginPath();
      g.arc(bx, 222, 13, 0, Math.PI * 2);
      g.fillStyle = "#f6f3e8";
      g.fill();
    }
  }
  // A thin divider between the teams.
  g.fillStyle = "#000000";
  g.fillRect(half - 2, 0, 4, H);
}
