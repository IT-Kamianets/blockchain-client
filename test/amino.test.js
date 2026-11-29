import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serializeSignDoc } from '@cosmjs/amino';
import {
	aminoSchemas,
	createAminoTypes,
	createRegistry,
	durationFromAmino,
	durationToAmino,
	frameworkTypes,
	identityTypes,
	rewardsTypes,
	timestampFromAmino,
	timestampToAmino,
	toDuration,
	toTimestamp,
	tokenTypes,
} from '../dist/index.js';

const types = new Map(frameworkTypes);

// Every field of a generated message must be in its amino schema, or a signer
// would sign a message without it. Nested messages are checked too.
function probe(schema) {
	const out = {};
	for (const f of schema) {
		if (Array.isArray(f.kind)) {
			out[f.js] = f.repeated ? [probe(f.kind)] : probe(f.kind);
		}
	}
	return out;
}

function compareKeys(schema, value, path) {
	assert.deepEqual(Object.keys(value).sort(), schema.map((f) => f.js).sort(), `fields of ${path}`);
	for (const f of schema) {
		if (Array.isArray(f.kind)) {
			const v = f.repeated ? value[f.js][0] : value[f.js];
			compareKeys(f.kind, v, `${path}.${f.proto}`);
		}
	}
}

test('every framework message has an amino converter covering all its fields', () => {
	assert.deepEqual(Object.keys(aminoSchemas).sort(), [...types.keys()].sort());
	for (const [typeUrl, { schema, aminoType }] of Object.entries(aminoSchemas)) {
		compareKeys(schema, types.get(typeUrl).fromPartial(probe(schema)), typeUrl);
		// The SDK refuses amino names longer than 39 characters (Ledger limit).
		assert.ok(aminoType.length <= 39, `${aminoType} is longer than 39 characters`);
		assert.match(aminoType, /^itkamianets\/x\/(token|identity|rewards)\/Msg[A-Za-z]+$/);
		assert.equal(aminoType.split('/').pop(), typeUrl.split('.').pop());
	}
});

test('timestamps and durations are written like Go x/tx aminojson', () => {
	assert.equal(timestampToAmino({ seconds: 1767225600n, nanos: 0 }), '2026-01-01T00:00:00Z');
	assert.equal(timestampToAmino({ seconds: 1767225600n, nanos: 500_000_000 }), '2026-01-01T00:00:00.5Z');
	assert.equal(timestampToAmino({ seconds: 1767225600n, nanos: 123 }), '2026-01-01T00:00:00.000000123Z');
	assert.equal(timestampToAmino({ seconds: 0n, nanos: 0 }), '1970-01-01T00:00:00Z');
	assert.deepEqual(timestampFromAmino('2026-01-01T00:00:00.5Z'), { seconds: 1767225600n, nanos: 500_000_000 });
	assert.deepEqual(timestampFromAmino('2026-01-01T02:00:00+02:00'), { seconds: 1767225600n, nanos: 0 });
	assert.throws(() => timestampFromAmino('yesterday'), /RFC 3339/);
	assert.equal(durationToAmino({ seconds: 3600n, nanos: 0 }), '3600000000000');
	assert.equal(durationToAmino({ seconds: 1n, nanos: 5 }), '1000000005');
	assert.deepEqual(durationFromAmino('1000000005'), { seconds: 1n, nanos: 5 });
	assert.deepEqual(toTimestamp('2026-01-01T00:00:00.250Z'), { seconds: 1767225600n, nanos: 250_000_000 });
	assert.deepEqual(toDuration(90.5), { seconds: 90n, nanos: 500_000_000 });
	assert.throws(() => toDuration(-1), /positive/);
});

const amino = createAminoTypes();
const registry = createRegistry();

// toAmino, then fromAmino, then protobuf: the message must survive unchanged,
// because the transaction body is rebuilt from the signed Amino JSON.
function roundTrip(typeUrl, value) {
	const json = amino.toAmino({ typeUrl, value });
	const back = amino.fromAmino(JSON.parse(JSON.stringify(json)));
	assert.equal(back.typeUrl, typeUrl);
	const type = types.get(typeUrl);
	assert.deepEqual(type.decode(registry.encode(back)), type.decode(registry.encode({ typeUrl, value })), typeUrl);
	return json;
}

