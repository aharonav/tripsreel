import { AbsoluteFill, Audio, Series, staticFile } from "remotion";
import { CompiledFilm } from "../editplan/compile";
import { KenBurnsImage } from "./KenBurnsImage";
import { Caption } from "./Caption";

export const MemoryFilm: React.FC<{
  film: CompiledFilm; mediaMap: Record<string, string>; musicSrc: string; watermark: boolean;
}> = ({ film, mediaMap, musicSrc, watermark }) => (
  <AbsoluteFill style={{ backgroundColor: "black" }}>
    <Audio src={staticFile(musicSrc)} />
    <Series>
      {film.segments.map((s, i) => (
        <Series.Sequence durationInFrames={s.durationFrames} key={i}>
          <KenBurnsImage src={staticFile(mediaMap[s.mediaId])} kind={s.kenBurns} durationFrames={s.durationFrames} />
          {s.caption && <Caption text={s.caption.text} style={s.caption.style} />}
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
