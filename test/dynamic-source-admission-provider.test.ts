import { createEventBus } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
	DynamicSourceAdmissionProviderError,
	isDynamicSourceAdmissionDecision,
	registerDynamicSourceAdmissionProvider,
	resolveDynamicSourceAdmission,
} from "../src/dynamic/admission-provider.js";

describe("dynamic source admission provider bus protocol", () => {
	it("returns undefined when no provider is registered", () => {
		const events = createEventBus();
		expect(resolveDynamicSourceAdmission(events)).toBeUndefined();
	});

	it("registers, resolves, and releases one provider", () => {
		const events = createEventBus();
		const port = {
			id: "test-host",
			admit: () => ({ decision: "ask-human" as const }),
		};
		const release = registerDynamicSourceAdmissionProvider(events, port);
		expect(resolveDynamicSourceAdmission(events)).toBe(port);
		release();
		expect(resolveDynamicSourceAdmission(events)).toBeUndefined();
	});

	it("refuses a duplicate or invalid provider registration", () => {
		const events = createEventBus();
		const port = {
			id: "first",
			admit: () => ({ decision: "ask-human" as const }),
		};
		const release = registerDynamicSourceAdmissionProvider(events, port);
		expect(() => registerDynamicSourceAdmissionProvider(events, port)).toThrow(
			DynamicSourceAdmissionProviderError,
		);
		expect(() =>
			registerDynamicSourceAdmissionProvider(events, {
				id: "",
				admit: () => ({ decision: "ask-human" }),
			}),
		).toThrow(DynamicSourceAdmissionProviderError);
		release();
	});

	it("validates admission decisions strictly", () => {
		expect(
			isDynamicSourceAdmissionDecision({
				decision: "approve",
				via: "pi-maestro/decision-model",
				reason: "user requested",
			}),
		).toBe(true);
		expect(isDynamicSourceAdmissionDecision({ decision: "ask-human" })).toBe(
			true,
		);
		expect(
			isDynamicSourceAdmissionDecision({
				decision: "reject",
				via: "pi-maestro/policy",
			}),
		).toBe(true);
		expect(isDynamicSourceAdmissionDecision({ decision: "approve" })).toBe(
			false,
		);
		expect(isDynamicSourceAdmissionDecision({ decision: "maybe" })).toBe(false);
		expect(isDynamicSourceAdmissionDecision(null)).toBe(false);
	});
});