test('token messages: names, omitted empty fields, cosmos.Int and kept fields', () => {
	// An empty cosmos.Int is "0" (it comes back as "0", which means the same).
	const typeUrl = '/itkamianets.token.v1.MsgCreateDenom';
	assert.deepEqual(amino.toAmino({ typeUrl, value: tokenTypes.MsgCreateDenom.fromPartial({ creator: 'demo1a', subdenom: 'pts', maxSupply: '' }) }), {
		type: 'itkamianets/x/token/MsgCreateDenom',
		value: { creator: 'demo1a', subdenom: 'pts', max_supply: '0' },
	});
	assert.equal(roundTrip(typeUrl, tokenTypes.MsgCreateDenom.fromPartial({ creator: 'demo1a', subdenom: 'pts', maxSupply: '1000' })).value.max_supply, '1000');
	assert.deepEqual(roundTrip('/itkamianets.token.v1.MsgMint', tokenTypes.MsgMint.fromPartial({ admin: 'demo1a', amount: { denom: 'x', amount: '5' } })), {
		type: 'itkamianets/x/token/MsgMint',
		value: { admin: 'demo1a', amount: { denom: 'x', amount: '5' } },
	});
	// new_admin empty (renounce) is left out, as Go does.
	assert.deepEqual(roundTrip('/itkamianets.token.v1.MsgChangeAdmin', tokenTypes.MsgChangeAdmin.fromPartial({ admin: 'demo1a', denom: 'x' })).value, { admin: 'demo1a', denom: 'x' });
	const meta = roundTrip(
		'/itkamianets.token.v1.MsgSetDenomMetadata',
		tokenTypes.MsgSetDenomMetadata.fromPartial({
			admin: 'demo1a',
			metadata: { base: 'x', display: 'pts', name: 'Points', symbol: 'PTS', denomUnits: [{ denom: 'x', exponent: 0 }, { denom: 'pts', exponent: 2, aliases: ['p'] }] },
		}),
	);
	assert.deepEqual(meta.value.metadata, {
		base: 'x',
		display: 'pts',
		name: 'Points',
		symbol: 'PTS',
		denom_units: [{ denom: 'x' }, { denom: 'pts', exponent: 2, aliases: ['p'] }],
	});
	const params = roundTrip('/itkamianets.token.v1.MsgUpdateParams', tokenTypes.MsgUpdateParams.fromPartial({ authority: 'demo1gov', params: {} }));
	// An empty list marked dont_omitempty is null, as x/tx writes it.
	assert.deepEqual(params.value, { authority: 'demo1gov', params: { creation_fee: null } });
});

test('identity messages', () => {
	const grant = roundTrip(
		'/itkamianets.identity.v1.MsgGrantRole',
		identityTypes.MsgGrantRole.fromPartial({ granter: 'demo1a', role: 'teacher', account: 'demo1b', expires: toTimestamp('2027-06-01T12:00:00Z') }),
	);
	assert.deepEqual(grant, {
		type: 'itkamianets/x/identity/MsgGrantRole',
		value: { granter: 'demo1a', role: 'teacher', account: 'demo1b', expires: '2027-06-01T12:00:00Z' },
	});
	assert.deepEqual(roundTrip('/itkamianets.identity.v1.MsgGrantRole', identityTypes.MsgGrantRole.fromPartial({ granter: 'demo1a', role: 'r', account: 'demo1b' })).value, {
		granter: 'demo1a',
		role: 'r',
		account: 'demo1b',
	});
	assert.deepEqual(roundTrip('/itkamianets.identity.v1.MsgSetProfile', identityTypes.MsgSetProfile.fromPartial({ account: 'demo1a', name: 'Ann' })).value, { account: 'demo1a', name: 'Ann' });
	assert.deepEqual(roundTrip('/itkamianets.identity.v1.MsgSetRole', identityTypes.MsgSetRole.fromPartial({ authority: 'demo1gov', role: { name: 'teacher' } })).value, {
		authority: 'demo1gov',
		role: { name: 'teacher' },
	});
	assert.deepEqual(roundTrip('/itkamianets.identity.v1.MsgUpdateParams', identityTypes.MsgUpdateParams.fromPartial({ authority: 'g', params: { maxProfileLength: 280 } })).value, {
		authority: 'g',
		params: { max_profile_length: 280 },
	});
	for (const [typeUrl, type] of [
		['/itkamianets.identity.v1.MsgRenounceRole', identityTypes.MsgRenounceRole],
		['/itkamianets.identity.v1.MsgRevokeRole', identityTypes.MsgRevokeRole],
		['/itkamianets.identity.v1.MsgDeleteRole', identityTypes.MsgDeleteRole],
		['/itkamianets.identity.v1.MsgDeleteProfile', identityTypes.MsgDeleteProfile],
	]) {
		roundTrip(typeUrl, type.fromPartial({ account: 'demo1a', role: 'r', granter: 'demo1g', authority: 'demo1g', name: 'n' }));
	}
});

