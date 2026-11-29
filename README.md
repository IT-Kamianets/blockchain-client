# @itkamianets/blockchain-client

The TypeScript client for chains of the
[IT Kamianets Chain Framework](https://chain.itkamianets.com), built on
[CosmJS](https://github.com/cosmos/cosmjs). CosmJS does the connecting and
signing; this package adds what is specific to framework chains:

- chain info read from the chain's own `chain.yaml`, and the chain info wallets such as Keplr accept;
- balances with amounts in display units, from the bank metadata;
- helpers for the [token module](https://github.com/IT-Kamianets/blockchain-token): create, mint, burn, metadata, hand over and renounce control, queries;
- helpers for the [identity module](https://github.com/IT-Kamianets/blockchain-identity): profiles, roles, grants with expiry, renounce, queries;
- helpers for the [rewards module](https://github.com/IT-Kamianets/blockchain-rewards): create and fund programs, report weights, cancel, queries;
- Amino JSON converters for every framework message, so a Ledger (through Keplr or Leap) can sign;
- generated types of the framework modules, versioned with them (blockchain-token v0.2.0, blockchain-identity v0.1.0, blockchain-rewards master).

ESM, typed, for Node.js and browsers.

```
npm install @itkamianets/blockchain-client
```

## Connect

```ts
import { chainInfoFromSpec, createChainClient } from '@itkamianets/blockchain-client';

const chain = chainInfoFromSpec(chainYamlText, { rpc: 'http://localhost:26657', gasPrice: '0.025' });
const client = await createChainClient({ chain });

await client.balances('demo1...');
// [{ denom: 'udemo', amount: '1500000', display: '1.5 demo' }, ...]
```

`chainInfoFromSpec` reads the same `chain.yaml` as
[blockchain-chain](https://github.com/IT-Kamianets/blockchain-chain): chain ID,
name, prefix and native coin (the base denom is derived the same way, `demo` with
exponent 6 is `udemo`). Pass `{ network: 'testnet' }` for another network's chain
ID. You can also write the `ChainInfo` object yourself.

`createChainClient` checks that the node really is that chain.

## Sign transactions

```ts
// In a browser: the user's wallet signs.
await window.keplr.experimentalSuggestChain(walletChainInfo({ ...chain, rest: 'http://localhost:1317' }));
await window.keplr.enable(chain.chainId);
// getOfflineSignerAuto signs with SIGN_MODE_DIRECT, or Amino JSON for a Ledger.
const client = await createChainClient({ chain, signer: await window.keplr.getOfflineSignerAuto(chain.chainId) });

// On a server: a signer from a mnemonic kept in the server's secret store.
const client = await createChainClient({ chain, signer: await signerFromMnemonic(process.env.MNEMONIC, chain) });
```

Never put a mnemonic or a private key into a web or mobile application. Fees are
estimated by simulation (times `gasAdjustment`, default 1.6) and paid in the
native coin at `chain.gasPrice`.

### Ledger and Amino JSON

A Ledger signs SIGN_MODE_LEGACY_AMINO_JSON, not SIGN_MODE_DIRECT. The client
gives CosmJS Amino converters for the Cosmos SDK messages and every token,
identity and rewards message, so a wallet that only signs Amino JSON works with
all the helpers below, with nothing else to set up. The converters write what the
chain itself builds from the protobuf message (`cosmossdk.io/x/tx` aminojson):
the `amino.name` of each message (`itkamianets/x/token/MsgMint`,
`itkamianets/x/identity/MsgGrantRole`, `itkamianets/x/rewards/MsgCreateProgram`,
...), snake_case field names, empty fields left out, 64-bit numbers as strings,
times as RFC 3339 and durations as nanoseconds. The integration test signs every
helper both ways against a real chain.

`aminoSignerFromMnemonic` makes an Amino-only signer, the way a Ledger signs,
for tests. With CosmJS alone, pass `aminoTypes: createAminoTypes()` (or spread
`frameworkAminoConverters()` into your own `AminoTypes`) to
`SigningStargateClient.connectWithSigner`.

## Tokens

```ts
const { denom } = await client.token.createDenom({
	subdenom: 'points',
	maxSupply: '1000000',            // base units, '0' for no cap
	metadata: {                      // optional, sent in the same transaction
		name: 'Points', symbol: 'PTS', display: 'pts', description: '', uri: '', uriHash: '',
		denomUnits: [{ denom: 'factory/demo1.../points', exponent: 0, aliases: [] }, { denom: 'pts', exponent: 2, aliases: [] }],
	},
});

await client.token.mint({ amount: { denom, amount: '1000' }, recipient: 'demo1bob...' });
await client.token.burn({ amount: { denom, amount: '10' } });
await client.token.changeAdmin({ denom, newAdmin: 'demo1bob...' });
await client.token.renounceAdmin({ denom });      // final: nobody can mint again
await client.send('demo1carol...', [{ denom, amount: '5' }]);

await client.token.denom(denom);                  // { denom, creator, admin, maxSupply }
await client.token.denomsFromCreator('demo1...');
await client.token.denoms();
await client.token.params();                      // { creationFee, allowedCreators }
```

A rejected transaction throws `TxError` with the code and log. `changeAdmin`
refuses an empty `newAdmin`, so control is only given up through
`renounceAdmin`, on purpose.

## Identity

```ts
// Any account: its public profile.
await client.identity.setProfile({ name: 'Ann', website: 'https://ann.example', description: 'Teacher' });
await client.identity.deleteProfile();

// The admin of a role (or the module authority): grants, for good or until a time.
await client.identity.grantRole({ role: 'teacher', account: 'demo1bob...', expires: new Date('2027-06-30') });
await client.identity.revokeRole({ role: 'teacher', account: 'demo1bob...' });

// The holder gives a role up.
await client.identity.renounceRole({ role: 'teacher' });

await client.identity.hasRole('demo1bob...', 'teacher');   // false once expired
await client.identity.profile('demo1...');                 // { account, name, website, description }
await client.identity.role('teacher');                     // { name, description, admin }
await client.identity.roles();
await client.identity.roleMembers('teacher');              // grants: { role, account, expires, granter }
await client.identity.accountRoles('demo1...');
await client.identity.params();                            // { maxProfileLength }
```

Roles are created by the module authority, usually the gov module: put
`client.identity.setRoleMsg({ authority, name, description, admin })` or
`deleteRoleMsg` into a governance proposal.

## Rewards

```ts
const { id } = await client.rewards.createProgram({
	name: 'Weekly activity',
	budget: [{ denom: 'udemo', amount: '1000000' }],        // moved from the signer to the module
	amountPerPayout: [{ denom: 'udemo', amount: '10000' }],
	startTime: new Date('2027-01-01T00:00:00Z'),
	endTime: new Date('2027-07-01T00:00:00Z'),
	interval: 7 * 24 * 3600,                                // seconds between payouts
	// or, on a chain with x/epochs, instead of interval: epochIdentifier: 'week',
	reporter: 'demo1oracle...',                             // optional, default the signer
});

await client.rewards.fundProgram({ programId: id, amount: [{ denom: 'udemo', amount: '500000' }] });
await client.rewards.reportWeights({ programId: id, weights: [{ address: 'demo1bob...', weight: 3 }] }); // by the reporter
const { refunded } = await client.rewards.cancelProgram({ programId: id });

await client.rewards.program(id);        // remaining budget, schedule, payouts, ended
await client.rewards.programs();
await client.rewards.weights(id);
await client.rewards.params();           // { maxRecipients }
```

Each payout shares `amountPerPayout` among the reported accounts by weight.
`toTimestamp`, `fromTimestamp` and `toDuration` convert between `Date`, seconds
and the protobuf types.

## Amounts

```ts
import { toBase, toDisplay, formatAmount } from '@itkamianets/blockchain-client';

toDisplay('1500000', chain.coin);   // '1.5'
toBase('1.5', chain.coin);          // '1500000'
formatAmount('1500000', chain.coin) // '1.5 demo'
toBase('0.0000001', chain.coin);    // throws: more than 6 decimals
```

Strings and `bigint` only: no floating point, nothing rounded.

## Lower level

`client.stargate` (a CosmJS `StargateClient`), `client.signing` (a
`SigningStargateClient` when there is a signer), `client.rpcClient` for
protobuf queries, `createRegistry()` with the Cosmos SDK and framework message
types, `createAminoTypes()` with their Amino converters, and the generated
types as `tokenTypes`, `identityTypes`, `rewardsTypes` (messages) and
`tokenQueryTypes`, `identityQueryTypes`, `rewardsQueryTypes` (queries).

Without this package, CosmJS works with every framework chain directly; you only
need the framework message types from `frameworkTypes` (and, for a Ledger, the
converters from `frameworkAminoConverters()`).

## Development

```
npm install
npm test             # build and unit tests
npm run lint         # type check
npm run proto-gen    # regenerate src/generated from the modules' protobuf files (needs buf)
npm run test:chain   # integration test on a local chain (needs Go, jq and blockchain-constructor-chain next to this repo)
```

When a module adds a message field, regenerate and add it to the schema in
`src/amino.ts`; a unit test fails until every generated field has a converter.

The integration test runs against any chain with the framework modules:

```
CHAIN_SPEC=chain.yaml CHAIN_RPC=http://localhost:26657 MNEMONIC="..." BOB=demo1... [ROLE=teacher] \
  node --test --test-concurrency=1 test/integration/chain.js
```

`test/integration/local-chain.sh` builds the
[constructor chain](https://github.com/IT-Kamianets/blockchain-constructor-chain),
starts one validator with a role administered by the test account, and runs it.

Releases: a tag `vX.Y.Z` publishes to npm with provenance through GitHub
Actions, once the repository has an `NPM_TOKEN` secret.

## License

MIT
