# @itkamianets/blockchain-client

The TypeScript client for chains of the
[IT Kamianets Chain Framework](https://chain.itkamianets.com), built on
[CosmJS](https://github.com/cosmos/cosmjs). CosmJS does the connecting and
signing; this package adds what is specific to framework chains:

- chain info read from the chain's own `chain.yaml`, and the chain info wallets such as Keplr accept;
- balances with amounts in display units, from the bank metadata;
- helpers for the [token module](https://github.com/IT-Kamianets/blockchain-token): create, mint, burn, metadata, hand over and renounce control, queries;
- generated types of the framework modules, versioned with them (blockchain-token v0.2.0).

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
const client = await createChainClient({ chain, signer: window.keplr.getOfflineSigner(chain.chainId) });

// On a server: a signer from a mnemonic kept in the server's secret store.
const client = await createChainClient({ chain, signer: await signerFromMnemonic(process.env.MNEMONIC, chain) });
```

Never put a mnemonic or a private key into a web or mobile application. Fees are
estimated by simulation and paid in the native coin at `chain.gasPrice`.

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
types, and the generated types as `tokenTypes` and `tokenQueryTypes`.

Without this package, CosmJS works with every framework chain directly; you only
need the framework message types from `frameworkTypes` to send token messages.

Amino JSON signing (Ledger through Keplr) is not supported yet; wallets sign with
SIGN_MODE_DIRECT.

## Development

```
npm install
npm test             # build and unit tests
npm run proto-gen    # regenerate src/generated from blockchain-token's protobuf files (needs buf)
```

The integration test runs against a real chain with the token module:

```
CHAIN_SPEC=chain.yaml CHAIN_RPC=http://localhost:26657 MNEMONIC="..." BOB=demo1... \
  node --test test/integration/chain.js
```

Releases: a tag `vX.Y.Z` publishes to npm with provenance through GitHub
Actions, once the repository has an `NPM_TOKEN` secret.

## License

MIT
