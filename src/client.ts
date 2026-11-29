import { Secp256k1HdWallet } from '@cosmjs/amino';
import { DirectSecp256k1HdWallet, Registry, type GeneratedType, type OfflineSigner } from '@cosmjs/proto-signing';
import {
	GasPrice,
	QueryClient,
	SigningStargateClient,
	StargateClient,
	createProtobufRpcClient,
	defaultRegistryTypes,
	setupBankExtension,
	type BankExtension,
	type DeliverTxResponse,
	type ProtobufRpcClient,
	type StdFee,
} from '@cosmjs/stargate';
import { Comet38Client } from '@cosmjs/tendermint-rpc';
import { createAminoTypes } from './amino.js';
import { toDisplay, type UnitInfo } from './amounts.js';
import type { ChainInfo } from './chain.js';
import { IdentityModule } from './identity.js';
import { RewardsModule } from './rewards.js';
import { TokenModule } from './token.js';
import * as tx from './generated/itkamianets/token/v1/tx.js';
import * as identityTx from './generated/itkamianets/identity/v1/tx.js';
import * as rewardsTx from './generated/itkamianets/rewards/v1/tx.js';

/** Type URLs and generated types of the framework module messages. */
export const frameworkTypes: ReadonlyArray<[string, GeneratedType]> = [
	['/itkamianets.token.v1.MsgUpdateParams', tx.MsgUpdateParams],
	['/itkamianets.token.v1.MsgCreateDenom', tx.MsgCreateDenom],
	['/itkamianets.token.v1.MsgMint', tx.MsgMint],
	['/itkamianets.token.v1.MsgBurn', tx.MsgBurn],
	['/itkamianets.token.v1.MsgChangeAdmin', tx.MsgChangeAdmin],
	['/itkamianets.token.v1.MsgSetDenomMetadata', tx.MsgSetDenomMetadata],

	['/itkamianets.identity.v1.MsgUpdateParams', identityTx.MsgUpdateParams],
	['/itkamianets.identity.v1.MsgSetRole', identityTx.MsgSetRole],
	['/itkamianets.identity.v1.MsgDeleteRole', identityTx.MsgDeleteRole],
	['/itkamianets.identity.v1.MsgGrantRole', identityTx.MsgGrantRole],
	['/itkamianets.identity.v1.MsgRevokeRole', identityTx.MsgRevokeRole],
	['/itkamianets.identity.v1.MsgRenounceRole', identityTx.MsgRenounceRole],
	['/itkamianets.identity.v1.MsgSetProfile', identityTx.MsgSetProfile],
	['/itkamianets.identity.v1.MsgDeleteProfile', identityTx.MsgDeleteProfile],

	['/itkamianets.rewards.v1.MsgUpdateParams', rewardsTx.MsgUpdateParams],
	['/itkamianets.rewards.v1.MsgCreateProgram', rewardsTx.MsgCreateProgram],
	['/itkamianets.rewards.v1.MsgFundProgram', rewardsTx.MsgFundProgram],
	['/itkamianets.rewards.v1.MsgReportWeights', rewardsTx.MsgReportWeights],
	['/itkamianets.rewards.v1.MsgCancelProgram', rewardsTx.MsgCancelProgram],
];

const DEFAULT_GAS_ADJUSTMENT = 1.6;

/** A registry with the Cosmos SDK messages and the framework messages. */
export function createRegistry(): Registry {
	return new Registry([...defaultRegistryTypes, ...frameworkTypes]);
}

/** A balance with its amount in display units when the denom has metadata. */
export interface Balance {
	denom: string;
	/** Amount in base units. */
	amount: string;
	/** "1.5 demo", or undefined when the bank module has no metadata. */
	display?: string;
}

