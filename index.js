#!/usr/bin/env node
const axios = require('axios');
const bitcoin = require('bitcoinjs-lib');
const ecc = require('@bitcoinerlab/secp256k1');
const { ECPairFactory } = require('ecpair');

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

function getNetwork() {
  const net = (process.env.NETWORK || 'mainnet').toLowerCase();
  if (net === 'mainnet' || net === 'bitcoin') return bitcoin.networks.bitcoin;
  if (net === 'testnet' || net === 'signet') return bitcoin.networks.testnet; // signet uses testnet prefixes
  if (net === 'regtest') return bitcoin.networks.regtest;
  throw new Error(`Unsupported NETWORK: ${net}`);
}

function toSats(v) {
  if (typeof v === 'number') return Math.floor(v);
  if (typeof v === 'string') return Math.floor(Number(v));
  throw new Error('Invalid sat value');
}

function estimateVBytes(numInputs, numOutputs) {
  // Approx for P2WPKH: in ~68 vB, out ~31 vB, overhead ~10 vB
  return Math.ceil(10 + numInputs * 68 + numOutputs * 31);
}

function p2wpkhOutputScript(pubkey, network) {
  const { address, output } = bitcoin.payments.p2wpkh({ pubkey, network });
  return { output, address };
}

async function fetchUtxosCoreRPC(address) {
  const url = process.env.CORE_RPC_URL;
  const user = process.env.CORE_RPC_USER;
  const pass = process.env.CORE_RPC_PASS;
  if (!url || !user || !pass) throw new Error('CORE RPC requires CORE_RPC_URL, CORE_RPC_USER, CORE_RPC_PASS');

  const payload = {
    jsonrpc: '1.0',
    id: 'sendtx',
    method: 'listunspent',
    params: [0, 9999999, [address]],
  };

  const { data } = await axios.post(url, payload, {
    auth: { username: user, password: pass },
  });
  if (data.error) throw new Error(`Core RPC error: ${JSON.stringify(data.error)}`);
  const utxos = data.result || [];
  return utxos.map(u => ({
    txid: u.txid,
    vout: u.vout,
    value: Math.round(Number(u.amount) * 1e8),
    confirmations: u.confirmations,
    spendable: u.spendable,
  })).filter(u => u.spendable !== false);
}

async function fetchUtxosExplorer(address) {
  let template = process.env.EXPLORER_UTXO_URL_TEMPLATE;
  if (!template) {
    // Try Esplora base
    const base = process.env.BTC_ESPLORA_URL || process.env.ESPLORA_BASE;
    if (!base) throw new Error('EXPLORER requires EXPLORER_UTXO_URL_TEMPLATE or BTC_ESPLORA_URL');
    const baseApi = base.endsWith('/api') ? base : `${base.replace(/\/$/, '')}/api`;
    template = `${baseApi}/address/{address}/utxo`;
  }
  const url = template.replace('{address}', address);
  const { data } = await axios.get(url);
  // Try to normalize common formats
  // Expected array of utxos with fields: txid, vout, value (sats)
  return (data || []).map(u => ({
    txid: u.txid || u.tx_hash || u.transaction_hash || u.hash,
    vout: u.vout ?? u.tx_output_n ?? u.output_index ?? u.n,
    value: u.value ?? u.satoshis ?? u.amount_satoshi ?? Math.round((u.value_satoshi || 0)),
    status: u.status,
  })).filter(u => u && u.txid != null && u.vout != null && u.value != null);
}

async function fetchUtxos(address) {
  const mode = (process.env.UTXO_MODE || 'core').toLowerCase();
  if (mode === 'core') return fetchUtxosCoreRPC(address);
  if (mode === 'explorer') return fetchUtxosExplorer(address);
  throw new Error(`Unsupported UTXO_MODE: ${mode}`);
}

async function broadcastHexCoreRPC(rawHex) {
  const url = process.env.CORE_RPC_URL;
  const user = process.env.CORE_RPC_USER;
  const pass = process.env.CORE_RPC_PASS;
  if (!url || !user || !pass) throw new Error('CORE RPC requires CORE_RPC_URL, CORE_RPC_USER, CORE_RPC_PASS');
  const payload = {
    jsonrpc: '1.0',
    id: 'sendtx',
    method: 'sendrawtransaction',
    params: [rawHex],
  };
  const { data } = await axios.post(url, payload, { auth: { username: user, password: pass } });
  if (data.error) throw new Error(`Core RPC error: ${JSON.stringify(data.error)}`);
  return data.result;
}

async function broadcastHexExplorer(rawHex) {
  let url = process.env.BROADCAST_URL;
  let format = (process.env.BROADCAST_FORMAT || '').toLowerCase();
  const key = process.env.BROADCAST_HEX_KEY || 'hex';
  if (!url) {
    // Try Esplora default endpoint
    const base = process.env.BTC_ESPLORA_URL || process.env.ESPLORA_BASE;
    if (!base) throw new Error('Explorer broadcast requires BROADCAST_URL or BTC_ESPLORA_URL');
    const baseApi = base.endsWith('/api') ? base : `${base.replace(/\/$/, '')}/api`;
    url = `${baseApi}/tx`;
    format = 'raw';
  }
  if (format === 'raw') {
    const { data } = await axios.post(url, rawHex, { headers: { 'Content-Type': 'text/plain' } });
    return data;
  }
  // default json
  const { data } = await axios.post(url, { [key]: rawHex });
  return data;
}

