import { parse } from 'yaml';
import { deriveBase } from './amounts.js';

/** The native coin of a chain. */
export interface CoinInfo {
	/** Human readable name, such as "Demo Coin". */
	name: string;
	/** Ticker, such as "DEMO". */
	symbol: string;
	/** Base denom stored on chain, such as "udemo". */
	base: string;
	/** Display denom, such as "demo". */
	display: string;
	/** Decimals of display over base, such as 6. */
	exponent: number;
}

/** What a client needs to know about a chain. */
export interface ChainInfo {
	/** Chain ID, such as "demo-local-1". */
	chainId: string;
	/** Human readable name, such as "Demo Chain". */
	chainName: string;
	/** Bech32 account prefix, such as "demo". */
	prefix: string;
	/** The native coin, used for fees and staking. */
	coin: CoinInfo;
	/** CometBFT RPC address, such as "http://localhost:26657". */
	rpc?: string;
	/** REST address, such as "http://localhost:1317". */
	rest?: string;
	/** Gas price in the native coin, such as "0.025". Default "0". */
	gasPrice?: string;
	/** BIP-44 coin type of the accounts. Default 118. */
	coinType?: number;
}

interface SpecFile {
	version?: number;
	chain?: { id?: string; name?: string; prefix?: string };
	coin?: { name?: string; symbol?: string; display?: string; exponent?: number; base?: string };
	networks?: Record<string, { chain_id?: string }>;
}

/**
 * Reads the chain info from the text of a chain's chain.yaml, the same file
 * blockchain-chain uses, so a client always agrees with the chain. network
 * picks the chain ID of a network other than local.
 */
export function chainInfoFromSpec(yamlText: string, options: { network?: string; rpc?: string; rest?: string; gasPrice?: string } = {}): ChainInfo {
	const spec = parse(yamlText) as SpecFile;
	if (!spec || spec.version !== 1) {
		throw new Error('chain spec: version must be 1');
	}
	const chain = spec.chain ?? {};
	const coin = spec.coin ?? {};
	for (const [field, value] of [
		['chain.id', chain.id],
		['chain.name', chain.name],
		['chain.prefix', chain.prefix],
		['coin.name', coin.name],
		['coin.symbol', coin.symbol],
		['coin.display', coin.display],
	] as const) {
		if (!value) {
			throw new Error(`chain spec: ${field} is required`);
		}
	}
	const exponent = coin.exponent ?? 0;
	if (!Number.isInteger(exponent) || exponent < 0 || exponent > 18) {
		throw new Error('chain spec: coin.exponent must be a whole number from 0 to 18');
	}
	let chainId = chain.id!;
	if (options.network && options.network !== 'local') {
		const net = spec.networks?.[options.network];
		if (!net?.chain_id) {
			throw new Error(`chain spec: network "${options.network}" has no chain_id`);
		}
		chainId = net.chain_id;
	}
	return {
		chainId,
		chainName: chain.name!,
		prefix: chain.prefix!,
		coin: {
			name: coin.name!,
			symbol: coin.symbol!,
			display: coin.display!,
			exponent,
			base: coin.base ?? deriveBase(coin.display!, exponent),
		},
		rpc: options.rpc,
		rest: options.rest,
		gasPrice: options.gasPrice,
	};
}

/**
 * The chain info a wallet such as Keplr needs to add the chain
 * (window.keplr.experimentalSuggestChain). rpc and rest are required here
 * because the wallet connects to them itself.
 */
export function walletChainInfo(chain: ChainInfo) {
	if (!chain.rpc || !chain.rest) {
		throw new Error('walletChainInfo: rpc and rest addresses are required');
	}
	const p = chain.prefix;
	const currency = {
		coinDenom: chain.coin.symbol,
		coinMinimalDenom: chain.coin.base,
		coinDecimals: chain.coin.exponent,
	};
	const gas = Number(chain.gasPrice ?? '0');
	return {
		chainId: chain.chainId,
		chainName: chain.chainName,
		rpc: chain.rpc,
		rest: chain.rest,
		bip44: { coinType: chain.coinType ?? 118 },
		bech32Config: {
			bech32PrefixAccAddr: p,
			bech32PrefixAccPub: `${p}pub`,
			bech32PrefixValAddr: `${p}valoper`,
			bech32PrefixValPub: `${p}valoperpub`,
			bech32PrefixConsAddr: `${p}valcons`,
			bech32PrefixConsPub: `${p}valconspub`,
		},
		currencies: [currency],
		feeCurrencies: [{ ...currency, gasPriceStep: { low: gas, average: gas * 1.25, high: gas * 1.5 } }],
		stakeCurrency: currency,
	};
}
