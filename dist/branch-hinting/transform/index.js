import binaryen from "assemblyscript/lib/binaryen.js";
import { CallExpression, IdentifierExpression, ParenthesizedExpression, } from "assemblyscript/dist/assemblyscript.js";
import { Transform } from "assemblyscript/dist/transform.js";
const ANNOTATION_NAME = "@metadata.code.branch_hint";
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
        const originalEmitText = module.emitText.bind(module);
        const originalEmitStackIR = module.emitStackIR?.bind(module);
        const originalEmitBinary = module.emitBinary.bind(module);
        const getAnnotatedText = () => {
            const text = originalEmitText();
            return annotateModuleText(text, this.functionHintsByInternalName);
        };
        module.emitText = (() => {
            return getAnnotatedText();
        });
        if (originalEmitStackIR) {
            module.emitStackIR = () => {
                const text = originalEmitStackIR();
                return annotateModuleText(text, this.functionHintsByInternalName);
            };
        }
        module.emitBinary = ((...args) => {
            const annotatedText = getAnnotatedText();
            const text = originalEmitText();
            if (annotatedText === text) {
                return originalEmitBinary(...args);
            }
            const annotatedModule = binaryen.parseText(annotatedText);
            try {
                return annotatedModule.emitBinary(...args);
            }
            finally {
                annotatedModule.dispose();
            }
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
function annotateModuleText(text, functionHintsByInternalName) {
    const lines = text.split("\n");
    const annotated = [];
    let currentFunctionName = null;
    let currentHints = null;
    let hintIndex = 0;
    let depth = 0;
    let functionDepth = 0;
    let changed = false;
    for (const line of lines) {
        const trimmed = line.trimStart();
        if (currentFunctionName == null) {
            const funcName = matchFunctionName(trimmed);
            if (funcName) {
                currentFunctionName = funcName;
                currentHints = functionHintsByInternalName.get(funcName.slice(1)) ?? null;
                hintIndex = 0;
                functionDepth = depth;
            }
        }
        if (currentHints && hintIndex < currentHints.length && isHintableInstruction(trimmed)) {
            annotated.push(`${line.slice(0, line.length - trimmed.length)}(${ANNOTATION_NAME} "${encodeHintValue(currentHints[hintIndex].value)}")`);
            hintIndex++;
            changed = true;
        }
        annotated.push(line);
        depth += countParensDelta(line);
        if (currentFunctionName != null && depth <= functionDepth) {
            currentFunctionName = null;
            currentHints = null;
            hintIndex = 0;
        }
    }
    return changed ? annotated.join("\n") : text;
}
function matchFunctionName(line) {
    const match = line.match(/^\(func(?:\s+(\$[^\s()]+))?/);
    return match?.[1] ?? null;
}
function isHintableInstruction(line) {
    return (line.startsWith("(if") ||
        line.startsWith("(br_if ") ||
        line === "if" ||
        line.startsWith("if ") ||
        line === "br_if" ||
        line.startsWith("br_if "));
}
function encodeHintValue(value) {
    return value === 1 ? "\\01" : "\\00";
}
function countParensDelta(line) {
    let delta = 0;
    for (const ch of line) {
        if (ch === "(")
            delta++;
        else if (ch === ")")
            delta--;
    }
    return delta;
}
//# sourceMappingURL=index.js.map