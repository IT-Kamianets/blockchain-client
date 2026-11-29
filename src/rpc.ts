import type { ProtobufRpcClient } from '@cosmjs/stargate';
import type { PageRequest, PageResponse } from './generated/cosmos/base/query/v1beta1/pagination.js';

/** The encode and decode functions of a generated message type. */
export interface Codec<T> {
	encode(message: T): { finish(): Uint8Array };
	decode(input: Uint8Array): T;
}

/** Calls one method of a gRPC query service through the CometBFT RPC. */
export async function queryCall<Req, Res>(rpc: ProtobufRpcClient, service: string, method: string, reqType: Codec<Req>, resType: Codec<Res>, req: Req): Promise<Res> {
	const out = await rpc.request(service, method, reqType.encode(req).finish());
	return resType.decode(out);
}

/** Reads every page of a paginated query, 100 items per request. */
export async function allPages<T>(page: (pagination: PageRequest | undefined) => Promise<{ items: T[]; pagination?: PageResponse }>): Promise<T[]> {
	const out: T[] = [];
	let key: Uint8Array | undefined;
	do {
		const res = await page(key ? { key, offset: 0n, limit: 100n, countTotal: false, reverse: false } : undefined);
		out.push(...res.items);
		key = res.pagination?.nextKey?.length ? res.pagination.nextKey : undefined;
	} while (key);
	return out;
}
