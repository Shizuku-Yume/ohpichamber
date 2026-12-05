import type { Options } from "@oxlint/plugins";

export type BoundaryRuleOptions = {
	allowInTypeGuards: boolean;
	allowInParsers: readonly string[];
};

type RuleOption = Options[number] | undefined;

function isStringList(value: RuleOption): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

export function readBoundaryOptions(option: RuleOption): BoundaryRuleOptions {
	if (typeof option !== "object" || option === null || Array.isArray(option)) {
		return { allowInTypeGuards: false, allowInParsers: [] };
	}
	const allowInParsers = "allowInParsers" in option ? option.allowInParsers : undefined;
	return {
		allowInTypeGuards: "allowInTypeGuards" in option && option.allowInTypeGuards === true,
		allowInParsers: isStringList(allowInParsers) ? allowInParsers : [],
	};
}
