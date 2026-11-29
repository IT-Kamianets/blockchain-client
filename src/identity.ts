import type { ChainClient, TxResult } from './client.js';
import type { Grant, Params, Profile, Role } from './generated/itkamianets/identity/v1/identity.js';
import * as q from './generated/itkamianets/identity/v1/query.js';
import * as tx from './generated/itkamianets/identity/v1/tx.js';
import { allPages, queryCall, type Codec } from './rpc.js';
import { toTimestamp } from './time.js';

const SERVICE = 'itkamianets.identity.v1.Query';

/**
 * The identity module: named roles with an admin, grants of roles to
 * accounts (optionally until a time), and a public profile per account.
 */
export class IdentityModule {
	constructor(private readonly client: ChainClient) {}

	private call<Req, Res>(method: string, reqType: Codec<Req>, resType: Codec<Res>, req: Req): Promise<Res> {
		return queryCall(this.client.rpcClient, SERVICE, method, reqType, resType, req);
	}

	private send(typeUrl: string, value: unknown): Promise<TxResult> {
		return this.client.signAndBroadcast([{ typeUrl, value }]);
	}

	// Queries.

	/** The module parameters: the longest profile field. */
	async params(): Promise<Params> {
		return (await this.call('Params', q.QueryParamsRequest, q.QueryParamsResponse, {})).params!;
	}

	/** Every role, page by page until the end. */
	roles(): Promise<Role[]> {
		return allPages(async (pagination) => {
			const res = await this.call('Roles', q.QueryRolesRequest, q.QueryRolesResponse, { pagination });
			return { items: res.roles, pagination: res.pagination };
		});
	}

	/** One role: its description and admin. */
	async role(name: string): Promise<Role> {
		return (await this.call('Role', q.QueryRoleRequest, q.QueryRoleResponse, { name })).role!;
	}

	/** The grants of a role, page by page until the end. */
	roleMembers(role: string): Promise<Grant[]> {
		return allPages(async (pagination) => {
			const res = await this.call('RoleMembers', q.QueryRoleMembersRequest, q.QueryRoleMembersResponse, { role, pagination });
			return { items: res.grants, pagination: res.pagination };
		});
	}

	/** The grants an account holds. */
	async accountRoles(account: string): Promise<Grant[]> {
		return (await this.call('AccountRoles', q.QueryAccountRolesRequest, q.QueryAccountRolesResponse, { account })).grants;
	}

	/** True when the account holds the role now (an expired grant does not count). */
	async hasRole(account: string, role: string): Promise<boolean> {
		return (await this.call('HasRole', q.QueryHasRoleRequest, q.QueryHasRoleResponse, { account, role })).hasRole;
	}

	/** The profile of an account. Throws when the account has none. */
	async profile(account: string): Promise<Profile> {
		return (await this.call('Profile', q.QueryProfileRequest, q.QueryProfileResponse, { account })).profile!;
	}

	// Transactions of any account.

	/** Sets or replaces the signer's public profile. */
	setProfile(input: { name: string; website?: string; description?: string }): Promise<TxResult> {
		return this.send(
			'/itkamianets.identity.v1.MsgSetProfile',
			tx.MsgSetProfile.fromPartial({ account: this.client.sender, name: input.name, website: input.website ?? '', description: input.description ?? '' }),
		);
	}

	/** Deletes the signer's profile. */
	deleteProfile(): Promise<TxResult> {
		return this.send('/itkamianets.identity.v1.MsgDeleteProfile', tx.MsgDeleteProfile.fromPartial({ account: this.client.sender }));
	}

	/** Gives up a role the signer holds. */
	renounceRole(input: { role: string }): Promise<TxResult> {
		return this.send('/itkamianets.identity.v1.MsgRenounceRole', tx.MsgRenounceRole.fromPartial({ account: this.client.sender, role: input.role }));
	}

	// Transactions of a role admin (or the module authority).

	/** Grants a role to an account, forever or until expires. */
	grantRole(input: { role: string; account: string; expires?: Date | string }): Promise<TxResult> {
		return this.send(
			'/itkamianets.identity.v1.MsgGrantRole',
			tx.MsgGrantRole.fromPartial({
				granter: this.client.sender,
				role: input.role,
				account: input.account,
				expires: input.expires === undefined ? undefined : toTimestamp(input.expires),
			}),
		);
	}

	/** Takes a role away from an account. */
	revokeRole(input: { role: string; account: string }): Promise<TxResult> {
		return this.send('/itkamianets.identity.v1.MsgRevokeRole', tx.MsgRevokeRole.fromPartial({ granter: this.client.sender, role: input.role, account: input.account }));
	}

	// Messages of the module authority (usually the gov module, so they go into a
	// governance proposal rather than a direct transaction).

	/** MsgSetRole: creates or replaces a role. Wrap it in a governance proposal unless the signer is the authority. */
	setRoleMsg(input: { authority: string; name: string; description?: string; admin?: string }) {
		return {
			typeUrl: '/itkamianets.identity.v1.MsgSetRole',
			value: tx.MsgSetRole.fromPartial({ authority: input.authority, role: { name: input.name, description: input.description ?? '', admin: input.admin ?? '' } }),
		};
	}

	/** MsgDeleteRole: deletes a role and all its grants. */
	deleteRoleMsg(input: { authority: string; name: string }) {
		return { typeUrl: '/itkamianets.identity.v1.MsgDeleteRole', value: tx.MsgDeleteRole.fromPartial(input) };
	}
}
