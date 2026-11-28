// Runs the client against a real chain with the token module.
//   CHAIN_SPEC=path/to/chain.yaml CHAIN_RPC=http://localhost:26657 \
//   MNEMONIC="..." BOB=demo1... node --test test/integration/chain.js
// The mnemonic's account must hold native coins for fees.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { TxError, chainInfoFromSpec, createChainClient, signerFromMnemonic } from '../../dist/index.js';

const { CHAIN_SPEC, CHAIN_RPC, MNEMONIC, BOB } = process.env;
const skip = !CHAIN_SPEC || !CHAIN_RPC || !MNEMONIC || !BOB ? 'set CHAIN_SPEC, CHAIN_RPC, MNEMONIC and BOB' : false;

test('token lifecycle on a real chain', { skip }, async () => {
	const chain = chainInfoFromSpec(readFileSync(CHAIN_SPEC, 'utf8'), { rpc: CHAIN_RPC, gasPrice: '0.025' });
	const reader = await createChainClient({ chain });
	assert.equal(reader.canSign, false);
	await assert.rejects(() => reader.token.mint({ amount: { denom: 'x', amount: '1' } }), /no signer/);

	const signer = await signerFromMnemonic(MNEMONIC, chain);
	const client = await createChainClient({ chain, signer });
	const me = client.sender;
	const sub = 'cli' + Date.now().toString(36);

	const created = await client.token.createDenom({
		subdenom: sub,
		maxSupply: '1000000',
		metadata: {
			description: 'Points created by the client test',
			denomUnits: [
				{ denom: `factory/${me}/${sub}`, exponent: 0, aliases: [] },
				{ denom: sub, exponent: 2, aliases: [] },
			],
			display: sub,
			name: 'Client points',
			symbol: 'CPT',
			uri: '',
			uriHash: '',
		},
	});
	assert.equal(created.denom, `factory/${me}/${sub}`);
	const d = created.denom;

	const record = await reader.token.denom(d);
	assert.equal(record.admin, me);
	assert.equal(record.maxSupply, '1000000');
	assert.ok((await reader.token.denomsFromCreator(me)).includes(d));
	assert.ok((await reader.token.denoms()).some((x) => x.denom === d));

	await client.token.mint({ amount: { denom: d, amount: '12345' }, recipient: BOB });
	await client.token.mint({ amount: { denom: d, amount: '100' } });
	await client.token.burn({ amount: { denom: d, amount: '40' } });

	const bobBalances = await reader.balances(BOB);
	const bobPoints = bobBalances.find((b) => b.denom === d);
	assert.equal(bobPoints.amount, '12345');
	assert.equal(bobPoints.display, `123.45 ${sub}`, 'display amount from the bank metadata set with createDenom');
	assert.equal(await reader.balance(me, d), '60');
	const native = (await reader.balances(me)).find((b) => b.denom === chain.coin.base);
	assert.match(native.display, / demo$/);

	await assert.rejects(
		() => client.token.mint({ amount: { denom: d, amount: '1000000' } }),
		(err) => err instanceof TxError || /supply cap/.test(String(err)),
	);
	assert.throws(() => client.token.changeAdmin({ denom: d, newAdmin: '' }), /renounceAdmin/);

	await client.send(BOB, [{ denom: d, amount: '10' }]);
	assert.equal(await reader.balance(BOB, d), '12355');

	await client.token.renounceAdmin({ denom: d });
	assert.equal((await reader.token.denom(d)).admin, '');
	await assert.rejects(() => client.token.mint({ amount: { denom: d, amount: '1' } }), /renounced/);

	reader.disconnect();
	client.disconnect();
});
