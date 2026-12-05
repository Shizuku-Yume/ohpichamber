import type { Options } from "@oxlint/plugins";

export type BoundaryRuleOptions = {
	allowInTypeGuards: boolean;
	allowInParsers: readonly string[];
};

type RuleOption = Options[number] | undefined;

function isStringList(value: RuleOption): value is string[] {
	if (!Array.isArray(value)) return false;
	for (const entry of value) {
		if (typeof entry !== "string") return false;
	}
	return true;
}

function isOptionObject(option: RuleOption): option is Extract<RuleOption, Readonly<Record<string, RuleOption>>> {
	return typeof option === "object" && option !== null && !Array.isArray(option);
}

export function readBoundaryOptions(option: RuleOption): BoundaryRuleOptions {
	if (!isOptionObject(option)) {
		return { allowInTypeGuards: false, allowInParsers: [] };
	}
	const allowInParsers = "allowInParsers" in option ? option.allowInParsers : undefined;
	return {
		allowInTypeGuards: "allowInTypeGuards" in option && option.allowInTypeGuards === true,
		allowInParsers: isStringList(allowInParsers) ? allowInParsers : [],
	};
}
