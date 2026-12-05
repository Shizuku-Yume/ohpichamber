import type { ESTree } from "@oxlint/plugins";

export function isStringLiteral(node: ESTree.Node | null | undefined): node is ESTree.StringLiteral {
  return node?.type === "Literal" && typeof node.value === "string";
}

export function stringLiteralValue(node: ESTree.Node | null | undefined): string | undefined {
  return isStringLiteral(node) ? node.value : undefined;
}
