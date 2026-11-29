#!/usr/bin/env bash
# Starts a one-validator chain with the token, identity and rewards modules for
# the integration test, built from blockchain-constructor-chain, and runs the
# test against it (direct and Amino JSON signing).
#   test/integration/local-chain.sh [path/to/blockchain-constructor-chain]
# Needs Go and jq. Uses ports 36656, 36657 and 39090; the node keeps running
# after the test (stop it with: pkill -f "$WORK/demod start").
set -euo pipefail
cd "$(dirname "$0")/../.."

SRC=${1:-../blockchain-constructor-chain}
WORK=${WORK:-$HOME/.cache/blockchain-client-e2e}
BIN=$WORK/demod
H=$WORK/home
RPC=http://127.0.0.1:36657

mkdir -p "$WORK"
(cd "$SRC" && go build -o "$BIN" ./cmd/demod)
pkill -f "$BIN start" 2>/dev/null || true
rm -rf "$H"

"$BIN" init node --chain-id demo-local-1 --home "$H" >/dev/null 2>&1
"$BIN" keys add alice --keyring-backend test --home "$H" --output json > "$WORK/alice.json" 2>&1
"$BIN" keys add bob --keyring-backend test --home "$H" --output json > "$WORK/bob.json" 2>&1
ALICE=$(jq -r .address "$WORK/alice.json")
BOB=$(jq -r .address "$WORK/bob.json")
"$BIN" genesis add-genesis-account "$ALICE" 1000000000000udemo --home "$H"
"$BIN" genesis add-genesis-account "$BOB" 1000000000udemo --home "$H"

# The native coin everywhere, and a role administered by alice.
G=$H/config/genesis.json
jq --arg a "$ALICE" '
  .app_state.staking.params.bond_denom = "udemo"
  | .app_state.staking.params.key_rotation_fee.denom = "udemo"
  | .app_state.mint.params.mint_denom = "udemo"
  | .app_state.gov.params.min_deposit[0].denom = "udemo"
  | .app_state.gov.params.expedited_min_deposit[0].denom = "udemo"
  | .app_state.identity.roles = [{"name":"teacher","description":"Client test role","admin":$a}]' "$G" > "$G.tmp" && mv "$G.tmp" "$G"
"$BIN" genesis gentx alice 100000000udemo --chain-id demo-local-1 --keyring-backend test --home "$H" >/dev/null 2>&1
"$BIN" genesis collect-gentxs --home "$H" >/dev/null 2>&1
"$BIN" genesis validate "$G" >/dev/null

C=$H/config/config.toml
A=$H/config/app.toml
sed -i 's|^laddr = "tcp://127.0.0.1:26657"|laddr = "tcp://127.0.0.1:36657"|; s|^laddr = "tcp://0.0.0.0:26656"|laddr = "tcp://127.0.0.1:36656"|; s|^pprof_laddr = .*|pprof_laddr = ""|; s|^timeout_commit = .*|timeout_commit = "1s"|' "$C"
sed -i 's|^minimum-gas-prices = .*|minimum-gas-prices = "0udemo"|; s|localhost:9090|127.0.0.1:39090|; s|0.0.0.0:9090|127.0.0.1:39090|' "$A"
nohup "$BIN" start --home "$H" > "$WORK/node.log" 2>&1 &
for _ in $(seq 1 60); do
  curl -s "$RPC/status" | jq -e '.result.sync_info.latest_block_height | tonumber > 1' >/dev/null 2>&1 && break
  sleep 1
done

cat > "$WORK/chain.yaml" <<EOF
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
EOF

npm run build >/dev/null
CHAIN_SPEC=$WORK/chain.yaml CHAIN_RPC=$RPC ROLE=teacher BOB=$BOB MNEMONIC="$(jq -r .mnemonic "$WORK/alice.json")" \
  node --test --test-concurrency=1 test/integration/chain.js
