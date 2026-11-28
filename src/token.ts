import type { ChainClient, TxResult } from './client.js';
import type { Metadata } from './generated/cosmos/bank/v1beta1/bank.js';
import type { Params } from './generated/itkamianets/token/v1/params.js';
import * as q from './generated/itkamianets/token/v1/query.js';
import type { Denom } from './generated/itkamianets/token/v1/token.js';
import * as tx from './generated/itkamianets/token/v1/tx.js';

const SERVICE = 'itkamianets.token.v1.Query';

/** A coin amount in base units. */
export interface CoinAmount {
	denom: string;
	amount: string;
}

/** The token module: create, mint, burn and control additional tokens. */
export class TokenModule {
	constructor(private readonly client: ChainClient) {}

	private async call<Req, Res>(method: string, reqType: q.MessageFns<Req>, resType: q.MessageFns<Res>, req: Req): Promise<Res> {
		const data = reqType.encode(req).finish();
		const out = await this.client.rpcClient.request(SERVICE, method, data);
		return resType.decode(out);
	}

	/** The module parameters: creation fee and allowed creators. */
	async params(): Promise<Params> {
		const res = await this.call('Params', q.QueryParamsRequest, q.QueryParamsResponse, {});
		return res.params!;
	}

	/** The creator, admin and supply cap of a denom. */
	async denom(denom: string): Promise<Denom> {
		const res = await this.call('Denom', q.QueryDenomRequest, q.QueryDenomResponse, { denom });
		return res.denom!;
	}

	/** Every denom created with the module, page by page until the end. */
	async denoms(): Promise<Denom[]> {
		const out: Denom[] = [];
		let key: Uint8Array | undefined;
		do {
			const res = await this.call('Denoms', q.QueryDenomsRequest, q.QueryDenomsResponse, {
				pagination: key ? { key, offset: 0n, limit: 100n, countTotal: false, reverse: false } : undefined,
			});
			out.push(...res.denoms);
			key = res.pagination?.nextKey?.length ? res.pagination.nextKey : undefined;
		} while (key);
		return out;
	}

	/** The denoms an account has created. */
	async denomsFromCreator(creator: string): Promise<string[]> {
		const out: string[] = [];
		let key: Uint8Array | undefined;
		do {
			const res = await this.call('DenomsFromCreator', q.QueryDenomsFromCreatorRequest, q.QueryDenomsFromCreatorResponse, {
				creator,
				pagination: key ? { key, offset: 0n, limit: 100n, countTotal: false, reverse: false } : undefined,
			});
			out.push(...res.denoms);
			key = res.pagination?.nextKey?.length ? res.pagination.nextKey : undefined;
		} while (key);
		return out;
	}

	/** The full name of a denom the signer would create: factory/{address}/{subdenom}. */
	denomName(subdenom: string, creator = this.client.sender): string {
		if (!creator) {
			throw new Error('denomName: no creator address');
		}
		return `factory/${creator}/${subdenom}`;
	}

	/**
	 * Creates factory/{signer}/{subdenom}; the signer becomes its admin and
	 * pays the creation fee. maxSupply is in base units, "0" or empty for no
	 * cap. With metadata, MsgSetDenomMetadata is sent in the same transaction.
	 */
	async createDenom(input: { subdenom: string; maxSupply?: string; metadata?: Omit<Metadata, 'base'> }): Promise<TxResult & { denom: string }> {
		const creator = this.client.sender ?? '';
		const msgs: { typeUrl: string; value: unknown }[] = [
			{
				typeUrl: '/itkamianets.token.v1.MsgCreateDenom',
				value: tx.MsgCreateDenom.fromPartial({ creator, subdenom: input.subdenom, maxSupply: input.maxSupply || '0' }),
			},
		];
		const denom = this.denomName(input.subdenom, creator);
		if (input.metadata) {
			msgs.push({
				typeUrl: '/itkamianets.token.v1.MsgSetDenomMetadata',
				value: tx.MsgSetDenomMetadata.fromPartial({ admin: creator, metadata: { ...input.metadata, base: denom } }),
			});
		}
		const res = await this.client.signAndBroadcast(msgs);
		const created = res.response.msgResponses.find((r) => r.typeUrl === '/itkamianets.token.v1.MsgCreateDenomResponse');
		return { ...res, denom: created ? tx.MsgCreateDenomResponse.decode(created.value).denom : denom };
	}

	/** Mints tokens within the supply cap, to a recipient or to the signer. */
	mint(input: { amount: CoinAmount; recipient?: string }): Promise<TxResult> {
		return this.client.signAndBroadcast([
			{
				typeUrl: '/itkamianets.token.v1.MsgMint',
				value: tx.MsgMint.fromPartial({ admin: this.client.sender, amount: input.amount, recipient: input.recipient ?? '' }),
			},
		]);
	}

	/** Burns tokens from the signer's own balance. */
	burn(input: { amount: CoinAmount }): Promise<TxResult> {
		return this.client.signAndBroadcast([
			{ typeUrl: '/itkamianets.token.v1.MsgBurn', value: tx.MsgBurn.fromPartial({ admin: this.client.sender, amount: input.amount }) },
		]);
	}

	/** Hands control of a denom to another account. */
	changeAdmin(input: { denom: string; newAdmin: string }): Promise<TxResult> {
		if (!input.newAdmin) {
			throw new Error('changeAdmin: newAdmin is empty; use renounceAdmin to give up control on purpose');
		}
		return this.sendChangeAdmin(input.denom, input.newAdmin);
	}

	/** Gives up control of a denom for good: nobody can mint it again. */
	renounceAdmin(input: { denom: string }): Promise<TxResult> {
		return this.sendChangeAdmin(input.denom, '');
	}

	private sendChangeAdmin(denom: string, newAdmin: string): Promise<TxResult> {
		return this.client.signAndBroadcast([
			{ typeUrl: '/itkamianets.token.v1.MsgChangeAdmin', value: tx.MsgChangeAdmin.fromPartial({ admin: this.client.sender, denom, newAdmin }) },
		]);
	}

	/** Replaces the bank metadata of a denom: name, symbol, display units. */
	async setMetadata(input: { metadata: Metadata }): Promise<TxResult> {
		const res = await this.client.signAndBroadcast([
			{ typeUrl: '/itkamianets.token.v1.MsgSetDenomMetadata', value: tx.MsgSetDenomMetadata.fromPartial({ admin: this.client.sender, metadata: input.metadata }) },
		]);
		this.client.clearMetadataCache(input.metadata.base);
		return res;
	}
}
