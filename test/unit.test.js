import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	chainInfoFromSpec,
	createRegistry,
	deriveBase,
	formatAmount,
	frameworkTypes,
	toBase,
	toDisplay,
	tokenTypes,
	walletChainInfo,
} from '../dist/index.js';

const demo = { base: 'udemo', display: 'demo', exponent: 6 };

test('toDisplay converts base units exactly', () => {
	assert.equal(toDisplay('1500000', demo), '1.5');
	assert.equal(toDisplay('1', demo), '0.000001');
	assert.equal(toDisplay('0', demo), '0');
	assert.equal(toDisplay('2000000', demo), '2');
	assert.equal(toDisplay(123456789012345678901234567890n, demo), '123456789012345678901234.56789');
	assert.equal(toDisplay('42', { base: 'pts', display: 'pts', exponent: 0 }), '42');
	assert.throws(() => toDisplay('1.5', demo), /whole number/);
	assert.throws(() => toDisplay('-1', demo), /whole number/);
});

test('toBase converts display units exactly and never rounds', () => {
	assert.equal(toBase('1.5', demo), '1500000');
	assert.equal(toBase('0.000001', demo), '1');
	assert.equal(toBase('7', demo), '7000000');
	assert.equal(toBase(' 3.25 ', demo), '3250000');
	assert.throws(() => toBase('0.0000001', demo), /more than 6 decimals/);
	assert.throws(() => toBase('abc', demo), /not a decimal/);
	assert.throws(() => toBase('-1', demo), /not a decimal/);
	for (const v of ['1', '0.5', '123456.654321', '0']) {
		assert.equal(toDisplay(toBase(v, demo), demo), v);
	}
});

test('formatAmount and deriveBase follow blockchain-core', () => {
	assert.equal(formatAmount('2500000', demo), '2.5 demo');
	assert.equal(deriveBase('demo', 6), 'udemo');
	assert.equal(deriveBase('demo', 18), 'ademo');
	assert.equal(deriveBase('pts', 0), 'pts');
	assert.throws(() => deriveBase('demo', 7), /no SI prefix/);
});

const yaml = `
version: 1
chain:
  id: demo-local-1
  name: Demo Chain
  prefix: demo
coin:
  name: Demo Coin
  symbol: DEMO
  display: demo
  exponent: 6
networks:
  testnet:
    chain_id: demo-test-1
`;

test('chainInfoFromSpec reads chain.yaml like blockchain-chain', () => {
	const c = chainInfoFromSpec(yaml, { rpc: 'http://localhost:26657' });
	assert.equal(c.chainId, 'demo-local-1');
	assert.equal(c.prefix, 'demo');
	assert.deepEqual(c.coin, { name: 'Demo Coin', symbol: 'DEMO', display: 'demo', exponent: 6, base: 'udemo' });
	assert.equal(chainInfoFromSpec(yaml, { network: 'testnet' }).chainId, 'demo-test-1');
	assert.throws(() => chainInfoFromSpec(yaml, { network: 'mainnet' }), /no chain_id/);
	assert.throws(() => chainInfoFromSpec('version: 2'), /version must be 1/);
	assert.throws(() => chainInfoFromSpec(yaml.replace('prefix: demo', '')), /chain.prefix is required/);
	const withBase = chainInfoFromSpec(yaml.replace('exponent: 6', 'exponent: 6\n  base: microdemo'));
	assert.equal(withBase.coin.base, 'microdemo');
});

test('walletChainInfo gives a wallet everything it needs', () => {
	const c = { ...chainInfoFromSpec(yaml), rpc: 'https://rpc.demo', rest: 'https://api.demo', gasPrice: '0.025' };
	const w = walletChainInfo(c);
	assert.equal(w.chainId, 'demo-local-1');
	assert.equal(w.bech32Config.bech32PrefixValAddr, 'demovaloper');
	assert.equal(w.bip44.coinType, 118);
	assert.deepEqual(w.stakeCurrency, { coinDenom: 'DEMO', coinMinimalDenom: 'udemo', coinDecimals: 6 });
	assert.equal(w.feeCurrencies[0].gasPriceStep.average, 0.025 * 1.25);
	assert.throws(() => walletChainInfo(chainInfoFromSpec(yaml)), /rpc and rest/);
});

test('the registry encodes and decodes every framework message', () => {
	const registry = createRegistry();
	assert.equal(frameworkTypes.length, 6 + 8 + 5);
	for (const [typeUrl] of frameworkTypes) {
		assert.ok(registry.lookupType(typeUrl), typeUrl);
	}
	const msg = {
		typeUrl: '/itkamianets.token.v1.MsgMint',
		value: tokenTypes.MsgMint.fromPartial({ admin: 'demo1admin', amount: { denom: 'factory/demo1admin/points', amount: '42' }, recipient: 'demo1bob' }),
	};
	const any = registry.encodeAsAny(msg);
	assert.equal(any.typeUrl, msg.typeUrl);
	const back = registry.decode(any);
	assert.equal(back.amount.amount, '42');
	assert.equal(back.recipient, 'demo1bob');
	// Cosmos SDK messages are still there.
	assert.ok(registry.lookupType('/cosmos.bank.v1beta1.MsgSend'));
	const create = tokenTypes.MsgCreateDenom.decode(tokenTypes.MsgCreateDenom.encode({ creator: 'c', subdenom: 'points', maxSupply: '1000' }).finish());
	assert.equal(create.maxSupply, '1000');
});
