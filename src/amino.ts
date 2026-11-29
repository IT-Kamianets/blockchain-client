/**
 * Amino JSON converters for the framework messages, so wallets that sign with
 * SIGN_MODE_LEGACY_AMINO_JSON (a Ledger through Keplr or Leap, or an amino
 * signer from @cosmjs/amino) can sign them.
 *
 * The chain checks the signature against the Amino JSON it builds itself from
 * the protobuf message (cosmossdk.io/x/tx aminojson), so these converters follow
 * the same rules:
 * - the message is {"type": <amino.name>, "value": {...}};
 * - field names are the protobuf names (snake_case);
 * - a field with its zero value is left out, unless the proto marks it
 *   (amino.dont_omitempty) = true;
 * - 64-bit integers are strings, 32-bit integers are numbers;
 * - a Timestamp is an RFC 3339 string, a Duration is a string of nanoseconds;
 * - an empty cosmos.Int is "0";
 * - an empty list marked dont_omitempty is null (x/tx reads framework
 *   messages dynamically, without pulsar types).
 */
import { AminoTypes, createDefaultAminoConverters, type AminoConverter, type AminoConverters } from '@cosmjs/stargate';

/** How one field is written in Amino JSON. */
type Kind = 'string' | 'int' | 'u64' | 'u32' | 'bool' | 'timestamp' | 'duration' | Schema;

interface Field {
	/** Protobuf name, also the Amino JSON name. */
	proto: string;
	/** Name in the generated TypeScript types. */
	js: string;
	kind: Kind;
	repeated: boolean;
	/** (amino.dont_omitempty) = true: written even when empty. */
	keep: boolean;
}

/** The fields of one message. */
export type Schema = readonly Field[];

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

function field(proto: string, kind: Kind, opts: { repeated?: boolean; keep?: boolean } = {}): Field {
	return { proto, js: camel(proto), kind, repeated: opts.repeated ?? false, keep: opts.keep ?? false };
}

const isMessageKind = (k: Kind) => typeof k !== 'string' || k === 'timestamp' || k === 'duration';

/** True when protobuf would encode the field, so x/tx sees it as set. */
function present(f: Field, v: unknown): boolean {
	if (v === undefined || v === null) {
		return false;
	}
	if (f.repeated) {
		return Array.isArray(v) && v.length > 0;
	}
	if (isMessageKind(f.kind)) {
		return true;
	}
	switch (f.kind) {
		case 'string':
		case 'int':
			return v !== '';
		case 'u64':
			return BigInt(v as bigint | string | number) !== 0n;
		case 'u32':
			return v !== 0;
		case 'bool':
			return v === true;
	}
	return true;
}

/** The value x/tx writes for an empty field with (amino.dont_omitempty) = true. */
function emptyAmino(f: Field): unknown {
	if (f.repeated) {
		// x/tx decodes framework messages dynamically (no pulsar types), and an
		// unset list there is written as null. Checked against a real chain.
		return null;
	}
	switch (f.kind) {
		case 'string':
			return '';
		case 'int':
		case 'u64':
			return '0';
		case 'u32':
			return 0;
		case 'bool':
			return false;
	}
	throw new Error(`amino: field ${f.proto} is required`);
}

/** Formats a Timestamp the way Go's time.RFC3339(Nano) does in UTC. */
export function timestampToAmino(t: { seconds: bigint | number | string; nanos: number }): string {
	const seconds = BigInt(t.seconds);
	const nanos = t.nanos ?? 0;
	if (nanos < 0 || nanos > 999_999_999) {
		throw new Error(`amino: timestamp nanos ${nanos} out of range`);
	}
	const iso = new Date(Number(seconds) * 1000).toISOString();
	if (!/^\d{4}-/.test(iso)) {
		throw new Error(`amino: timestamp ${seconds} is outside years 0000-9999`);
	}
	const base = iso.slice(0, 19);
	if (nanos === 0) {
		return `${base}Z`;
	}
	return `${base}.${String(nanos).padStart(9, '0').replace(/0+$/, '')}Z`;
}

const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/** Parses an RFC 3339 time into a Timestamp. */
export function timestampFromAmino(s: string): { seconds: bigint; nanos: number } {
	const m = RFC3339.exec(s);
	if (!m) {
		throw new Error(`amino: "${s}" is not an RFC 3339 time`);
	}
	const ms = Date.parse(`${m[1]}${m[3]}`);
	if (Number.isNaN(ms)) {
		throw new Error(`amino: "${s}" is not an RFC 3339 time`);
	}
	return { seconds: BigInt(ms / 1000), nanos: Number((m[2] ?? '').padEnd(9, '0')) };
}

const NANOS = 1_000_000_000n;