test('rewards messages: u64 as strings, durations in nanoseconds', () => {
	const create = roundTrip(
		'/itkamianets.rewards.v1.MsgCreateProgram',
		rewardsTypes.MsgCreateProgram.fromPartial({
			creator: 'demo1a',
			name: 'Weekly',
			budget: [{ denom: 'udemo', amount: '1000' }],
			amountPerPayout: [{ denom: 'udemo', amount: '10' }],
			startTime: toTimestamp('2027-01-01T00:00:00Z'),
			endTime: toTimestamp('2027-02-01T00:00:00Z'),
			interval: toDuration(3600),
		}),
	);
	assert.deepEqual(create.value, {
		creator: 'demo1a',
		name: 'Weekly',
		budget: [{ denom: 'udemo', amount: '1000' }],
		amount_per_payout: [{ denom: 'udemo', amount: '10' }],
		start_time: '2027-01-01T00:00:00Z',
		end_time: '2027-02-01T00:00:00Z',
		interval: '3600000000000',
	});
	// An epoch program: no interval, so none is written.
	assert.deepEqual(
		roundTrip(
			'/itkamianets.rewards.v1.MsgCreateProgram',
			rewardsTypes.MsgCreateProgram.fromPartial({
				creator: 'demo1a',
				name: 'Daily',
				budget: [{ denom: 'udemo', amount: '1000' }],
				amountPerPayout: [{ denom: 'udemo', amount: '10' }],
				startTime: toTimestamp('2027-01-01T00:00:00Z'),
				endTime: toTimestamp('2027-02-01T00:00:00Z'),
				epochIdentifier: 'day',
			}),
		).value.epoch_identifier,
		'day',
	);
	assert.equal('interval' in amino.toAmino({ typeUrl: '/itkamianets.rewards.v1.MsgCreateProgram', value: rewardsTypes.MsgCreateProgram.fromPartial({ epochIdentifier: 'day' }) }).value, false);
	assert.deepEqual(
		roundTrip(
			'/itkamianets.rewards.v1.MsgReportWeights',
			rewardsTypes.MsgReportWeights.fromPartial({ reporter: 'demo1r', programId: 7n, weights: [{ address: 'demo1b', weight: 3n }, { address: 'demo1c', weight: 0n }] }),
		).value,
		{ reporter: 'demo1r', program_id: '7', weights: [{ address: 'demo1b', weight: '3' }, { address: 'demo1c' }] },
	);
	assert.deepEqual(roundTrip('/itkamianets.rewards.v1.MsgFundProgram', rewardsTypes.MsgFundProgram.fromPartial({ creator: 'demo1a', programId: 1n, amount: [{ denom: 'udemo', amount: '1' }] })).value, {
		creator: 'demo1a',
		program_id: '1',
		amount: [{ denom: 'udemo', amount: '1' }],
	});
	assert.deepEqual(roundTrip('/itkamianets.rewards.v1.MsgReportWeights', rewardsTypes.MsgReportWeights.fromPartial({ reporter: 'demo1r', programId: 7n })).value, {
		reporter: 'demo1r',
		program_id: '7',
		weights: null,
	});
	assert.deepEqual(roundTrip('/itkamianets.rewards.v1.MsgCancelProgram', rewardsTypes.MsgCancelProgram.fromPartial({ creator: 'demo1a', programId: 2n })).value, { creator: 'demo1a', program_id: '2' });
	roundTrip('/itkamianets.rewards.v1.MsgUpdateParams', rewardsTypes.MsgUpdateParams.fromPartial({ authority: 'g', params: { maxRecipients: 100 } }));
});

test('the sign document is sorted JSON the chain can rebuild', () => {
	const msg = amino.toAmino({ typeUrl: '/itkamianets.identity.v1.MsgSetProfile', value: identityTypes.MsgSetProfile.fromPartial({ account: 'demo1a', website: 'https://x', name: 'Ann' }) });
	const doc = { chain_id: 'demo-local-1', account_number: '1', sequence: '0', fee: { amount: [], gas: '200000' }, msgs: [msg], memo: '' };
	assert.equal(
		new TextDecoder().decode(serializeSignDoc(doc)),
		'{"account_number":"1","chain_id":"demo-local-1","fee":{"amount":[],"gas":"200000"},"memo":"","msgs":[{"type":"itkamianets/x/identity/MsgSetProfile","value":{"account":"demo1a","name":"Ann","website":"https://x"}}],"sequence":"0"}',
	);
	// Cosmos SDK messages still convert.
	assert.equal(amino.toAmino({ typeUrl: '/cosmos.bank.v1beta1.MsgSend', value: { fromAddress: 'a', toAddress: 'b', amount: [] } }).type, 'cosmos-sdk/MsgSend');
});
