import { Composition, staticFile } from "remotion";
import { MemoryFilm } from "./render/MemoryFilm";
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
  return (
    <Composition
      id="MemoryFilm"
      component={MemoryFilm}
      durationInFrames={film.totalFrames}
      fps={editPlan.fps}
      width={editPlan.width}
      height={editPlan.height}
      defaultProps={{ film, mediaMap: mediaMap as Record<string,string>, musicSrc: editPlan.music, watermark: true }}
    />
  );
};