/** A Duration as Go's legacy Amino writes it: a string of nanoseconds. */
export function durationToAmino(d: { seconds: bigint | number | string; nanos: number }): string {
	return (BigInt(d.seconds) * NANOS + BigInt(d.nanos ?? 0)).toString();
}

/** Parses a string of nanoseconds into a Duration. */
export function durationFromAmino(s: string | number): { seconds: bigint; nanos: number } {
	const n = BigInt(s);
	return { seconds: n / NANOS, nanos: Number(n % NANOS) };
}

function valueToAmino(kind: Kind, v: unknown): unknown {
	switch (kind) {
		case 'string':
		case 'int':
		case 'bool':
		case 'u32':
			return v;
		case 'u64':
			return BigInt(v as bigint).toString();
		case 'timestamp':
			return timestampToAmino(v as { seconds: bigint; nanos: number });
		case 'duration':
			return durationToAmino(v as { seconds: bigint; nanos: number });
		default:
			return toAminoJson(kind, v as Record<string, unknown>);
	}
}

function valueFromAmino(kind: Kind, v: unknown): unknown {
	switch (kind) {
		case 'string':
		case 'int':
			return String(v);
		case 'bool':
			return Boolean(v);
		case 'u32':
			return Number(v);
		case 'u64':
			return BigInt(v as string);
		case 'timestamp':
			return timestampFromAmino(v as string);
		case 'duration':
			return durationFromAmino(v as string);
		default:
			return fromAminoJson(kind, v as Record<string, unknown>);
	}
}

function emptyValue(f: Field): unknown {
	if (f.repeated) {
		return [];
	}
	switch (f.kind) {
		case 'string':
		case 'int':
			return '';
		case 'u64':
			return 0n;
		case 'u32':
			return 0;
		case 'bool':
			return false;
	}
	return undefined;
}

/** Converts a message of the generated types into its Amino JSON value. */
export function toAminoJson(schema: Schema, value: Record<string, unknown> | undefined): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const f of schema) {
		const v = value?.[f.js];
		if (!present(f, v)) {
			if (f.keep) {
				// An empty message that is set is still written, as {}.
				out[f.proto] = !f.repeated && isMessageKind(f.kind) && v != null ? valueToAmino(f.kind, v) : emptyAmino(f);
			}
			continue;
		}
		out[f.proto] = f.repeated ? (v as unknown[]).map((x) => valueToAmino(f.kind, x)) : valueToAmino(f.kind, v);
	}
	return out;
}

/** Converts an Amino JSON value back into a message of the generated types. */
export function fromAminoJson(schema: Schema, json: Record<string, unknown> | undefined): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const f of schema) {
		const v = json?.[f.proto];
		if (v === undefined || v === null) {
			out[f.js] = emptyValue(f);
		} else if (f.repeated) {
			out[f.js] = (v as unknown[]).map((x) => valueFromAmino(f.kind, x));
		} else {
			out[f.js] = valueFromAmino(f.kind, v);
		}
	}
	return out;
}

// Shared types.
const coin: Schema = [field('denom', 'string'), field('amount', 'int', { keep: true })];
const coins = (name: string) => field(name, coin, { repeated: true, keep: true });

const denomUnit: Schema = [field('denom', 'string'), field('exponent', 'u32'), field('aliases', 'string', { repeated: true })];
const metadata: Schema = [
	field('description', 'string'),
	field('denom_units', denomUnit, { repeated: true }),
	field('base', 'string'),
	field('display', 'string'),
	field('name', 'string'),
	field('symbol', 'string'),
	field('uri', 'string'),
	field('uri_hash', 'string'),
];

