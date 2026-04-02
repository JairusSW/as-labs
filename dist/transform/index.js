import { Transform } from "assemblyscript/dist/transform.js";
import BranchHintingTransform from "../branch-hinting/transform/index.js";
export default class LabsTransform extends Transform {
    transforms;
    constructor() {
        super();
        this.transforms = [new BranchHintingTransform()];
    }
    async afterParse(parser) {
        for (const transform of this.transforms) {
            await transform.afterParse?.(parser);
        }
    }
    async afterInitialize(program) {
        for (const transform of this.transforms) {
            await transform.afterInitialize?.(program);
        }
    }
    async afterCompile(module) {
        for (const transform of this.transforms) {
            await transform.afterCompile?.(module);
        }
    }
}
//# sourceMappingURL=index.js.map