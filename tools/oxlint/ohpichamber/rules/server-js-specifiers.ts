import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { stringLiteralValue } from "../shared/literal.ts";

export const serverJsSpecifiersRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require emitted runtime extensions in server TypeScript imports." },
    messages: {
      emittedExtension: "Server TypeScript keeps .js import specifiers so emitted code runs under Node. Use .js for code, including type imports; keep .json, .cjs or .mjs only for an existing runtime asset.",
    },
  },
  createOnce(context) {
    const check = (source: ESTree.Node | null | undefined) => {
      const specifier = stringLiteralValue(source);
      if (specifier === undefined) return;
      if (specifier.startsWith(".") && !/\.(?:js|json|cjs|mjs)$/.test(specifier)) {
        context.report({ node: source, messageId: "emittedExtension" });
      }
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source),
    };
  },
});