/** Message schemas by type URL, with their amino names. */
export const aminoSchemas: Readonly<Record<string, { aminoType: string; schema: Schema }>> = {
	// itkamianets.token.v1
	'/itkamianets.token.v1.MsgUpdateParams': {
		aminoType: 'itkamianets/x/token/MsgUpdateParams',
		schema: [
			field('authority', 'string'),
			field('params', [coins('creation_fee'), field('allowed_creators', 'string', { repeated: true }), field('creator_role', 'string')], { keep: true }),
		],
	},
	'/itkamianets.token.v1.MsgCreateDenom': {
		aminoType: 'itkamianets/x/token/MsgCreateDenom',
		schema: [field('creator', 'string'), field('subdenom', 'string'), field('max_supply', 'int', { keep: true })],
	},
	'/itkamianets.token.v1.MsgMint': {
		aminoType: 'itkamianets/x/token/MsgMint',
		schema: [field('admin', 'string'), field('amount', coin, { keep: true }), field('recipient', 'string')],
	},
	'/itkamianets.token.v1.MsgBurn': {
		aminoType: 'itkamianets/x/token/MsgBurn',
		schema: [field('admin', 'string'), field('amount', coin, { keep: true })],
	},
	'/itkamianets.token.v1.MsgChangeAdmin': {
		aminoType: 'itkamianets/x/token/MsgChangeAdmin',
		schema: [field('admin', 'string'), field('denom', 'string'), field('new_admin', 'string')],
	},
	'/itkamianets.token.v1.MsgSetDenomMetadata': {
		aminoType: 'itkamianets/x/token/MsgSetDenomMetadata',
		schema: [field('admin', 'string'), field('metadata', metadata, { keep: true })],
	},

	// itkamianets.identity.v1
	'/itkamianets.identity.v1.MsgUpdateParams': {
		aminoType: 'itkamianets/x/identity/MsgUpdateParams',
		schema: [field('authority', 'string'), field('params', [field('max_profile_length', 'u32')], { keep: true })],
	},
	'/itkamianets.identity.v1.MsgSetRole': {
		aminoType: 'itkamianets/x/identity/MsgSetRole',
		schema: [
			field('authority', 'string'),
			field('role', [field('name', 'string'), field('description', 'string'), field('admin', 'string')], { keep: true }),
		],
	},
	'/itkamianets.identity.v1.MsgDeleteRole': {
		aminoType: 'itkamianets/x/identity/MsgDeleteRole',
		schema: [field('authority', 'string'), field('name', 'string')],
	},
	'/itkamianets.identity.v1.MsgGrantRole': {
		aminoType: 'itkamianets/x/identity/MsgGrantRole',
		schema: [field('granter', 'string'), field('role', 'string'), field('account', 'string'), field('expires', 'timestamp')],
	},
	'/itkamianets.identity.v1.MsgRevokeRole': {
		aminoType: 'itkamianets/x/identity/MsgRevokeRole',
		schema: [field('granter', 'string'), field('role', 'string'), field('account', 'string')],
	},
	'/itkamianets.identity.v1.MsgRenounceRole': {
		aminoType: 'itkamianets/x/identity/MsgRenounceRole',
		schema: [field('account', 'string'), field('role', 'string')],
	},
	'/itkamianets.identity.v1.MsgSetProfile': {
		aminoType: 'itkamianets/x/identity/MsgSetProfile',
		schema: [field('account', 'string'), field('name', 'string'), field('website', 'string'), field('description', 'string')],
	},
	'/itkamianets.identity.v1.MsgDeleteProfile': {
		aminoType: 'itkamianets/x/identity/MsgDeleteProfile',
		schema: [field('account', 'string')],
	},

	// itkamianets.rewards.v1
	'/itkamianets.rewards.v1.MsgUpdateParams': {
		aminoType: 'itkamianets/x/rewards/MsgUpdateParams',
		schema: [field('authority', 'string'), field('params', [field('max_recipients', 'u32')], { keep: true })],
	},
	'/itkamianets.rewards.v1.MsgCreateProgram': {
		aminoType: 'itkamianets/x/rewards/MsgCreateProgram',
		schema: [
			field('creator', 'string'),
			field('name', 'string'),
			field('reporter', 'string'),
			coins('budget'),
			coins('amount_per_payout'),
			field('start_time', 'timestamp'),
			field('end_time', 'timestamp'),
			field('interval', 'duration'),
			field('epoch_identifier', 'string'),
		],
	},
	'/itkamianets.rewards.v1.MsgFundProgram': {
		aminoType: 'itkamianets/x/rewards/MsgFundProgram',
		schema: [field('creator', 'string'), field('program_id', 'u64'), coins('amount')],
	},
	'/itkamianets.rewards.v1.MsgReportWeights': {
		aminoType: 'itkamianets/x/rewards/MsgReportWeights',
		schema: [
			field('reporter', 'string'),
			field('program_id', 'u64'),
			field('weights', [field('address', 'string'), field('weight', 'u64')], { repeated: true, keep: true }),
		],
	},
	'/itkamianets.rewards.v1.MsgCancelProgram': {
		aminoType: 'itkamianets/x/rewards/MsgCancelProgram',
		schema: [field('creator', 'string'), field('program_id', 'u64')],
	},
};

/** CosmJS Amino converters of every framework message, by type URL. */
export function frameworkAminoConverters(): AminoConverters {
	const out: Record<string, AminoConverter> = {};
	for (const [typeUrl, { aminoType, schema }] of Object.entries(aminoSchemas)) {
		out[typeUrl] = {
			aminoType,
			toAmino: (value: Record<string, unknown>) => toAminoJson(schema, value),
			fromAmino: (json: Record<string, unknown>) => fromAminoJson(schema, json),
		};
	}
	return out;
}

/** AminoTypes with the Cosmos SDK messages and the framework messages. */
export function createAminoTypes(): AminoTypes {
	return new AminoTypes({ ...createDefaultAminoConverters(), ...frameworkAminoConverters() });
}
