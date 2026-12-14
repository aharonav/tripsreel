import { AbsoluteFill, Audio, Sequence, Series, useCurrentFrame, interpolate, getRemotionEnvironment } from "remotion";
import { asset } from "./asset";

// AUDIO IS RENDER-ONLY. In the browser Player, Remotion-managed audio proved unfixable on
// phones: the HTML5 path force-seeks the element whenever it drifts >0.45s off the timeline
// (heard as constant skipping), and the WebCodecs path slowed down and froze on real devices.
// So the composition stays SILENT in the Player — the editor drives the soundtrack itself with
// a free-running <audio> element (rate locked at 1.0, only nudged on play/pause/seek/loop),
// which can stutter visuals at worst but can never bend the music. The mp4 render keeps the
// full audio pipeline (bed + nat-sound + ducking) exactly as before.
import { CompiledFilm } from "../editplan/compile";
import { KenBurnsImage } from "./KenBurnsImage";
import { VideoSegment } from "./VideoSegment";
import { Caption } from "./Caption";
import { TitleCard } from "./TitleCard";
import { ClosingLine } from "./ClosingLine";
import { OpenerTitle } from "./OpenerTitle";
import { Confetti } from "./Confetti";
import { musicVolumeAt, endFadeMultiplier, NatWindow } from "./audiomix";
import { lookFor } from "./looks";

// White flash for the drop "boom" — bright on the beat, gone in ~10 frames.
const Flash: React.FC = () => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 2, 10], [0, 0.9, 0], { extrapolateRight: "clamp" });
  return <AbsoluteFill style={{ backgroundColor: "white", opacity }} />;
};

