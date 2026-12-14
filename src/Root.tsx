import { Composition } from "remotion";
import { MemoryFilm } from "./render/MemoryFilm";
import { JobFilm, calculateJobMetadata } from "./render/JobFilm";
import { compileEditPlan } from "./editplan/compile";
import { validateEditPlan } from "./editplan/validate";
import { loadBeatMap } from "./editplan/beatmap";
import plan from "../assets/private/editplan.json";
import beatmapJson from "../assets/private/beatmap.json";
import mediaMap from "../assets/private/mediamap.json";

export const RemotionRoot: React.FC = () => {
  const editPlan = validateEditPlan(plan);
  const beats = loadBeatMap(beatmapJson).beats;
  const film = compileEditPlan(editPlan, beats);
  const map = mediaMap as Record<string, string>;
  return (
    <>
      {/* Fixed Phase-0 demo composition. */}
      <Composition
        id="MemoryFilm"
        component={MemoryFilm}
        durationInFrames={film.totalFrames}
        fps={editPlan.fps}
        width={editPlan.width}
        height={editPlan.height}
        defaultProps={{ film, mediaMap: map, musicSrc: editPlan.music, watermark: true }}
      />
      {/* Props-driven composition the render worker targets (one job per render). */}
      <Composition
        id="MemoryFilmJob"
        component={JobFilm}
        calculateMetadata={calculateJobMetadata}
        durationInFrames={film.totalFrames}
        fps={editPlan.fps}
        width={editPlan.width}
        height={editPlan.height}
        defaultProps={{ editPlan, music: beats, mediaMap: map, musicSrc: editPlan.music, watermark: true, musicStartSec: 0 }}
      />
    </>
  );
};
