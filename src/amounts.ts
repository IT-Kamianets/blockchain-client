/**
 * Exact conversion between base units (such as udemo, the integers stored on
 * chain) and display units (such as demo, what people read). Strings and
 * bigint only: no floating point, nothing is ever rounded silently.
 */

/** The part of coin metadata the conversions need. */
export interface UnitInfo {
	/** Base denom, such as "udemo". */
	base: string;
	/** Display denom, such as "demo". */
	display: string;
	/** Decimals of the display denom over the base denom, such as 6. */
	exponent: number;
}

const INTEGER = /^\d+$/;
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/**
 * Converts a base amount to a display string: toDisplay("1500000", demo) is
 * "1.5". Trailing zeros are dropped.
 */
export function toDisplay(amount: string | bigint, unit: UnitInfo): string {
	const s = typeof amount === 'bigint' ? amount.toString() : amount.trim();
	if (!INTEGER.test(s)) {
		throw new Error(`amount "${amount}" is not a whole number of ${unit.base}`);
	}
	if (unit.exponent === 0) {
		return BigInt(s).toString();
	}
	const padded = s.padStart(unit.exponent + 1, '0');
	const whole = BigInt(padded.slice(0, padded.length - unit.exponent)).toString();
	const fraction = padded.slice(padded.length - unit.exponent).replace(/0+$/, '');
	return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * Converts a display amount to base units: toBase("1.5", demo) is "1500000".
 * An amount with more decimals than the coin has is an error.
 */
export function toBase(amount: string, unit: UnitInfo): string {
	const m = DECIMAL.exec(amount.trim());
	if (!m) {
		throw new Error(`amount "${amount}" is not a decimal number`);
	}
	const fraction = m[2] ?? '';
	if (fraction.length > unit.exponent) {
		throw new Error(`amount "${amount}" has more than ${unit.exponent} decimals of ${unit.display}`);
	}
	return BigInt(m[1] + fraction.padEnd(unit.exponent, '0')).toString();
}

/** Formats a base amount for people: "1.5 demo". */
export function formatAmount(amount: string | bigint, unit: UnitInfo): string {
	return `${toDisplay(amount, unit)} ${unit.display}`;
}

/** SI prefixes that the framework uses to derive a base denom. */
const SI: Record<number, string> = { 3: 'm', 6: 'u', 9: 'n', 12: 'p', 15: 'f', 18: 'a' };

/**
 * The base denom the framework derives from a display denom and an exponent,
 * as blockchain-core does: ("demo", 6) is "udemo". Exponents without an SI
 * prefix need an explicit base.
 */
export function deriveBase(display: string, exponent: number): string {
	if (exponent === 0) {
		return display;
	}
	const prefix = SI[exponent];
	if (!prefix) {
		throw new Error(`exponent ${exponent} has no SI prefix: set the base denom explicitly`);
	}
	return prefix + display;
}
