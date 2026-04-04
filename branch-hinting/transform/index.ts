import binaryen from "assemblyscript/lib/binaryen.js";
import {
  CallExpression,
  FunctionDeclaration,
  IdentifierExpression,
  MethodDeclaration,
  Node,
  NodeKind,
  ParenthesizedExpression,
  SourceKind,
} from "assemblyscript/dist/assemblyscript.js";
import type {
  Expression,
  Program,
  Source,
} from "assemblyscript/dist/assemblyscript.js";
import { Transform } from "assemblyscript/dist/transform.js";

type HintValue = 0 | 1;

type HintRecord = {
  value: HintValue;
};

type BranchHintCall = {
  value: HintValue;
  expression: Expression;
};

type BinaryWithSourceMap = {
  binary: Uint8Array;
  sourceMap?: Uint8Array | string | null;
};

type BinaryEmitterResult = Uint8Array | BinaryWithSourceMap;
type BinaryEmitter = (...args: unknown[]) => BinaryEmitterResult;

type ConditionalStatement = {
  condition: Expression;
};

const ANNOTATION_NAME = "@metadata.code.branch_hint";

export default class BranchHintTransform extends Transform {
  private functionHintsByDeclaration = new Map<
    FunctionDeclaration | MethodDeclaration,
    HintRecord[]
  >();
  private functionHintsByInternalName = new Map<string, HintRecord[]>();

  afterParse(parser: { sources: Source[] }): void {
    for (const source of parser.sources) {
      if (source.sourceKind === SourceKind.Library) continue;
      if (source.internalPath.startsWith("~lib/")) continue;
      for (const statement of source.statements) {
        this.visitNode(statement, null);
      }
    }
  }

  afterInitialize(program: Program): void {
    for (const [declaration, hints] of this.functionHintsByDeclaration) {
      const element = program.elementsByDeclaration.get(declaration);
      if (!element || !element.internalName || hints.length === 0) continue;
      this.functionHintsByInternalName.set(element.internalName, hints);
    }
  }

  afterCompile(module: binaryen.Module): void {
    if (this.functionHintsByInternalName.size === 0) return;

    const originalEmitText = module.emitText.bind(module);
    const originalEmitStackIR = (module as binaryen.Module & {
      emitStackIR?: () => string;
    }).emitStackIR?.bind(module);
    const originalEmitBinary = module.emitBinary.bind(module) as BinaryEmitter;
    const getAnnotatedText = (): string => {
      const text = originalEmitText();
      return annotateModuleText(text, this.functionHintsByInternalName);
    };

    module.emitText = (() => {
      return getAnnotatedText();
    }) as typeof module.emitText;

    if (originalEmitStackIR) {
      (module as binaryen.Module & {
        emitStackIR?: () => string;
      }).emitStackIR = () => {
        const text = originalEmitStackIR();
        return annotateModuleText(text, this.functionHintsByInternalName);
      };
    }

    module.emitBinary = ((...args: unknown[]) => {
      const annotatedText = getAnnotatedText();
      const text = originalEmitText();
      if (annotatedText === text) {
        return originalEmitBinary(...args);
      }

      const annotatedModule = binaryen.parseText(annotatedText);
      try {
        return (annotatedModule.emitBinary as BinaryEmitter)(...args);
      } finally {
        annotatedModule.dispose();
      }
    }) as typeof module.emitBinary;
  }

