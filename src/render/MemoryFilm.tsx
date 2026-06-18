import { AbsoluteFill, Audio, Series, staticFile, useCurrentFrame, interpolate } from "remotion";
import { CompiledFilm } from "../editplan/compile";
import { KenBurnsImage } from "./KenBurnsImage";
import { Caption } from "./Caption";
import { TitleCard } from "./TitleCard";
import { Confetti } from "./Confetti";

// White flash for the drop "boom" — bright on the beat, gone in ~10 frames.
const Flash: React.FC = () => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 2, 10], [0, 0.9, 0], { extrapolateRight: "clamp" });
  return <AbsoluteFill style={{ backgroundColor: "white", opacity }} />;
};

export const MemoryFilm: React.FC<{
  film: CompiledFilm; mediaMap: Record<string, string>; musicSrc: string; watermark: boolean;
}> = ({ film, mediaMap, musicSrc, watermark }) => (
  <AbsoluteFill style={{ backgroundColor: "black" }}>
    <Audio src={staticFile(musicSrc)} />
    <Series>
      {film.segments.map((s, i) => (
        <Series.Sequence durationInFrames={s.durationFrames} key={i}>
          {s.title ? (
            <TitleCard title={s.title.title} subtitle={s.title.subtitle} url={s.title.url} />
          ) : (
            <>
              <KenBurnsImage src={staticFile(mediaMap[s.mediaId])} kind={s.kenBurns} durationFrames={s.durationFrames} punch={s.boom} buildup={s.buildup} />
              {s.boom && <Flash />}
              {s.boom && <Confetti />}
              {s.caption && <Caption text={s.caption.text} style={s.caption.style} sender={s.caption.sender} time={s.caption.time} />}
            </>
          )}
        </Series.Sequence>
      ))}
    </Series>
    {watermark && (
      <AbsoluteFill style={{ justifyContent: "center", alignItems: "center" }}>
        <div style={{ color: "rgba(255,255,255,0.35)", fontSize: 40, fontWeight: 700 }}>TripReel</div>
      </AbsoluteFill>
    )}
  </AbsoluteFill>
);