/** Options of createChainClient. */
export interface ChainClientOptions {
	/** CometBFT RPC address. Defaults to chain.rpc. */
	rpc?: string;
	/** The chain: chain ID, prefix and native coin. */
	chain: ChainInfo;
	/** A wallet or a CosmJS signer. Without one only queries work. */
	signer?: OfflineSigner;
	/**
	 * Gas limit over the simulated gas when the fee is estimated. Default 1.6:
	 * deletions on framework chains can use about 1.4 times the simulation.
	 */
	gasAdjustment?: number;
}

/** Result of a transaction sent by the client. */
export interface TxResult {
	transactionHash: string;
	height: number;
	gasUsed: bigint;
	/** The raw response, with events and message responses. */
	response: DeliverTxResponse;
}

/**
 * A connection to a chain built with the framework. Created by
 * createChainClient.
 */
export class ChainClient {
	/** The token module: queries and, with a signer, transactions. */
	readonly token: TokenModule;
	/** The identity module: roles, grants and profiles. */
	readonly identity: IdentityModule;
	/** The rewards module: programs, funding and weights. */
	readonly rewards: RewardsModule;
	private readonly metadataCache = new Map<string, UnitInfo | null>();

	/** @internal Use createChainClient. */
	constructor(
		readonly chain: ChainInfo,
		readonly stargate: StargateClient,
		private readonly query: QueryClient & BankExtension,
		readonly rpcClient: ProtobufRpcClient,
		readonly signing?: SigningStargateClient,
		readonly sender?: string,
		readonly gasAdjustment = DEFAULT_GAS_ADJUSTMENT,
	) {
		this.token = new TokenModule(this);
		this.identity = new IdentityModule(this);
		this.rewards = new RewardsModule(this);
	}

	/** True when a signer was given, so transactions can be sent. */
	get canSign(): boolean {
		return this.signing !== undefined && this.sender !== undefined;
	}

	/** Every balance of an address, with display amounts. */
	async balances(address: string): Promise<Balance[]> {
		const coins = await this.stargate.getAllBalances(address);
		return Promise.all(
			coins.map(async (c) => {
				const unit = await this.unit(c.denom);
				return { denom: c.denom, amount: c.amount, display: unit ? `${toDisplay(c.amount, unit)} ${unit.display}` : undefined };
			}),
		);
	}

	/** One balance of an address in base units. */
	async balance(address: string, denom: string): Promise<string> {
		return (await this.stargate.getBalance(address, denom)).amount;
	}

	/**
	 * The units of a denom from its bank metadata, or undefined when it has
	 * none. The native coin is known from the chain info.
	 */
	async unit(denom: string): Promise<UnitInfo | undefined> {
		if (denom === this.chain.coin.base) {
			return this.chain.coin;
		}
		if (!this.metadataCache.has(denom)) {
			this.metadataCache.set(denom, await this.fetchUnit(denom));
		}
		return this.metadataCache.get(denom) ?? undefined;
	}

	private async fetchUnit(denom: string): Promise<UnitInfo | null> {
		try {
			const m = await this.query.bank.denomMetadata(denom);
			const display = m.denomUnits.find((u) => u.denom === m.display);
			return display ? { base: m.base, display: m.display, exponent: display.exponent } : null;
		} catch {
			return null;
		}
	}

	/** Forgets cached metadata, for example after MsgSetDenomMetadata. */
	clearMetadataCache(denom?: string): void {
		if (denom) {
			this.metadataCache.delete(denom);
		} else {
			this.metadataCache.clear();
		}
	}

	/** Sends coins with the bank module. */
	async send(to: string, coins: { denom: string; amount: string }[], memo = ''): Promise<TxResult> {
		const signing = this.requireSigner();
		const res = await signing.sendTokens(this.sender!, to, coins, this.gasAdjustment, memo);
		return this.check(res);
	}

