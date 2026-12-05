import { defineRule } from "@oxlint/plugins";

import { isStringLiteral } from "../shared/literal.ts";
import { isTestFile, toPosix } from "../shared/scope.ts";

const RUNTIME_FETCH_ALIAS = "@/lib/runtime-fetch";
const RUNTIME_FETCH_SUFFIX = "/packages/ui/src/lib/runtime-fetch";

const resolvesToRuntimeFetch = (specifier: string, filename: string): boolean => {
  const bare = specifier.replace(/\.[cm]?[jt]sx?$/, "");
  if (bare === RUNTIME_FETCH_ALIAS) return true;
  if (!bare.startsWith("./") && !bare.startsWith("../")) return false;
  const segments = toPosix(filename).split("/").slice(0, -1);
  for (const segment of bare.split("/")) {
    if (segment === "." || segment === "") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`.endsWith(RUNTIME_FETCH_SUFFIX);
};

export const noModuleMocksInTestsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow replacing a module in a test with bun's mock.module().",
    },
    messages: {
      moduleMock:
        "A test that replaces a module checks how the code is wired, so it breaks on every refactor and stays green on a real bug. Pass the dependency in as an argument or prop and hand the test a small fake, or test the pure logic on its own. Behavior that needs the real modules together is proven by a scenario in the running app.",
      runtimeFetchMock:
        "runtime-fetch has a test seam: installFakeRuntimeFetch/resetFakeRuntimeFetch from @/lib/test-runtime-fetch replace the network implementation without a module mock, however the module is spelled.",
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          callee.object.type !== "Identifier" ||
          callee.object.name !== "mock" ||
          callee.property.type !== "Identifier" ||
          callee.property.name !== "module"
        ) {
          return;
        }
        if (!isTestFile(context.filename)) return;
        const specifier = node.arguments[0];
        const runtimeFetch =
          isStringLiteral(specifier) && resolvesToRuntimeFetch(specifier.value, context.filename);
        context.report({ node: callee, messageId: runtimeFetch ? "runtimeFetchMock" : "moduleMock" });
      },
    };
  },
});
