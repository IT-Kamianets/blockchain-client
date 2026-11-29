// Runs the client against a real chain with the token, identity and rewards
// modules, once with a direct signer and once with an Amino JSON signer (what a
// Ledger uses):
//   CHAIN_SPEC=path/to/chain.yaml CHAIN_RPC=http://localhost:26657 \
//   MNEMONIC="..." BOB=demo1... [ROLE=teacher] node --test test/integration/chain.js
// The mnemonic's account must hold native coins for fees and a rewards budget.
// ROLE is a role whose admin is that account; without it the grant tests are
// skipped. test/integration/local-chain.sh starts such a chain.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { TxError, aminoSignerFromMnemonic, chainInfoFromSpec, createChainClient, fromTimestamp, signerFromMnemonic } from '../../dist/index.js';

const { CHAIN_SPEC, CHAIN_RPC, MNEMONIC, BOB, ROLE } = process.env;
const skip = !CHAIN_SPEC || !CHAIN_RPC || !MNEMONIC || !BOB ? 'set CHAIN_SPEC, CHAIN_RPC, MNEMONIC and BOB' : false;

const chain = skip ? undefined : chainInfoFromSpec(readFileSync(CHAIN_SPEC, 'utf8'), { rpc: CHAIN_RPC, gasPrice: '0.025' });
const signers = {
	direct: () => signerFromMnemonic(MNEMONIC, chain),
	amino: () => aminoSignerFromMnemonic(MNEMONIC, chain),
};

async function clients(mode) {
	const reader = await createChainClient({ chain });
	const client = await createChainClient({ chain, signer: await signers[mode]() });
	return { reader, client, me: client.sender };
}

for (const mode of ['direct', 'amino']) {
	test(`token lifecycle on a real chain (${mode} signing)`, { skip }, async () => {
		const { reader, client, me } = await clients(mode);
		assert.equal(reader.canSign, false);
		await assert.rejects(() => reader.token.mint({ amount: { denom: 'x', amount: '1' } }), /no signer/);
		const sub = mode.slice(0, 1) + Date.now().toString(36);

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

		const bobPoints = (await reader.balances(BOB)).find((b) => b.denom === d);
		assert.equal(bobPoints.amount, '12345');
		assert.equal(bobPoints.display, `123.45 ${sub}`, 'display amount from the bank metadata set with createDenom');
		assert.equal(await reader.balance(me, d), '60');
		const native = (await reader.balances(me)).find((b) => b.denom === chain.coin.base);
		assert.match(native.display, new RegExp(` ${chain.coin.display}$`));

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

	test(`identity profiles and roles on a real chain (${mode} signing)`, { skip }, async () => {
		const { reader, client, me } = await clients(mode);

		await client.identity.setProfile({ name: `Client ${mode}`, website: 'https://chain.itkamianets.com' });
		const p = await reader.identity.profile(me);
		assert.equal(p.name, `Client ${mode}`);
		assert.equal(p.website, 'https://chain.itkamianets.com');
		assert.equal(p.description, '');
		assert.ok((await reader.identity.params()).maxProfileLength > 0);
		await client.identity.deleteProfile();
		await assert.rejects(() => reader.identity.profile(me));

		if (ROLE) {
			assert.equal((await reader.identity.role(ROLE)).admin, me);
			assert.ok((await reader.identity.roles()).some((r) => r.name === ROLE));
			// Milliseconds in the expiry check the fraction of an RFC 3339 time.
			const expires = new Date(Date.now() + 3600_000);
			await client.identity.grantRole({ role: ROLE, account: BOB, expires });
			assert.equal(await reader.identity.hasRole(BOB, ROLE), true);
			const grant = (await reader.identity.roleMembers(ROLE)).find((g) => g.account === BOB);
			assert.equal(fromTimestamp(grant.expires).getTime(), expires.getTime());
			assert.equal(grant.granter, me);
			await client.identity.revokeRole({ role: ROLE, account: BOB });
			assert.equal(await reader.identity.hasRole(BOB, ROLE), false);

			// A grant without expiry, given up by its holder.
			await client.identity.grantRole({ role: ROLE, account: me });
			assert.ok((await reader.identity.accountRoles(me)).some((g) => g.role === ROLE && g.expires === undefined));
			await client.identity.renounceRole({ role: ROLE });
			assert.equal(await reader.identity.hasRole(me, ROLE), false);
		}

		reader.disconnect();
		client.disconnect();
	});

	test(`rewards program on a real chain (${mode} signing)`, { skip }, async () => {
		const { reader, client, me } = await clients(mode);
		const denom = chain.coin.base;
		const start = new Date(Date.now() + 60_000);
		const end = new Date(start.getTime() + 3600_000);

		const { id } = await client.rewards.createProgram({
			name: `client ${mode}`,
			budget: [{ denom, amount: '1000' }],
			amountPerPayout: [{ denom, amount: '10' }],
			startTime: start,
			endTime: end,
			interval: 60,
		});
		let p = await reader.rewards.program(id);
		assert.equal(p.creator, me);
		assert.equal(p.reporter, '');
		assert.equal(p.interval.seconds, 60n);
		assert.equal(fromTimestamp(p.startTime).getTime(), start.getTime());
		assert.ok((await reader.rewards.programs()).some((x) => x.id === id));

		await client.rewards.fundProgram({ programId: id, amount: [{ denom, amount: '500' }] });
		p = await reader.rewards.program(id);
		assert.deepEqual(p.remaining, [{ denom, amount: '1500' }]);

		await client.rewards.reportWeights({ programId: id, weights: [{ address: BOB, weight: 3 }, { address: me, weight: 1n }] });
		const ws = await reader.rewards.weights(id);
		assert.deepEqual(ws.map((w) => `${w.address}=${w.weight}`).sort(), [`${BOB}=3`, `${me}=1`].sort());
		// An empty report clears the weights (and checks how an empty list is signed).
		await client.rewards.reportWeights({ programId: id, weights: [] });
		assert.deepEqual(await reader.rewards.weights(id), []);

		const cancelled = await client.rewards.cancelProgram({ programId: id });
		assert.deepEqual(cancelled.refunded, [{ denom, amount: '1500' }]);
		assert.equal((await reader.rewards.program(id)).ended, true);

		reader.disconnect();
		client.disconnect();
	});
}