async function broadcastHex(rawHex) {
  const mode = (process.env.BROADCAST_MODE || process.env.UTXO_MODE || 'core').toLowerCase();
  if (mode === 'core') return broadcastHexCoreRPC(rawHex);
  if (mode === 'explorer') return broadcastHexExplorer(rawHex);
  throw new Error(`Unsupported BROADCAST_MODE: ${mode}`);
}

function selectUtxos(utxos, targetSats, feeRate) {
  // Greedy selection + simple fee estimation loop for P2WPKH
  const sorted = [...utxos].sort((a, b) => a.value - b.value);
  let selected = [];
  let total = 0;
  let inputs = 0;
  let outputs = 1; // at least recipient
  let fee = estimateVBytes(inputs, outputs) * feeRate;
  let need = targetSats + fee;

  for (const u of sorted) {
    selected.push(u);
    inputs += 1;
    total += u.value;
    // Assume we add change when enough funds
    const withChange = total > need ? 2 : 1;
    fee = estimateVBytes(inputs, withChange) * feeRate;
    need = targetSats + fee;
    if (total >= need) {
      outputs = withChange;
      break;
    }
  }
  if (total < need) throw new Error('Insufficient funds');
  const change = total - targetSats - fee;
  return { selected, change, fee, inputs, outputs };
}

async function main() {
  const network = getNetwork();
  const wif = process.env.WIF;
  const privHex = process.env.PRIVATE_KEY || process.env.PRIVKEY || process.env.PRIV_HEX;
  const toAddress = process.env.TO_ADDRESS;
  const amountSats = toSats(process.env.AMOUNT_SATS);
  const feeRate = toSats(process.env.FEE_RATE || 5); // sat/vB
  const dryRun = (process.env.DRY_RUN || 'false').toLowerCase() === 'true';

  if (!wif && !privHex) throw new Error('Missing WIF or PRIVATE_KEY');
  if (!toAddress) throw new Error('Missing TO_ADDRESS');
  if (!amountSats || amountSats <= 0) throw new Error('Invalid AMOUNT_SATS');

  const keyPair = wif
    ? ECPair.fromWIF(wif, network)
    : ECPair.fromPrivateKey(Buffer.from(privHex.replace(/^0x/, ''), 'hex'), { network, compressed: true });
  const pubkey = keyPair.publicKey;
  const { address: fromAddress, output: fromScript } = p2wpkhOutputScript(pubkey, network);
  if (!fromAddress) throw new Error('Could not derive P2WPKH address from WIF');

  console.log('From:', fromAddress);
  console.log('To:', toAddress);
  console.log('Amount (sats):', amountSats);
  console.log('Fee rate (sat/vB):', feeRate);
  console.log('Network:', (process.env.NETWORK || 'mainnet'));

  const utxos = await fetchUtxos(fromAddress);
  if (!utxos.length) throw new Error('No UTXOs available');

  const { selected, change, fee } = selectUtxos(utxos, amountSats, feeRate);
  console.log('Selected inputs:', selected.length, 'Fee (sats):', fee, 'Change (sats):', change);

  const psbt = new bitcoin.Psbt({ network });

  for (const u of selected) {
    psbt.addInput({
      hash: u.txid,
      index: u.vout,
      witnessUtxo: {
        script: fromScript,
        value: u.value,
      },
    });
  }

  psbt.addOutput({ address: toAddress, value: amountSats });
  // send change back to sender if significant
  if (change > 0) {
    const minDust = 546; // conservative dust
    if (change >= minDust) {
      psbt.addOutput({ address: fromAddress, value: change });
    } else {
      // If change is dust, add to fee implicitly by not creating change output
      console.log('Change below dust; adding to fee');
    }
  }

  psbt.signAllInputs(keyPair);

  // Collect signatures before finalize
  const signatures = [];
  for (let i = 0; i < psbt.data.inputs.length; i++) {
    const inp = psbt.data.inputs[i];
    if (inp.partialSig && inp.partialSig.length) {
      signatures.push(inp.partialSig[0].signature.toString('hex'));
    } else if (inp.finalScriptWitness) {
      // If already finalized for some reason, parse the signature from witness
      const w = Buffer.from(inp.finalScriptWitness);
      // witness stack: [sig, pubkey]; first item is signature with sighash at end
      const pushLen = w[0];
      const sig = w.subarray(1, 1 + pushLen); // includes sighash byte
      signatures.push(sig.toString('hex'));
    }
  }

  console.log('Signatures (hex):');
  signatures.forEach((s, i) => console.log(`  input[${i}]: ${s}`));

  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  const rawHex = tx.toHex();
  console.log('Raw TX hex:', rawHex);

  if (dryRun) {
    console.log('DRY_RUN=true; not broadcasting.');
    return;
  }

  const txid = await broadcastHex(rawHex);
  console.log('Broadcast result:', txid);
}

main().catch((err) => {
  console.error('Error:', err.message || err);
  process.exit(1);
});
