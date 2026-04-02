import { decode } from "@webassemblyjs/wasm-parser";
import { CallExpression, IdentifierExpression, ParenthesizedExpression, getFunctionName, } from "assemblyscript/dist/assemblyscript.js";
import { Transform } from "assemblyscript/dist/transform.js";
const CUSTOM_SECTION_NAME = "metadata.code.branch_hint";
export default class BranchHintTransform extends Transform {
    functionHintsByDeclaration = new Map();
    functionHintsByInternalName = new Map();
    afterParse(parser) {
        for (const source of parser.sources) {
            if (source.sourceKind === 2 /* SourceKind.Library */)
                continue;
            if (source.internalPath.startsWith("~lib/"))
                continue;
            for (const statement of source.statements) {
                this.visitNode(statement, null);
            }
        }
    }
    afterInitialize(program) {
        for (const [declaration, hints] of this.functionHintsByDeclaration) {
            const element = program.elementsByDeclaration.get(declaration);
            if (!element || !element.internalName || hints.length === 0)
                continue;
            this.functionHintsByInternalName.set(element.internalName, hints);
        }
    }
    afterCompile(module) {
        if (this.functionHintsByInternalName.size === 0)
            return;
        const originalEmitBinary = module.emitBinary.bind(module);
        module.emitBinary = ((...args) => {
            const result = originalEmitBinary(...args);
            result.binary = injectBranchHints(result.binary, module, this.functionHintsByInternalName);
            return result;
        });
    }
    visitNode(node, currentFunction) {
        if (!node)
            return;
        if (Array.isArray(node)) {
            for (const item of node)
                this.visitNode(item, currentFunction);
            return;
        }
        switch (node.kind) {
            case 55 /* NodeKind.FunctionDeclaration */:
                this.visitFunctionLike(node, node);
                return;
            case 58 /* NodeKind.MethodDeclaration */:
                this.visitFunctionLike(node, node);
                return;
            case 41 /* NodeKind.If */:
                this.visitConditionalStatement(node, currentFunction, [node.ifTrue, node.ifFalse]);
                return;
            case 49 /* NodeKind.While */:
                this.visitConditionalStatement(node, currentFunction, [node.body]);
                return;
            case 33 /* NodeKind.Do */:
                this.visitConditionalStatement(node, currentFunction, [node.body]);
                return;
            case 39 /* NodeKind.For */:
                this.visitConditionalStatement(node, currentFunction, [node.initializer, node.incrementor, node.body]);
                return;
            case 30 /* NodeKind.Block */:
                this.visitNode(node.statements, currentFunction);
                return;
            case 44 /* NodeKind.Switch */:
                this.visitNode(node.condition, currentFunction);
                this.visitNode(node.cases, currentFunction);
                return;
            case 64 /* NodeKind.SwitchCase */:
                this.visitNode(node.label, currentFunction);
                this.visitNode(node.statements, currentFunction);
                return;
            case 38 /* NodeKind.Expression */:
                this.visitNode(node.expression, currentFunction);
                return;
            case 43 /* NodeKind.Return */:
                this.visitNode(node.value, currentFunction);
                return;
            case 47 /* NodeKind.Variable */:
                this.visitNode(node.declarations, currentFunction);
                return;
            case 61 /* NodeKind.VariableDeclaration */:
                this.visitNode(node.initializer, currentFunction);
                return;
            case 9 /* NodeKind.Call */:
                this.visitNode(node.expression, currentFunction);
                this.visitNode(node.args, currentFunction);
                return;
            case 8 /* NodeKind.Binary */:
                this.visitNode(node.left, currentFunction);
                this.visitNode(node.right, currentFunction);
                return;
            case 28 /* NodeKind.UnaryPrefix */:
            case 27 /* NodeKind.UnaryPostfix */:
            case 20 /* NodeKind.Parenthesized */:
            case 7 /* NodeKind.Assertion */:
                this.visitNode(node.operand ?? node.expression, currentFunction);
                return;
            case 22 /* NodeKind.Ternary */:
                this.visitNode(node.condition, currentFunction);
                this.visitNode(node.ifThen, currentFunction);
                this.visitNode(node.ifElse, currentFunction);
                return;
            case 40 /* NodeKind.ForOf */:
                this.visitNode(node.variable, currentFunction);
                this.visitNode(node.iterable, currentFunction);
                this.visitNode(node.body, currentFunction);
                return;
            case 46 /* NodeKind.Try */:
                this.visitNode(node.bodyStatements, currentFunction);
                this.visitNode(node.catchStatements, currentFunction);
                this.visitNode(node.finallyStatements, currentFunction);
                return;
            case 45 /* NodeKind.Throw */:
                this.visitNode(node.value, currentFunction);
                return;
            case 48 /* NodeKind.Void */:
                this.visitNode(node.expression, currentFunction);
                return;
            default:
                return;
        }
    }
    visitFunctionLike(node, declaration) {
        if (!node.body)
            return;
        this.visitNode(node.body, declaration);
    }
    visitConditionalStatement(node, currentFunction, extraChildren) {
        if (!currentFunction)
            return;
        const hint = unwrapHint(node.condition);
        if (hint) {
            node.condition = hint.expression;
            let hints = this.functionHintsByDeclaration.get(currentFunction);
            if (!hints) {
                hints = [];
                this.functionHintsByDeclaration.set(currentFunction, hints);
            }
            hints.push({ value: hint.value });
        }
        else {
            this.visitNode(node.condition, currentFunction);
        }
        for (const child of extraChildren) {
            this.visitNode(child, currentFunction);
        }
    }
}
function unwrapHint(expression) {
    let current = expression;
    while (current instanceof ParenthesizedExpression) {
        current = current.expression;
    }
    if (!(current instanceof CallExpression))
        return null;
    const callee = current.expression;
    if (!(callee instanceof IdentifierExpression))
        return null;
    if (current.args.length !== 1)
        return null;
    if (callee.text === "likely") {
        return { value: 1, expression: current.args[0] };
    }
    if (callee.text === "unlikely") {
        return { value: 0, expression: current.args[0] };
    }
    return null;
}
function injectBranchHints(binary, module, functionHintsByInternalName) {
    const importedFunctionCount = countImportedFunctions(binary);
    const functionOrder = [];
    for (let i = 0, n = module.getNumFunctions(); i < n; i++) {
        const name = getFunctionName(module.getFunctionByIndex(i));
        functionOrder.push(name ?? "");
    }
    const conditionalOffsets = collectConditionalOffsets(binary);
    const functionHints = [];
    for (let definedIndex = 0; definedIndex < conditionalOffsets.length; definedIndex++) {
        const internalName = functionOrder[importedFunctionCount + definedIndex];
        const wanted = functionHintsByInternalName.get(internalName);
        if (!wanted || wanted.length === 0)
            continue;
        const available = conditionalOffsets[definedIndex] || [];
        const matched = [];
        const count = Math.min(wanted.length, available.length);
        for (let i = 0; i < count; i++) {
            matched.push({
                offset: available[i],
                value: wanted[i].value,
            });
        }
        if (matched.length === 0)
            continue;
        functionHints.push({
            functionIndex: importedFunctionCount + definedIndex,
            hints: matched,
        });
    }
    if (functionHints.length === 0)
        return binary;
    const payload = encodeBranchHintPayload(functionHints);
    const customSection = encodeCustomSection(CUSTOM_SECTION_NAME, payload);
    return insertCustomSectionBeforeCode(binary, customSection, CUSTOM_SECTION_NAME);
}
function countImportedFunctions(binary) {
    const sections = parseSections(binary);
    const importSection = sections.find((section) => section.id === 2);
    if (!importSection)
        return 0;
    let offset = importSection.payloadOffset;
    const end = importSection.end;
    const countInfo = readU32(binary, offset);
    offset = countInfo.nextOffset;
    let functionImports = 0;
    for (let i = 0; i < countInfo.value && offset < end; i++) {
        const moduleName = readName(binary, offset);
        offset = moduleName.nextOffset;
        const fieldName = readName(binary, offset);
        offset = fieldName.nextOffset;
        const kind = binary[offset++];
        switch (kind) {
            case 0:
                functionImports++;
                offset = readU32(binary, offset).nextOffset;
                break;
            case 1:
                offset = skipTableType(binary, offset);
                break;
            case 2:
                offset = skipMemoryType(binary, offset);
                break;
            case 3:
                offset = skipGlobalType(binary, offset);
                break;
            case 4:
                offset = skipTagType(binary, offset);
                break;
            default:
                throw new Error(`Unsupported import kind ${kind}`);
        }
    }
    return functionImports;
}
function collectConditionalOffsets(binary) {
    const ast = decode(binary, {
        dump: false,
        ignoreCodeSection: false,
        ignoreDataSection: true,
    });
    const functions = [];
    walk(ast, (node) => {
        if (node?.type === "Func") {
            functions.push(node);
        }
    });
    return functions.map((func) => {
        const bodySize = readU32(binary, func.loc.start.column);
        const localsOffset = bodySize.nextOffset;
        const offsets = [];
        walk(func.body, (node) => {
            if (!node || !node.loc)
                return;
            if (node.type === "IfInstruction") {
                offsets.push(node.loc.start.column - localsOffset - 1);
            }
            else if (node.type === "Instr" && node.id === "br_if") {
                offsets.push(node.loc.start.column - localsOffset);
            }
        });
        return offsets.filter((offset) => offset >= 0);
    });
}
function walk(node, visit) {
    if (!node || typeof node !== "object")
        return;
    if (Array.isArray(node)) {
        for (const item of node)
            walk(item, visit);
        return;
    }
    visit(node);
    for (const [key, value] of Object.entries(node)) {
        if (key === "loc")
            continue;
        walk(value, visit);
    }
}
function encodeBranchHintPayload(functionHints) {
    const bytes = [];
    writeU32(bytes, functionHints.length);
    for (const { functionIndex, hints } of functionHints) {
        writeU32(bytes, functionIndex);
        writeU32(bytes, hints.length);
        for (const hint of hints) {
            writeU32(bytes, hint.offset);
            writeU32(bytes, 1);
            writeU32(bytes, hint.value);
        }
    }
    return Uint8Array.from(bytes);
}
function encodeCustomSection(name, payload) {
    const nameBytes = new TextEncoder().encode(name);
    const contents = [];
    writeU32(contents, nameBytes.length);
    contents.push(...nameBytes);
    contents.push(...payload);
    const section = [];
    section.push(0);
    writeU32(section, contents.length);
    section.push(...contents);
    return Uint8Array.from(section);
}
function insertCustomSectionBeforeCode(binary, customSection, sectionName) {
    const sections = parseSections(binary);
    const filtered = sections.filter((section) => {
        if (section.id !== 0)
            return true;
        return readCustomSectionName(binary, section) !== sectionName;
    });
    const codeSection = filtered.find((section) => section.id === 10);
    if (!codeSection) {
        throw new Error("WebAssembly module has no code section");
    }
    const output = [];
    output.push(...binary.slice(0, 8));
    for (const section of filtered) {
        if (section.start === codeSection.start) {
            output.push(...customSection);
        }
        output.push(...binary.slice(section.start, section.end));
    }
    return Uint8Array.from(output);
}
function parseSections(binary) {
    const sections = [];
    let offset = 8;
    while (offset < binary.length) {
        const start = offset;
        const id = binary[offset++];
        const size = readU32(binary, offset);
        offset = size.nextOffset;
        const payloadOffset = offset;
        const end = payloadOffset + size.value;
        sections.push({
            id,
            start,
            payloadOffset,
            end,
        });
        offset = end;
    }
    return sections;
}
function readCustomSectionName(binary, section) {
    const name = readName(binary, section.payloadOffset);
    return name.value;
}
function readName(binary, offset) {
    const length = readU32(binary, offset);
    const start = length.nextOffset;
    const end = start + length.value;
    return {
        value: new TextDecoder().decode(binary.slice(start, end)),
        nextOffset: end,
    };
}
function readU32(binary, offset) {
    let value = 0;
    let shift = 0;
    let current = offset;
    while (true) {
        const byte = binary[current++];
        value |= (byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) {
            return { value: value >>> 0, nextOffset: current };
        }
        shift += 7;
    }
}
function skipTableType(binary, offset) {
    offset = skipReferenceType(binary, offset);
    return skipLimits(binary, offset);
}
function skipMemoryType(binary, offset) {
    return skipLimits(binary, offset);
}
function skipGlobalType(binary, offset) {
    offset = skipValueType(binary, offset);
    return offset + 1;
}
function skipTagType(binary, offset) {
    offset += 1;
    return readU32(binary, offset).nextOffset;
}
function skipLimits(binary, offset) {
    const flags = binary[offset++];
    offset = readU32(binary, offset).nextOffset;
    if (flags & 0x01) {
        offset = readU32(binary, offset).nextOffset;
    }
    if (flags & 0x04) {
        offset = readU32(binary, offset).nextOffset;
    }
    return offset;
}
function skipReferenceType(binary, offset) {
    const type = binary[offset];
    if (type === 0x63 || type === 0x64) {
        return offset + 1;
    }
    return skipHeapType(binary, offset + 1);
}
function skipValueType(binary, offset) {
    const type = binary[offset];
    if (type === 0x7f ||
        type === 0x7e ||
        type === 0x7d ||
        type === 0x7c ||
        type === 0x7b ||
        type === 0x70 ||
        type === 0x6f) {
        return offset + 1;
    }
    return skipReferenceType(binary, offset);
}
function skipHeapType(binary, offset) {
    const type = binary[offset];
    if (type <= 0x7f)
        return offset + 1;
    return readU32(binary, offset).nextOffset;
}
function writeU32(target, value) {
    let current = value >>> 0;
    do {
        let byte = current & 0x7f;
        current >>>= 7;
        if (current !== 0)
            byte |= 0x80;
        target.push(byte);
    } while (current !== 0);
}
//# sourceMappingURL=index.js.map