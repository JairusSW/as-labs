import type { Parser, Program } from "assemblyscript/dist/assemblyscript.js";
import type binaryen from "assemblyscript/lib/binaryen.js";
import { Transform } from "assemblyscript/dist/transform.js";
import BranchHintingTransform from "../branch-hinting/transform/index.js";

type TransformHook = {
  afterParse?(parser: Parser): void | Promise<void>;
  afterInitialize?(program: Program): void | Promise<void>;
  afterCompile?(module: binaryen.Module): void | Promise<void>;
};

export default class LabsTransform extends Transform {
  private readonly transforms: TransformHook[];

  constructor() {
    super();
    this.transforms = [new BranchHintingTransform()];
  }

  async afterParse(parser: Parser): Promise<void> {
    for (const transform of this.transforms) {
      await transform.afterParse?.(parser);
    }
  }

  async afterInitialize(program: Program): Promise<void> {
    for (const transform of this.transforms) {
      await transform.afterInitialize?.(program);
    }
  }

  async afterCompile(module: binaryen.Module): Promise<void> {
    for (const transform of this.transforms) {
      await transform.afterCompile?.(module);
    }
  }
}
