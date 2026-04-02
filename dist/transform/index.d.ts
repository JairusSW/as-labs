import type { Parser, Program } from "assemblyscript/dist/assemblyscript.js";
import type binaryen from "assemblyscript/lib/binaryen.js";
import { Transform } from "assemblyscript/dist/transform.js";
export default class LabsTransform extends Transform {
    private readonly transforms;
    constructor();
    afterParse(parser: Parser): Promise<void>;
    afterInitialize(program: Program): Promise<void>;
    afterCompile(module: binaryen.Module): Promise<void>;
}
