import binaryen from "assemblyscript/lib/binaryen.js";
import type { Program, Source } from "assemblyscript/dist/assemblyscript.js";
import { Transform } from "assemblyscript/dist/transform.js";
export default class BranchHintTransform extends Transform {
    private functionHintsByDeclaration;
    private functionHintsByInternalName;
    afterParse(parser: {
        sources: Source[];
    }): void;
    afterInitialize(program: Program): void;
    afterCompile(module: binaryen.Module): void;
    private visitNode;
    private visitFunctionLike;
    private visitConditionalStatement;
}
