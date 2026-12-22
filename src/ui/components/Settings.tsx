import { LaunchAgentSetting } from "./LaunchAgentSetting.tsx";
import { ProjectServersSetting } from "./ProjectServersSetting.tsx";
import { SdkPreviewSetting } from "./SdkPreviewSetting.tsx";
import { TranscriptCopies } from "./TranscriptCopies.tsx";

/**
 * The office's settings: one independent section each, owning its own reads, writes and errors, so a section is added
 * or removed without touching the others.
 */
export function Settings({ tick }: { tick: number }) {
  return (
    <main className="board settings">
      <header className="board-head">
        <h1>Settings</h1>
      </header>
      <SdkPreviewSetting tick={tick} />
      <TranscriptCopies tick={tick} />
      <LaunchAgentSetting tick={tick} />
      <ProjectServersSetting tick={tick} />
    </main>
  );
}
