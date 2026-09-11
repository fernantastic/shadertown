import { Experiment } from "@fernantastic/shaderlibrary/Experiment";
import type { ExperimentContext } from "@fernantastic/shaderlibrary/Experiment";
import frag from "./shader.frag?raw";

export default class Sketch extends Experiment {
  static readonly sketchParams = {
    ...Experiment.sketchParams,
    draft: false,
    date: "20260727",
    category: "landscape",
    name: "basic",
    desc: "",
  };

  private ctx!: ExperimentContext;

  init(ctx: ExperimentContext): void {
    this.ctx = ctx;
    ctx.canvas.loadShader(frag);
  }

  update(_time: number, _delta: number): void {
    void this.ctx;
  }
}
