import { CalculateMetadataFunction } from "remotion";
import { EditPlan } from "../editplan/types";
import { validateEditPlan } from "../editplan/validate";
import { compileEditPlan } from "../editplan/compile";
import { BeatInput } from "../editplan/beatmap";
import { MemoryFilm } from "./MemoryFilm";

// Props-driven composition for RENDERING A JOB (vs the fixed Phase-0 demo composition).
// The worker passes a job's EditPlan + beat map + media map as input props; we compile to
// the beat-locked film here so timing/duration come straight from the contract. This is
// the composition `scripts/render-film.mjs` (and the API render worker) target.
export interface JobFilmProps {
  editPlan: EditPlan;
  // Bare beats (number[]) or a full MusicMap (enables phrase-aware cutting + out-point).
  music: BeatInput;
  mediaMap: Record<string, string>;
  musicSrc: string;
  watermark: boolean;
  // In-point (seconds) into the track from the highlight picker (chorus/hook). Default 0.
  musicStartSec?: number;
  // Remotion requires composition props to be index-signature compatible.
  [key: string]: unknown;
}

export const JobFilm: React.FC<JobFilmProps> = ({ editPlan, music, mediaMap, musicSrc, watermark, musicStartSec }) => {
  const film = compileEditPlan(validateEditPlan(editPlan), music);
  return (
    <MemoryFilm
      film={film} mediaMap={mediaMap} musicSrc={musicSrc || editPlan.music}
      watermark={watermark} musicStartSec={musicStartSec}
    />
  );
};

// Duration/fps/dimensions are derived from the compiled film so the render is exactly as
// long as the plan dictates (no manual frame counts).
export const calculateJobMetadata: CalculateMetadataFunction<JobFilmProps> = ({ props }) => {
  const editPlan = validateEditPlan(props.editPlan);
  const film = compileEditPlan(editPlan, props.music);
  return {
    durationInFrames: film.totalFrames,
    fps: editPlan.fps,
    width: editPlan.width,
    height: editPlan.height,
  };
};
