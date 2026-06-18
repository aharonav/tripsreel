import { Composition } from "remotion";
import { AbsoluteFill } from "remotion";

const Hello: React.FC = () => (
  <AbsoluteFill style={{ backgroundColor: "black", color: "white", justifyContent: "center", alignItems: "center", fontSize: 80 }}>
    TripReel POC
  </AbsoluteFill>
);

export const RemotionRoot: React.FC = () => (
  <Composition id="Hello" component={Hello} durationInFrames={60} fps={30} width={1080} height={1920} />
);
