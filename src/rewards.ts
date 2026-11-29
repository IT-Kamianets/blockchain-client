import type { ChainClient, TxResult } from './client.js';
import type { Params, Program, Weight } from './generated/itkamianets/rewards/v1/rewards.js';
import * as q from './generated/itkamianets/rewards/v1/query.js';
import * as tx from './generated/itkamianets/rewards/v1/tx.js';
import { allPages, queryCall, type Codec } from './rpc.js';
import { toDuration, toTimestamp, type DurationInput } from './time.js';
import type { CoinAmount } from './token.js';

const SERVICE = 'itkamianets.rewards.v1.Query';

/**
 * The rewards module: programs that pay a budget out on a schedule to
 * accounts in proportion to the weights a reporter reports.
 */
export class RewardsModule {
	constructor(private readonly client: ChainClient) {}

	private call<Req, Res>(method: string, reqType: Codec<Req>, resType: Codec<Res>, req: Req): Promise<Res> {
		return queryCall(this.client.rpcClient, SERVICE, method, reqType, resType, req);
	}

	// Queries.

	/** The module parameters: the most recipients a report may have. */
	async params(): Promise<Params> {
		return (await this.call('Params', q.QueryParamsRequest, q.QueryParamsResponse, {})).params!;
	}

	/** One program: budget left, schedule, payouts made. */
	async program(id: bigint | number): Promise<Program> {
		return (await this.call('Program', q.QueryProgramRequest, q.QueryProgramResponse, { id: BigInt(id) })).program!;
	}

	/** Every program, page by page until the end. */
	programs(): Promise<Program[]> {
		return allPages(async (pagination) => {
			const res = await this.call('Programs', q.QueryProgramsRequest, q.QueryProgramsResponse, { pagination });
			return { items: res.programs, pagination: res.pagination };
		});
	}

	/** The weights last reported for a program. */
	weights(programId: bigint | number): Promise<Weight[]> {
		return allPages(async (pagination) => {
			const res = await this.call('Weights', q.QueryWeightsRequest, q.QueryWeightsResponse, { programId: BigInt(programId), pagination });
			return { items: res.weights, pagination: res.pagination };
		});
	}

	// Transactions.

	/**
	 * Creates a program funded with budget from the signer: every interval
	 * from startTime to endTime, amountPerPayout is shared out by weight. The
	 * reporter (default: the signer) reports the weights.
	 */
	async createProgram(input: {
		name: string;
		budget: CoinAmount[];
		amountPerPayout: CoinAmount[];
		startTime: Date | string;
		endTime: Date | string;
		/** Seconds between payouts, or a Duration. Leave out with epochIdentifier. */
		interval?: DurationInput;
		/**
		 * Pay at the end of each epoch of the chain's x/epochs module with this
		 * identifier (such as "day") instead of every interval. Needs a chain
		 * with x/epochs and blockchain-rewards with epoch schedules.
		 */
		epochIdentifier?: string;
		reporter?: string;
	}): Promise<TxResult & { id: bigint }> {
		if ((input.interval === undefined) === !input.epochIdentifier) {
			throw new Error('createProgram: give either interval or epochIdentifier');
		}
		const res = await this.client.signAndBroadcast([
			{
				typeUrl: '/itkamianets.rewards.v1.MsgCreateProgram',
				value: tx.MsgCreateProgram.fromPartial({
					creator: this.client.sender,
					name: input.name,
					reporter: input.reporter ?? '',
					budget: input.budget,
					amountPerPayout: input.amountPerPayout,
					startTime: toTimestamp(input.startTime),
					endTime: toTimestamp(input.endTime),
					interval: input.interval === undefined ? undefined : toDuration(input.interval),
					epochIdentifier: input.epochIdentifier ?? '',
				}),
			},
		]);
		const created = res.response.msgResponses.find((r) => r.typeUrl === '/itkamianets.rewards.v1.MsgCreateProgramResponse');
		if (!created) {
			throw new Error(`createProgram: transaction ${res.transactionHash} has no MsgCreateProgramResponse`);
		}
		return { ...res, id: tx.MsgCreateProgramResponse.decode(created.value).id };
	}

	/** Adds coins to the budget of a program the signer created. */
	fundProgram(input: { programId: bigint | number; amount: CoinAmount[] }): Promise<TxResult> {
		return this.client.signAndBroadcast([
			{
				typeUrl: '/itkamianets.rewards.v1.MsgFundProgram',
				value: tx.MsgFundProgram.fromPartial({ creator: this.client.sender, programId: BigInt(input.programId), amount: input.amount }),
			},
		]);
	}

	/** Replaces the weights of a program; the signer must be its reporter. */
	reportWeights(input: { programId: bigint | number; weights: { address: string; weight: bigint | number | string }[] }): Promise<TxResult> {
		return this.client.signAndBroadcast([
			{
				typeUrl: '/itkamianets.rewards.v1.MsgReportWeights',
				value: tx.MsgReportWeights.fromPartial({
					reporter: this.client.sender,
					programId: BigInt(input.programId),
					weights: input.weights.map((w) => ({ address: w.address, weight: BigInt(w.weight) })),
				}),
			},
		]);
	}

	/** Ends a program the signer created and refunds the budget left. */
	async cancelProgram(input: { programId: bigint | number }): Promise<TxResult & { refunded: CoinAmount[] }> {
		const res = await this.client.signAndBroadcast([
			{ typeUrl: '/itkamianets.rewards.v1.MsgCancelProgram', value: tx.MsgCancelProgram.fromPartial({ creator: this.client.sender, programId: BigInt(input.programId) }) },
		]);
		const r = res.response.msgResponses.find((m) => m.typeUrl === '/itkamianets.rewards.v1.MsgCancelProgramResponse');
		return { ...res, refunded: r ? tx.MsgCancelProgramResponse.decode(r.value).refunded : [] };
	}
}