export const MemoryFilm: React.FC<{
  film: CompiledFilm; mediaMap: Record<string, string>; musicSrc: string; watermark: boolean;
  // In-point (seconds) into the track — set by the highlight picker so the bed starts on the
  // chorus/hook ("פזמון") instead of the intro. Default 0 (play from the start).
  musicStartSec?: number;
}> = ({ film, mediaMap, musicSrc, watermark, musicStartSec }) => {
  // Nat-sound windows (absolute timeline frames) — drive the music-bed ducking so the
  // diegetic audio (a video's own sound or a voice note) sits on top of the music.
  const natWindows: NatWindow[] = film.segments
    .filter((s) => s.natSound)
    .map((s) => ({
      start: s.startFrame,
      end: s.startFrame + s.durationFrames,
      duckTo: s.natSound!.duckMusicTo ?? 0.2,
    }));

  const fadeFrames = film.musicFadeFrames ?? 0;
  const look = lookFor(film.template);
  // How long the opening title overlay holds. Beat-snapped by the compiler; the 2.6s fallback only
  // applies to films compiled before openTitleFrames existed.
  const openFrames = film.openTitle
    ? (film.openTitleFrames ?? Math.min(Math.round(2.6 * film.fps), film.totalFrames))
    : 0;

  const isRendering = getRemotionEnvironment().isRendering;

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {/* Music bed (RENDER ONLY — see the audio note above): starts at the chosen highlight
          (chorus in-point), ducks under nat-sound, and resolves with an end fade so the melody
          finishes cleanly at the out-point. */}
      {isRendering && (
        <Audio
          src={asset(musicSrc)}
          startFrom={Math.round((musicStartSec ?? 0) * film.fps)}
          volume={(f) => musicVolumeAt(f, natWindows) * endFadeMultiplier(f, film.totalFrames, fadeFrames)}
        />
      )}

      {/* Voice-note / external nat-sound overlays, each in its segment's window (render only). */}
      {isRendering && film.segments.map((s, i) =>
        s.natSound?.mediaId ? (
          <Sequence key={`ns${i}`} from={s.startFrame} durationInFrames={s.durationFrames}>
            <Audio src={asset(mediaMap[s.natSound.mediaId])} volume={s.natSound.gain ?? 1} />
          </Sequence>
        ) : null,
      )}

      {/* premountFor: in the browser Player, mount each shot ~1.5s early (invisible) so its
          image is fetched AND decoded before it's on screen — otherwise every cut flashes
          blank while the JPEG loads. A no-op for the mp4 render, which awaits assets anyway. */}
      <Series>
        {film.segments.map((s, i) => (
          <Series.Sequence durationInFrames={s.durationFrames} key={i} premountFor={Math.round(1.5 * film.fps)}>
            {s.closingLine ? (
              <ClosingLine text={s.closingLine} durationFrames={s.durationFrames} url={s.title?.url} bg={look.titleBg} accent={look.accent} />
            ) : s.title ? (
              <TitleCard title={s.title.title} subtitle={s.title.subtitle} url={s.title.url} bg={look.titleBg} accent={look.accent} />
            ) : (
              <>
                {s.mediaType === "video" ? (
                  // Video carries its own motion; play its audio only when nat-sound
                  // features it (compile sets mute=false in that case).
                  <VideoSegment
                    src={asset(mediaMap[s.mediaId])}
                    fps={film.fps}
                    trimStartSec={s.trimStartSec}
                    speed={s.speed}
                    muted={s.mute ?? true}
                  />
                ) : (
                  <KenBurnsImage src={asset(mediaMap[s.mediaId])} kind={s.kenBurns} durationFrames={s.durationFrames} punch={s.boom} buildup={s.buildup} fit={s.fit} focusX={s.focusX} focusY={s.focusY} zoomFocus={s.zoomFocus} sweep={s.sweep} />
                )}
                {s.boom && <Flash />}
                {s.boom && <Confetti />}
                {s.caption && (() => {
                  // Don't stack a chat caption under the opening title — two blocks of text at once
                  // splits attention exactly when the open should land. Hold it until the title has
                  // released, and drop it entirely if this shot is over before that happens.
                  const delay = Math.max(0, openFrames - s.startFrame);
                  const remain = s.durationFrames - delay;
                  if (remain <= 0) return null;
                  return (
                    <Sequence from={delay} durationInFrames={remain}>
                      <Caption text={s.caption.text} style={s.caption.style} sender={s.caption.sender} time={s.caption.time} />
                    </Sequence>
                  );
                })()}
              </>
            )}
          </Series.Sequence>
        ))}
      </Series>

      {/* Opener title — a transparent overlay on the opening ~2.5s (the hook plays underneath). */}
      {film.openTitle && (
        <Sequence from={0} durationInFrames={openFrames}>
          <OpenerTitle title={film.openTitle.title} subtitle={film.openTitle.subtitle} durationFrames={openFrames} accent={look.accent} />
        </Sequence>
      )}

      {/* Per-template color grade + vignette — the look that distinguishes the templates. */}
      <AbsoluteFill style={{ backgroundColor: look.grade, opacity: look.gradeOpacity, mixBlendMode: look.gradeBlend, pointerEvents: "none" }} />
      {look.vignette > 0 && (
        <AbsoluteFill style={{ background: `radial-gradient(circle at 50% 45%, transparent 55%, rgba(0,0,0,${look.vignette}) 100%)`, pointerEvents: "none" }} />
      )}

      {watermark && (
        // Sit in the UPPER third, not dead-center: the center is where faces — and the closing
        // card's line — live, and a centered mark printed straight over them (it overlapped the
        // sign-off text). The upper third is usually sky/background, so the proxy mark stays legible
        // without covering the moment.
        <AbsoluteFill style={{ justifyContent: "flex-start", alignItems: "center", paddingTop: "12%", pointerEvents: "none" }}>
          <div style={{ color: "rgba(255,255,255,0.28)", fontSize: 34, fontWeight: 700, letterSpacing: ".02em", textShadow: "0 1px 6px rgba(0,0,0,.4)" }}>TripsReel</div>
        </AbsoluteFill>
      )}

      {/* Small music attribution at the very bottom over the final ~3s (CC-BY tracks only). */}
      {film.musicCredit && (
        <Sequence from={Math.max(0, film.totalFrames - Math.round(3 * film.fps))}>
          <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: 22, pointerEvents: "none" }}>
            <div style={{ color: "rgba(255,255,255,0.55)", fontSize: 15, fontWeight: 500, letterSpacing: ".01em", textShadow: "0 1px 3px rgba(0,0,0,.6)" }}>{film.musicCredit}</div>
          </AbsoluteFill>
        </Sequence>
      )}
    </AbsoluteFill>
  );
};
