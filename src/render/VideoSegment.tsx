// Renders one video moment via Remotion's OffthreadVideo (deterministic, frame-accurate).
// Starts at the source in-point (trimStartSec -> startFrom in frames), honours playbackRate
// (speed, default 1) and mutes its own audio when the segment is muted. Fills the frame
// (objectFit: cover); no Ken Burns — the footage already moves.

import { AbsoluteFill, OffthreadVideo } from "remotion";

export const VideoSegment: React.FC<{
  src: string;
  fps: number;
  trimStartSec?: number;
  speed?: number;
  muted?: boolean;
}> = ({ src, fps, trimStartSec, speed, muted }) => {
  const startFrom = Math.round((trimStartSec ?? 0) * fps);
  const playbackRate = speed ?? 1;
  return (
    <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
      <OffthreadVideo
        src={src}
        startFrom={startFrom}
        playbackRate={playbackRate}
        muted={muted}
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
      />
    </AbsoluteFill>
  );
};