  private visitNode(
    node: Node | Node[] | null | undefined,
    currentFunction: FunctionDeclaration | MethodDeclaration | null,
  ): void {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) this.visitNode(item, currentFunction);
      return;
    }

    switch (node.kind) {
      case NodeKind.FunctionDeclaration:
        this.visitFunctionLike(node as FunctionDeclaration, node as FunctionDeclaration);
        return;
      case NodeKind.MethodDeclaration:
        this.visitFunctionLike(node as MethodDeclaration, node as MethodDeclaration);
        return;
      case NodeKind.If:
        this.visitConditionalStatement(
          node as unknown as ConditionalStatement,
          currentFunction,
          [(node as any).ifTrue, (node as any).ifFalse],
        );
        return;
      case NodeKind.While:
        this.visitConditionalStatement(
          node as unknown as ConditionalStatement,
          currentFunction,
          [(node as any).body],
        );
        return;
      case NodeKind.Do:
        this.visitConditionalStatement(
          node as unknown as ConditionalStatement,
          currentFunction,
          [(node as any).body],
        );
        return;
      case NodeKind.For:
        this.visitConditionalStatement(
          node as unknown as ConditionalStatement,
          currentFunction,
          [(node as any).initializer, (node as any).incrementor, (node as any).body],
        );
        return;
      case NodeKind.Block:
        this.visitNode((node as any).statements, currentFunction);
        return;
      case NodeKind.Switch:
        this.visitNode((node as any).condition, currentFunction);
        this.visitNode((node as any).cases, currentFunction);
        return;
      case NodeKind.SwitchCase:
        this.visitNode((node as any).label, currentFunction);
        this.visitNode((node as any).statements, currentFunction);
        return;
      case NodeKind.Expression:
        this.visitNode((node as any).expression, currentFunction);
        return;
      case NodeKind.Return:
        this.visitNode((node as any).value, currentFunction);
        return;
      case NodeKind.Variable:
        this.visitNode((node as any).declarations, currentFunction);
        return;
      case NodeKind.VariableDeclaration:
        this.visitNode((node as any).initializer, currentFunction);
        return;
      case NodeKind.Call:
        this.visitNode((node as any).expression, currentFunction);
        this.visitNode((node as any).args, currentFunction);
        return;
      case NodeKind.Binary:
        this.visitNode((node as any).left, currentFunction);
        this.visitNode((node as any).right, currentFunction);
        return;
      case NodeKind.UnaryPrefix:
      case NodeKind.UnaryPostfix:
      case NodeKind.Parenthesized:
      case NodeKind.Assertion:
        this.visitNode((node as any).operand ?? (node as any).expression, currentFunction);
        return;
      case NodeKind.Ternary:
        this.visitNode((node as any).condition, currentFunction);
        this.visitNode((node as any).ifThen, currentFunction);
        this.visitNode((node as any).ifElse, currentFunction);
        return;
      case NodeKind.ForOf:
        this.visitNode((node as any).variable, currentFunction);
        this.visitNode((node as any).iterable, currentFunction);
        this.visitNode((node as any).body, currentFunction);
        return;
      case NodeKind.Try:
        this.visitNode((node as any).bodyStatements, currentFunction);
        this.visitNode((node as any).catchStatements, currentFunction);
        this.visitNode((node as any).finallyStatements, currentFunction);
        return;
      case NodeKind.Throw:
        this.visitNode((node as any).value, currentFunction);
        return;
      case NodeKind.Void:
        this.visitNode((node as any).expression, currentFunction);
        return;
      default:
        return;
    }
  }

  private visitFunctionLike(
    node: FunctionDeclaration | MethodDeclaration,
    declaration: FunctionDeclaration | MethodDeclaration,
  ): void {
    if (!node.body) return;
    this.visitNode(node.body, declaration);
  }

  private visitConditionalStatement(
    node: ConditionalStatement,
    currentFunction: FunctionDeclaration | MethodDeclaration | null,
    extraChildren: Array<Node | Node[] | null | undefined>,
  ): void {
    if (!currentFunction) return;

    const hint = unwrapHint(node.condition);
    if (hint) {
      node.condition = hint.expression;
      let hints = this.functionHintsByDeclaration.get(currentFunction);
      if (!hints) {
        hints = [];
        this.functionHintsByDeclaration.set(currentFunction, hints);
      }
      hints.push({ value: hint.value });
    } else {
      this.visitNode(node.condition, currentFunction);
    }

    for (const child of extraChildren) {
      this.visitNode(child, currentFunction);
    }
  }
}

function unwrapHint(expression: Expression): BranchHintCall | null {
  let current: Expression = expression;
  while (current instanceof ParenthesizedExpression) {
    current = current.expression;
  }
  if (!(current instanceof CallExpression)) return null;

  const callee = current.expression;
  if (!(callee instanceof IdentifierExpression)) return null;
  if (current.args.length !== 1) return null;

  if (callee.text === "likely") {
    return { value: 1, expression: current.args[0] };
  }
  if (callee.text === "unlikely") {
    return { value: 0, expression: current.args[0] };
  }
  return null;
}

function annotateModuleText(
  text: string,
  functionHintsByInternalName: Map<string, HintRecord[]>,
): string {
  const lines = text.split("\n");
  const annotated: string[] = [];
  let currentFunctionName: string | null = null;
  let currentHints: HintRecord[] | null = null;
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
      annotated.push(
        `${line.slice(0, line.length - trimmed.length)}(${ANNOTATION_NAME} "${encodeHintValue(currentHints[hintIndex].value)}")`,
      );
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

function matchFunctionName(line: string): string | null {
  const match = line.match(/^\(func(?:\s+(\$[^\s()]+))?/);
  return match?.[1] ?? null;
}

function isHintableInstruction(line: string): boolean {
  return (
    line.startsWith("(if") ||
    line.startsWith("(br_if ") ||
    line === "if" ||
    line.startsWith("if ") ||
    line === "br_if" ||
    line.startsWith("br_if ")
  );
}

function encodeHintValue(value: HintValue): string {
  return value === 1 ? "\\01" : "\\00";
}

function countParensDelta(line: string): number {
  let delta = 0;
  for (const ch of line) {
    if (ch === "(") delta++;
    else if (ch === ")") delta--;
  }
  return delta;
}