	/**
	 * Signs and broadcasts messages from the signer's account. The fee is
	 * estimated from a simulation (times gasAdjustment) and the chain's gas
	 * price, unless a fee or another multiplier is given.
	 */
	async signAndBroadcast(messages: { typeUrl: string; value: unknown }[], memo = '', fee: StdFee | 'auto' | number = this.gasAdjustment): Promise<TxResult> {
		const signing = this.requireSigner();
		const res = await signing.signAndBroadcast(this.sender!, messages, fee, memo);
		return this.check(res);
	}

	/** Closes the connections. */
	disconnect(): void {
		this.signing?.disconnect();
		this.stargate.disconnect();
	}

	private requireSigner(): SigningStargateClient {
		if (!this.signing || !this.sender) {
			throw new Error('this client has no signer: pass signer to createChainClient to send transactions');
		}
		return this.signing;
	}

	private check(res: DeliverTxResponse): TxResult {
		if (res.code !== 0) {
			throw new TxError(res);
		}
		return { transactionHash: res.transactionHash, height: res.height, gasUsed: res.gasUsed, response: res };
	}
}

/** A transaction the chain rejected. */
export class TxError extends Error {
	readonly code: number;
	readonly codespace: string;
	readonly response: DeliverTxResponse;
	constructor(res: DeliverTxResponse) {
		super(`transaction ${res.transactionHash} failed with code ${res.code}: ${res.rawLog ?? ''}`);
		this.name = 'TxError';
		this.code = res.code;
		this.codespace = (res as { codespace?: string }).codespace ?? '';
		this.response = res;
	}
}

/**
 * Connects to a chain. Without a signer only queries are available; with
 * one, transactions are signed by its first account.
 */
export async function createChainClient(options: ChainClientOptions): Promise<ChainClient> {
	const rpc = options.rpc ?? options.chain.rpc;
	if (!rpc) {
		throw new Error('createChainClient: an RPC address is required (rpc or chain.rpc)');
	}
	const comet = await Comet38Client.connect(rpc);
	const stargate = await StargateClient.create(comet);
	const query = QueryClient.withExtensions(comet, setupBankExtension);
	const rpcClient = createProtobufRpcClient(query);

	const actualChainId = await stargate.getChainId();
	if (actualChainId !== options.chain.chainId) {
		stargate.disconnect();
		throw new Error(`createChainClient: ${rpc} is chain ${actualChainId}, expected ${options.chain.chainId}`);
	}

	let signing: SigningStargateClient | undefined;
	let sender: string | undefined;
	if (options.signer) {
		const accounts = await options.signer.getAccounts();
		if (accounts.length === 0) {
			throw new Error('createChainClient: the signer has no accounts');
		}
		sender = accounts[0].address;
		if (!sender.startsWith(options.chain.prefix + '1')) {
			throw new Error(`createChainClient: signer address ${sender} does not use the prefix ${options.chain.prefix}`);
		}
		signing = await SigningStargateClient.connectWithSigner(rpc, options.signer, {
			registry: createRegistry(),
			aminoTypes: createAminoTypes(),
			gasPrice: GasPrice.fromString(`${options.chain.gasPrice ?? '0'}${options.chain.coin.base}`),
		});
	}
	return new ChainClient(options.chain, stargate, query, rpcClient, signing, sender, options.gasAdjustment);
}

/**
 * A signer from a mnemonic, for servers and scripts. Never put a mnemonic
 * into a web or mobile application: there the user's wallet signs.
 */
export function signerFromMnemonic(mnemonic: string, chain: ChainInfo): Promise<DirectSecp256k1HdWallet> {
	return DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: chain.prefix });
}

/**
 * Like signerFromMnemonic, but the signer only signs Amino JSON
 * (SIGN_MODE_LEGACY_AMINO_JSON), the way a Ledger does. For tests and for
 * services that must sign that way.
 */
export function aminoSignerFromMnemonic(mnemonic: string, chain: ChainInfo): Promise<Secp256k1HdWallet> {
	return Secp256k1HdWallet.fromMnemonic(mnemonic, { prefix: chain.prefix });
}
